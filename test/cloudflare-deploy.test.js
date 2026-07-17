'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { prepareTunnel } = require('../deploy/gpu4/prepare-tunnel');
const { verifyDnsAndEdge } = require('../deploy/gpu4/verify-dns');

const TUNNEL_ENV = {
  CLOUDFLARE_ACCOUNT_ID: 'account-id',
  CLOUDFLARE_TUNNEL_ID: '22222222-2222-4222-8222-222222222222',
};
const DNS_ENV = {
  STARDUST_PUBLIC_HOST: 'edge.invalid',
  CLOUDFLARE_TUNNEL_ID: TUNNEL_ENV.CLOUDFLARE_TUNNEL_ID,
  CLOUDFLARE_DNS_API_TOKEN: 'dns-api-secret',
};
const CONFIGURATION = {
  config: {
    ingress: [
      {
        hostname: 'edge.invalid',
        service: 'http://127.0.0.1:18080',
        originRequest: { httpHostHeader: 'edge.invalid' },
      },
      { service: 'http_status:404' },
    ],
    'warp-routing': { enabled: false },
  },
};

function response(result, options = {}) {
  return {
    ok: options.ok ?? true,
    status: options.status ?? 200,
    json: async () => ({ success: options.success ?? true, result }),
    headers: { get: name => options.headers?.[name.toLowerCase()] ?? null },
  };
}

function runtime() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tunnel-helper-'));
  fs.writeFileSync(
    path.join(directory, 'cloudflare-tunnel.json'),
    `${JSON.stringify(CONFIGURATION)}\n`,
    { mode: 0o600 }
  );
  return directory;
}

function wrangler(stdout) {
  return (_file, _args, _options, callback) => callback(null, stdout, '');
}

test('prepares remote tunnel configuration and atomically writes a private token', async () => {
  const directory = runtime();
  const calls = [];
  const output = [];
  const oauth = 'wrangler-oauth-secret';
  const connector = 'connector-token-secret';
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options });
    if (calls.length === 1) return response(CONFIGURATION);
    if (calls.length === 2) return response(CONFIGURATION);
    return response(connector);
  };

  await prepareTunnel({
    runtimeDir: directory,
    env: TUNNEL_ENV,
    execFileImpl: wrangler(
      `Proxy environment variables detected.\n{\n  "type": "oauth",\n  "token": "${oauth}"\n}\n`
    ),
    fetchImpl,
    stdout: { write: value => output.push(value) },
  });

  const base =
    'https://api.cloudflare.com/client/v4/accounts/account-id/cfd_tunnel/' +
    `${TUNNEL_ENV.CLOUDFLARE_TUNNEL_ID}`;
  assert.deepEqual(
    calls.map(call => [call.url, call.options.method ?? 'GET']),
    [
      [`${base}/configurations`, 'PUT'],
      [`${base}/configurations`, 'GET'],
      [`${base}/token`, 'GET'],
    ]
  );
  assert.deepEqual(JSON.parse(calls[0].options.body), CONFIGURATION);
  for (const call of calls) {
    assert.equal(call.options.headers.Authorization, `Bearer ${oauth}`);
  }
  const tokenFile = path.join(directory, 'cloudflared.token');
  assert.equal(fs.readFileSync(tokenFile, 'utf8'), connector);
  assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);
  assert.equal(output.join(''), 'Cloudflare tunnel prepared\n');
  assert.doesNotMatch(output.join(''), new RegExp(`${oauth}|${connector}`));
});

test('verify-only performs one configuration GET without touching token state', async () => {
  for (const existingToken of [undefined, 'existing-connector-token']) {
    const directory = runtime();
    const tokenFile = path.join(directory, 'cloudflared.token');
    if (existingToken !== undefined) {
      fs.writeFileSync(tokenFile, existingToken, { mode: 0o600 });
    }
    const calls = [];
    const output = [];
    await prepareTunnel({
      runtimeDir: directory,
      env: TUNNEL_ENV,
      verifyOnly: true,
      execFileImpl: wrangler('{"type":"oauth","token":"secret"}'),
      fetchImpl: async (url, options = {}) => {
        calls.push({ url, options });
        return response(CONFIGURATION);
      },
      stdout: { write: value => output.push(value) },
    });

    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/configurations$/);
    assert.equal(calls[0].options.method, undefined);
    assert.doesNotMatch(calls[0].url, /\/token$/);
    if (existingToken === undefined) assert.equal(fs.existsSync(tokenFile), false);
    else assert.equal(fs.readFileSync(tokenFile, 'utf8'), existingToken);
    assert.equal(output.join(''), 'Cloudflare tunnel configuration verified\n');
  }
});

test('rejects API failures, configuration drift, and unsafe token targets', async () => {
  const oauth = '{"type":"oauth","token":"secret"}';
  await assert.rejects(
    prepareTunnel({
      runtimeDir: runtime(),
      env: TUNNEL_ENV,
      execFileImpl: wrangler(oauth),
      fetchImpl: async () => response(null, { ok: false, status: 403 }),
    }),
    /Cloudflare API request failed/
  );

  await assert.rejects(
    prepareTunnel({
      runtimeDir: runtime(),
      env: TUNNEL_ENV,
      execFileImpl: wrangler(oauth),
      fetchImpl: async () => response(null, { success: false }),
    }),
    /Cloudflare API request failed/
  );

  let request = 0;
  await assert.rejects(
    prepareTunnel({
      runtimeDir: runtime(),
      env: TUNNEL_ENV,
      execFileImpl: wrangler(oauth),
      fetchImpl: async () => {
        request += 1;
        return response(request === 2 ? { config: { ingress: [] } } : CONFIGURATION);
      },
    }),
    /configuration drift/
  );

  request = 0;
  await assert.rejects(
    prepareTunnel({
      runtimeDir: runtime(),
      env: TUNNEL_ENV,
      execFileImpl: wrangler(oauth),
      fetchImpl: async () => {
        request += 1;
        return response(request === 3 ? '' : CONFIGURATION);
      },
    }),
    /tunnel token is invalid/
  );

  for (const kind of ['file', 'symlink']) {
    const directory = runtime();
    const tokenFile = path.join(directory, 'cloudflared.token');
    if (kind === 'file') fs.writeFileSync(tokenFile, 'old-token');
    else fs.symlinkSync(path.join(directory, 'missing'), tokenFile);
    await assert.rejects(
      prepareTunnel({
        runtimeDir: directory,
        env: TUNNEL_ENV,
        execFileImpl: wrangler(oauth),
        fetchImpl: async () => response(CONFIGURATION),
      }),
      /cloudflared\.token already exists/
    );
  }
});

test('verifies the exact proxied CNAME before checking the Cloudflare edge', async () => {
  const calls = [];
  const output = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options });
    if (calls.length === 1) return response([{ id: 'zone-id', name: 'invalid' }]);
    if (calls.length === 2) {
      return response([
        {
          type: 'CNAME',
          name: DNS_ENV.STARDUST_PUBLIC_HOST,
          content: `${DNS_ENV.CLOUDFLARE_TUNNEL_ID}.cfargotunnel.com`,
          proxied: true,
        },
      ]);
    }
    return {
      ok: false,
      status: 404,
      headers: {
        get: name =>
          ({ server: 'cloudflare', 'cf-ray': 'ray-id' })[name.toLowerCase()] ??
          null,
      },
    };
  };

  await verifyDnsAndEdge({
    env: DNS_ENV,
    fetchImpl,
    stdout: { write: value => output.push(value) },
  });

  assert.equal(calls.length, 3);
  assert.match(calls[0].url, /^https:\/\/api\.cloudflare\.com\/client\/v4\/zones\?/);
  assert.match(calls[1].url, /\/zones\/zone-id\/dns_records\?/);
  assert.equal(calls[2].url, 'https://edge.invalid/');
  assert.equal(calls[2].options.redirect, 'manual');
  assert.equal(output.join(''), 'Cloudflare DNS and edge verified\n');
  assert.doesNotMatch(output.join(''), /dns-api-secret/);
});

test('DNS verification fails closed for missing, wrong, or unproxied records', async () => {
  await assert.rejects(
    verifyDnsAndEdge({ env: { ...DNS_ENV, CLOUDFLARE_DNS_API_TOKEN: '' } }),
    /Dashboard\/Chrome evidence/
  );

  for (const record of [
    {
      type: 'CNAME',
      name: DNS_ENV.STARDUST_PUBLIC_HOST,
      content: 'wrong.cfargotunnel.com',
      proxied: true,
    },
    {
      type: 'CNAME',
      name: DNS_ENV.STARDUST_PUBLIC_HOST,
      content: `${DNS_ENV.CLOUDFLARE_TUNNEL_ID}.cfargotunnel.com`,
      proxied: false,
    },
  ]) {
    let request = 0;
    await assert.rejects(
      verifyDnsAndEdge({
        env: DNS_ENV,
        fetchImpl: async () => {
          request += 1;
          return response(request === 1 ? [{ id: 'zone-id', name: 'invalid' }] : [record]);
        },
      }),
      /DNS record does not match/
    );
  }
});

test('DNS verification rejects a non-404 or non-Cloudflare edge', async () => {
  for (const edge of [
    { status: 200, server: 'cloudflare', ray: 'ray-id' },
    { status: 404, server: 'origin', ray: 'ray-id' },
    { status: 404, server: 'cloudflare', ray: null },
  ]) {
    let request = 0;
    await assert.rejects(
      verifyDnsAndEdge({
        env: DNS_ENV,
        fetchImpl: async () => {
          request += 1;
          if (request === 1) return response([{ id: 'zone-id', name: 'invalid' }]);
          if (request === 2) {
            return response([
              {
                type: 'CNAME',
                name: DNS_ENV.STARDUST_PUBLIC_HOST,
                content: `${DNS_ENV.CLOUDFLARE_TUNNEL_ID}.cfargotunnel.com`,
                proxied: true,
              },
            ]);
          }
          return {
            status: edge.status,
            headers: {
              get: name =>
                ({ server: edge.server, 'cf-ray': edge.ray })[
                  name.toLowerCase()
                ] ?? null,
            },
          };
        },
      }),
      /edge verification failed/
    );
  }
});
