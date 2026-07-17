'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { render } = require('../deploy/gpu4/render-config');

const ENV = {
  STARDUST_PUBLIC_HOST: 'edge.invalid',
  STARDUST_PUBLIC_UUID: '11111111-1111-4111-8111-111111111111',
  STARDUST_XHTTP_PATH: '/xhttp-test',
  STARDUST_WS_PATH: '/ws-test',
  CLOUDFLARE_TUNNEL_ID: '22222222-2222-4222-8222-222222222222',
};

function mode(file) {
  return fs.statSync(file).mode & 0o777;
}

test('renders private loopback-only gpu4 runtime configuration', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gpu4-config-'));
  const output = path.join(root, 'runtime');

  assert.equal(render(output, ENV), undefined);
  assert.equal(mode(output), 0o700);

  const files = [
    'xray.json',
    'Caddyfile',
    'cloudflare-tunnel.json',
    'stardust-xray.service',
    'stardust-caddy.service',
    'stardust-cloudflared.service',
  ];
  assert.deepEqual(fs.readdirSync(output).sort(), [...files].sort());
  const contents = Object.fromEntries(
    files.map(name => {
      const file = path.join(output, name);
      assert.equal(fs.statSync(file).isFile(), true);
      assert.ok(fs.statSync(file).size > 0);
      assert.equal(mode(file), 0o600);
      return [name, fs.readFileSync(file, 'utf8')];
    })
  );

  const xray = JSON.parse(contents['xray.json']);
  assert.equal(xray.inbounds.length, 2);
  assert.deepEqual(
    xray.inbounds.map(inbound => inbound.listen),
    ['127.0.0.1', '127.0.0.1']
  );
  assert.deepEqual(
    xray.inbounds.map(inbound => inbound.port),
    [10000, 10001]
  );
  assert.deepEqual(
    xray.inbounds.map(inbound => inbound.streamSettings.network),
    ['xhttp', 'ws']
  );
  assert.equal(xray.inbounds[0].settings.clients[0].id, ENV.STARDUST_PUBLIC_UUID);
  assert.equal(xray.inbounds[0].settings.decryption, 'none');
  assert.deepEqual(xray.inbounds[0].streamSettings.xhttpSettings, {
    path: '/',
    mode: 'packet-up',
  });
  assert.equal(xray.inbounds[1].settings.clients[0].id, ENV.STARDUST_PUBLIC_UUID);
  assert.equal(xray.inbounds[1].settings.decryption, 'none');
  assert.deepEqual(xray.inbounds[1].streamSettings.wsSettings, { path: '/' });
  assert.deepEqual(xray.outbounds, [
    { tag: 'direct', protocol: 'freedom' },
    { tag: 'blocked', protocol: 'blackhole' },
  ]);

  const caddy = contents.Caddyfile;
  assert.match(caddy, /^ {2}persist_config off$/m);
  assert.match(caddy, /^:18080 \{$/m);
  assert.match(caddy, /bind 127\.0\.0\.1/);
  assert.match(caddy, /^ {2}@xhttp path \/xhttp-test \/xhttp-test\/\*$/m);
  assert.match(caddy, /^ {2}@ws path \/ws-test \/ws-test\/\*$/m);
  assert.match(caddy, /^ {2}handle @xhttp \{$/m);
  assert.match(caddy, /^ {2}handle @ws \{$/m);
  assert.match(caddy, /^ {4}uri strip_prefix \/xhttp-test$/m);
  assert.match(caddy, /^ {4}uri strip_prefix \/ws-test$/m);
  assert.doesNotMatch(caddy, /handle_path \/xhttp-test\*/);
  assert.doesNotMatch(caddy, /handle_path \/ws-test\*/);
  assert.doesNotMatch(caddy, /@xhttp path[^\n]* \/xhttp-test\*(?:\s|$)/);
  assert.doesNotMatch(caddy, /@ws path[^\n]* \/ws-test\*(?:\s|$)/);
  assert.match(caddy, /reverse_proxy 127\.0\.0\.1:10000/);
  assert.match(caddy, /reverse_proxy 127\.0\.0\.1:10001/);
  assert.equal((caddy.match(/flush_interval -1/g) || []).length, 2);
  assert.match(caddy, /respond "Not Found" 404/);
  assert.doesNotMatch(caddy, /0\.0\.0\.0|100\.93\.145\.69/);

  const tunnelConfiguration = JSON.parse(contents['cloudflare-tunnel.json']);
  assert.deepEqual(tunnelConfiguration, {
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
  });

  const units = {
    xray: contents['stardust-xray.service'],
    caddy: contents['stardust-caddy.service'],
    cloudflared: contents['stardust-cloudflared.service'],
  };
  assert.match(
    units.xray,
    /^ExecStart=\/usr\/local\/bin\/xray run -config \/etc\/stardust-proxy\/xray\.json$/m
  );
  assert.match(
    units.caddy,
    /^ExecStart=\/usr\/local\/bin\/caddy run --config \/etc\/stardust-proxy\/Caddyfile --adapter caddyfile$/m
  );
  assert.match(
    units.cloudflared,
    /^ExecStart=\/usr\/local\/bin\/cloudflared --no-autoupdate tunnel run --token-file \/etc\/stardust-proxy\/cloudflared\.token$/m
  );
  assert.doesNotMatch(units.cloudflared, /credentials-file|--config|\.json/);
  assert.doesNotMatch(units.cloudflared, /^Environment=/m);
  assert.doesNotMatch(units.cloudflared, /(?:^|\s)--token(?:=|\s)/m);
  for (const unit of Object.values(units)) {
    assert.match(unit, /^Wants=network-online\.target$/m);
    assert.match(unit, /^After=network-online\.target$/m);
    assert.match(unit, /^User=stardust-proxy$/m);
    assert.match(unit, /^Group=stardust-proxy$/m);
    assert.match(unit, /^Restart=on-failure$/m);
    assert.match(unit, /^NoNewPrivileges=true$/m);
    assert.match(unit, /^ProtectSystem=strict$/m);
    assert.match(unit, /^ProtectHome=true$/m);
    assert.match(unit, /^PrivateTmp=true$/m);
    assert.doesNotMatch(unit, /^PrivateNetwork=/m);
    assert.doesNotMatch(unit, /\/etc\/cloudflared\/config\.yml/);
    assert.doesNotMatch(unit, /(?:^|\s)cloudflared\.service(?:\s|$)/m);
  }

  for (const content of Object.values(contents)) {
    assert.doesNotMatch(content, /100\.93\.145\.69/);
    assert.doesNotMatch(content, new RegExp(ENV.CLOUDFLARE_TUNNEL_ID));
    assert.doesNotMatch(content, /credentials-file/);
  }

  for (const name of Object.keys(ENV)) {
    for (const value of [undefined, '']) {
      assert.throws(
        () =>
          render(path.join(root, `missing-${name}`), {
            ...ENV,
            [name]: value,
          }),
        new RegExp(name)
      );
    }
  }
  for (const name of ['STARDUST_XHTTP_PATH', 'STARDUST_WS_PATH']) {
    assert.throws(
      () => render(path.join(root, `root-${name}`), { ...ENV, [name]: '/' }),
      new RegExp(`${name} must be a non-root URL path`)
    );
  }
  for (const [name, xhttpPath, wsPath] of [
    ['duplicate', '/transport', '/transport'],
    ['xhttp-parent', '/transport', '/transport/ws'],
    ['ws-parent', '/transport/xhttp', '/transport'],
  ]) {
    const overlappingPathOutput = path.join(root, `${name}-public-path`);
    assert.throws(
      () =>
        render(overlappingPathOutput, {
          ...ENV,
          STARDUST_XHTTP_PATH: xhttpPath,
          STARDUST_WS_PATH: wsPath,
        }),
      /STARDUST_XHTTP_PATH and STARDUST_WS_PATH must be disjoint/
    );
    assert.equal(fs.existsSync(overlappingPathOutput), false);
  }
  assert.doesNotThrow(() =>
    render(path.join(root, 'adjacent-public-paths'), {
      ...ENV,
      STARDUST_XHTTP_PATH: '/transport',
      STARDUST_WS_PATH: '/transport-ws',
    })
  );
  assert.throws(
    () =>
      render(path.join(root, 'bad-public-uuid'), {
        ...ENV,
        STARDUST_PUBLIC_UUID: 'not-a-uuid',
      }),
    /STARDUST_PUBLIC_UUID must be a UUID/
  );
  for (const host of [
    'https://edge.invalid',
    'edge.invalid/path',
    'bad_host..invalid',
    'bad..example',
    '-bad.example',
    'bad-.example',
    `${'a'.repeat(64)}.example`,
    '127.0.0.1',
    'localhost',
  ]) {
    assert.throws(
      () =>
        render(path.join(root, 'bad-host'), {
          ...ENV,
          STARDUST_PUBLIC_HOST: host,
        }),
      /STARDUST_PUBLIC_HOST must be a hostname/
    );
  }
  assert.doesNotThrow(() =>
    render(path.join(root, 'valid-punycode-host'), {
      ...ENV,
      STARDUST_PUBLIC_HOST: 'xn--bcher-kva.example',
      STARDUST_XHTTP_PATH: '/assets/0123abcdef',
    })
  );
  for (const value of [
    '/*',
    '/assets/*',
    '/assets?query=1',
    '/assets#hash',
    '/assets/token value',
    '/assets/%2A',
    '/assets//token',
  ]) {
    assert.throws(
      () =>
        render(path.join(root, 'bad-public-path'), {
          ...ENV,
          STARDUST_XHTTP_PATH: value,
        }),
      /STARDUST_XHTTP_PATH must be a non-root URL path/
    );
  }
  for (const value of [
    '*',
    '!foo',
    "quote'value",
    'not-a-uuid',
    `${ENV.CLOUDFLARE_TUNNEL_ID}\ninjected`,
  ]) {
    assert.throws(
      () =>
        render(path.join(root, 'bad-tunnel'), {
          ...ENV,
          CLOUDFLARE_TUNNEL_ID: value,
        }),
      /CLOUDFLARE_TUNNEL_ID must be a UUID/
    );
  }
});

test('CLI reports only the fixed runtime file count', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gpu4-config-cli-'));
  const output = path.join(root, 'runtime');
  const result = spawnSync(
    process.execPath,
    [path.join(__dirname, '../deploy/gpu4/render-config.js'), output],
    {
      encoding: 'utf8',
      env: { ...process.env, ...ENV },
    }
  );

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'Rendered 6 runtime files\n');
  for (const value of Object.values(ENV)) {
    assert.doesNotMatch(result.stdout + result.stderr, new RegExp(value));
  }
});
