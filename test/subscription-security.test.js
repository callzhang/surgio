'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const EXPECTED_ENV_NAMES = [
  'SURGIO_GATEWAY_TOKEN',
  'STARDUST_PUBLIC_HOST',
  'STARDUST_PUBLIC_UUID',
  'STARDUST_XHTTP_PATH',
  'STARDUST_WS_PATH',
  'STARDUST_PRIVATE_SS_PASSWORD',
  'HAILONG_SUBSCRIPTION_URL',
  'ECYDY_SUBSCRIPTION_URL',
  'IKUUU_SUBSCRIPTION_URL',
  'HAILONG2_SUBSCRIPTION_URL',
  'HITUN_SUBSCRIPTION_URL',
  'LIANGXIN_SUBSCRIPTION_URL',
  'NO626_SUBSCRIPTION_URL',
  'CLOUDFLARE_TUNNEL_ID',
  'CLOUDFLARE_ACCOUNT_ID',
  'CLOUDFLARE_DNS_API_TOKEN',
];

const ACTIVE_PROVIDER_ENV_NAMES = [
  'HAILONG_SUBSCRIPTION_URL',
  'ECYDY_SUBSCRIPTION_URL',
  'IKUUU_SUBSCRIPTION_URL',
  'HAILONG2_SUBSCRIPTION_URL',
];

const INACTIVE_PROVIDER_ENV_NAMES = [
  'HITUN_SUBSCRIPTION_URL',
  'LIANGXIN_SUBSCRIPTION_URL',
  'NO626_SUBSCRIPTION_URL',
];

const UPLOAD_COMMAND = /\b(?:npx\s+)?surgio\s+upload\b/;
const CREDENTIAL_LOGGING =
  /Debug environment variables|echo[^\n]*(?:\$\{#|\b(?:AK|SK|SURGIO_GATEWAY_TOKEN|STARDUST_PRIVATE_SS_PASSWORD|[A-Z0-9_]+_SUBSCRIPTION_URL)\b)|(?:credential|凭据).*length/i;

function trackedFiles() {
  return execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
}

function isCommandOrConfigSurface(file) {
  if (!/\.(?:js|json|sh|ya?ml|toml)$/.test(file)) return false;
  if (/^(?:node_modules|dist|docs?|plans?|specs?)\//.test(file)) return false;
  if (file.startsWith('test/') || /\.test\.js$/.test(file)) return false;
  return true;
}

test('repository protects credential-bearing subscription artifacts', () => {
  const tracked = trackedFiles();
  const packageJson = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  assert.equal(
    packageJson.scripts.update,
    'npm test && npm run lint && surgio generate'
  );

  for (const file of tracked.filter(isCommandOrConfigSurface)) {
    assert.doesNotMatch(
      fs.readFileSync(file, 'utf8'),
      UPLOAD_COMMAND,
      `${file} must not execute credential-artifact uploads`
    );
  }

  const providerFiles = tracked.filter(file => /^provider\/[^/]+\.js$/.test(file));
  for (const file of providerFiles) {
    const content = fs.readFileSync(file, 'utf8');
    assert.equal(
      /\burl\s*:\s*(['"])https?:\/\/[^'"]+\1/.test(content),
      false,
      `${file} must not contain a literal subscription URL`
    );
    const urlProperties = content.match(/\burl\s*:/g) || [];
    const environmentBackedUrls =
      content.match(/\burl\s*:\s*requiredEnv\('[A-Z0-9_]+_SUBSCRIPTION_URL'\)/g) || [];
    assert.equal(
      environmentBackedUrls.length,
      urlProperties.length,
      `${file} provider URLs must use requiredEnv`
    );
  }

  const workflow = fs.readFileSync('.github/workflows/generate.yml', 'utf8');
  const updateScript = fs.readFileSync('update.sh', 'utf8');
  for (const [file, content] of [
    ['.github/workflows/generate.yml', workflow],
    ['update.sh', updateScript],
  ]) {
    assert.doesNotMatch(content, UPLOAD_COMMAND, `${file} must not upload artifacts`);
    assert.doesNotMatch(
      content,
      CREDENTIAL_LOGGING,
      `${file} must not log credential state or length`
    );
  }

  for (const name of ACTIVE_PROVIDER_ENV_NAMES) {
    assert.match(
      workflow,
      new RegExp(
        '^\\s+' + name + ': \\$\\{\\{ secrets\\.' + name + ' \\}\\}$',
        'm'
      )
    );
  }
  for (const name of INACTIVE_PROVIDER_ENV_NAMES) {
    assert.doesNotMatch(workflow, new RegExp(`^\\s+${name}:`, 'm'));
  }

  assert.match(updateScript, /^set -euo pipefail$/m);
  assert.match(updateScript, /BASH_SOURCE\[0\]/);
  assert.doesNotMatch(updateScript, /^\s*(?:source|\.)\s+/m);
  assert.doesNotMatch(updateScript, /\beval\b/);
  assert.match(updateScript, /node_modules\/dotenv\/config\.js/);
  assert.match(
    updateScript,
    /node "\$SCRIPT_DIR\/node_modules\/surgio\/bin\/run" generate/
  );
  assert.match(updateScript, /^cd "\$SCRIPT_DIR"$/m);

  const config = fs.readFileSync('surgio.conf.js', 'utf8');
  assert.doesNotMatch(config, /^\s{2}upload:\s*{/m);
  assert.doesNotMatch(config, /^\s*bucket:\s*/m);

  const entries = fs
    .readFileSync('.env.example', 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => {
      const separator = line.indexOf('=');
      assert.notEqual(separator, -1, `missing assignment separator: ${line}`);
      return {
        name: line.slice(0, separator),
        value: line.slice(separator + 1),
      };
    });

  assert.deepEqual(
    entries.map(entry => entry.name).sort(),
    [...EXPECTED_ENV_NAMES].sort()
  );
  assert.equal(new Set(entries.map(entry => entry.name)).size, entries.length);
  assert.ok(entries.every(entry => entry.value === ''));

  const ignoreEntries = fs
    .readFileSync('.gitignore', 'utf8')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#'));
  assert.ok(!ignoreEntries.includes('update.sh'));
  assert.ok(!ignoreEntries.includes('/update.sh'));
});

test('update script passes dotenv special characters unchanged without exposing them', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'surgio-update-'));
  const binDirectory = path.join(directory, 'bin');
  const dotenvDirectory = path.join(directory, 'node_modules', 'dotenv');
  const surgioBinDirectory = path.join(directory, 'node_modules', 'surgio', 'bin');
  const callsFile = path.join(directory, 'calls.log');
  const specialValue = 'ampersand& space # hash $ dollar';
  const secret = 'fixture-secret& # $ value';

  fs.mkdirSync(binDirectory, { recursive: true });
  fs.mkdirSync(path.dirname(dotenvDirectory), { recursive: true });
  fs.mkdirSync(surgioBinDirectory, { recursive: true });
  fs.copyFileSync('update.sh', path.join(directory, 'update.sh'));
  fs.symlinkSync(path.resolve('node_modules/dotenv'), dotenvDirectory, 'dir');
  fs.writeFileSync(
    path.join(directory, '.env'),
    `SPECIAL_VALUE="${specialValue}"\nFIXTURE_SECRET="${secret}"\n`
  );

  const verifier = `#!/usr/bin/env node
const assert = require('node:assert/strict');
const fs = require('node:fs');
assert.equal(process.env.SPECIAL_VALUE, ${JSON.stringify(specialValue)});
assert.equal(process.env.FIXTURE_SECRET, ${JSON.stringify(secret)});
fs.appendFileSync(process.env.UPDATE_CALLS_FILE, process.argv.slice(2).join(' ') + '\\n');
`;
  fs.writeFileSync(path.join(binDirectory, 'npm'), verifier, { mode: 0o755 });
  fs.writeFileSync(path.join(surgioBinDirectory, 'run'), verifier, {
    mode: 0o755,
  });

  const result = spawnSync('bash', [path.join(directory, 'update.sh')], {
    cwd: os.tmpdir(),
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${binDirectory}:${process.env.PATH}`,
      UPDATE_CALLS_FILE: callsFile,
    },
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(callsFile, 'utf8'), 'test\nrun lint\ngenerate\n');
  assert.equal(`${result.stdout}${result.stderr}`.includes(secret), false);
});
