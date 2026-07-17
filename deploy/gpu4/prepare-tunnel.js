'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { randomUUID } = require('node:crypto');

function required(env, name) {
  const value = env[name];
  if (value === undefined || value === '') {
    throw new Error(`${name} is required`);
  }
  return value;
}

function assertRegularFile(file, label) {
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`${label} is required`);
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`${label} must be a regular file`);
  }
}

function assertTokenTargetAbsent(file) {
  try {
    fs.lstatSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error('cloudflared.token already exists');
}

function wranglerToken(execFileImpl) {
  return new Promise((resolve, reject) => {
    execFileImpl(
      'npx',
      ['wrangler', 'auth', 'token', '--json'],
      { encoding: 'utf8', maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          reject(new Error('Wrangler authentication failed'));
          return;
        }
        try {
          const start = stdout.indexOf('{');
          if (start < 0) throw new Error('missing JSON');
          const credentials = JSON.parse(stdout.slice(start));
          if (
            typeof credentials.token !== 'string' ||
            credentials.token.length === 0
          ) {
            throw new Error('missing token');
          }
          resolve(credentials.token);
        } catch {
          reject(new Error('Wrangler authentication output is invalid'));
        }
      }
    );
  });
}

async function cloudflareRequest(fetchImpl, url, oauthToken, options = {}) {
  let response;
  try {
    response = await fetchImpl(url, {
      ...options,
      headers: {
        Authorization: `Bearer ${oauthToken}`,
        'Content-Type': 'application/json',
      },
    });
  } catch {
    throw new Error('Cloudflare API request failed');
  }
  if (!response.ok) {
    throw new Error(`Cloudflare API request failed with status ${response.status}`);
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error('Cloudflare API response is invalid');
  }
  if (payload.success !== true) {
    throw new Error('Cloudflare API request failed');
  }
  return payload.result;
}

function writeTokenAtomic(tokenFile, token) {
  const temporary = path.join(
    path.dirname(tokenFile),
    `.cloudflared.token.${process.pid}.${randomUUID()}`
  );
  let descriptor;
  try {
    descriptor = fs.openSync(temporary, 'wx', 0o600);
    fs.fchmodSync(descriptor, 0o600);
    fs.writeFileSync(descriptor, token, 'utf8');
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.linkSync(temporary, tokenFile);
  } catch (error) {
    if (error.code === 'EEXIST') {
      throw new Error('cloudflared.token already exists');
    }
    throw error;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

async function prepareTunnel({
  runtimeDir,
  env = process.env,
  execFileImpl = execFile,
  fetchImpl = globalThis.fetch,
  stdout = process.stdout,
  verifyOnly = false,
}) {
  if (!runtimeDir) throw new Error('runtime directory is required');
  const accountId = required(env, 'CLOUDFLARE_ACCOUNT_ID');
  const tunnelId = required(env, 'CLOUDFLARE_TUNNEL_ID');
  const configurationFile = path.join(runtimeDir, 'cloudflare-tunnel.json');
  const tokenFile = path.join(runtimeDir, 'cloudflared.token');
  assertRegularFile(configurationFile, 'cloudflare-tunnel.json');
  if (!verifyOnly) assertTokenTargetAbsent(tokenFile);

  let configuration;
  try {
    configuration = JSON.parse(fs.readFileSync(configurationFile, 'utf8'));
  } catch {
    throw new Error('cloudflare-tunnel.json is invalid');
  }
  const oauthToken = await wranglerToken(execFileImpl);
  const base =
    'https://api.cloudflare.com/client/v4/accounts/' +
    `${encodeURIComponent(accountId)}/cfd_tunnel/${encodeURIComponent(tunnelId)}`;
  if (!verifyOnly) {
    await cloudflareRequest(fetchImpl, `${base}/configurations`, oauthToken, {
      method: 'PUT',
      body: JSON.stringify(configuration),
    });
  }
  const saved = await cloudflareRequest(
    fetchImpl,
    `${base}/configurations`,
    oauthToken
  );
  if (!isDeepStrictEqual(saved?.config, configuration.config)) {
    throw new Error('Cloudflare tunnel configuration drift detected');
  }
  if (verifyOnly) {
    stdout.write('Cloudflare tunnel configuration verified\n');
    return;
  }
  const connectorToken = await cloudflareRequest(
    fetchImpl,
    `${base}/token`,
    oauthToken
  );
  if (typeof connectorToken !== 'string' || connectorToken.length === 0) {
    throw new Error('Cloudflare tunnel token is invalid');
  }
  writeTokenAtomic(tokenFile, connectorToken);
  stdout.write('Cloudflare tunnel prepared\n');
}

module.exports = { prepareTunnel };

if (require.main === module) {
  const args = process.argv.slice(2);
  const verifyOnly = args.includes('--verify-only');
  const positional = args.filter(argument => argument !== '--verify-only');
  const unknown = positional.find(argument => argument.startsWith('--'));
  if (unknown || positional.length !== 1) {
    process.stderr.write(
      'usage: prepare-tunnel.js <runtime-directory> [--verify-only]\n'
    );
    process.exitCode = 1;
  } else {
    prepareTunnel({ runtimeDir: positional[0], verifyOnly }).catch(error => {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    });
  }
}
