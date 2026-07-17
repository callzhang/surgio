'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const { getClashNodes } = require('surgio/build/utils/clash');

const ENV = {
  STARDUST_PUBLIC_HOST: 'edge.invalid',
  STARDUST_PUBLIC_UUID: '11111111-1111-4111-8111-111111111111',
  STARDUST_XHTTP_PATH: '/xhttp-test',
  STARDUST_WS_PATH: '/ws-test',
  STARDUST_PRIVATE_SS_PASSWORD: 'test-only-password',
  HAILONG2_SUBSCRIPTION_URL: 'https://subscription.invalid/test',
  SURGIO_GATEWAY_TOKEN: 'test-only-gateway-token',
};

let originalEnv;

test.beforeEach(() => {
  originalEnv = Object.fromEntries(
    Object.keys(ENV).map(key => [key, process.env[key]])
  );
});

test.afterEach(() => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

function load(modulePath) {
  Object.assign(process.env, ENV);
  delete require.cache[require.resolve(modulePath)];
  return require(modulePath);
}

test('public provider emits XHTTP primary and WebSocket compatibility nodes', () => {
  const provider = load('../provider/stardust_public');
  const nodes = getClashNodes(provider.nodeList);

  assert.equal(nodes.length, 2);
  assert.deepEqual(nodes.map(node => node.network), ['xhttp', 'ws']);
  for (const node of nodes) {
    assert.equal(node.type, 'vless');
    assert.equal(node.server, ENV.STARDUST_PUBLIC_HOST);
    assert.equal(node.port, 443);
    assert.equal(node.uuid, ENV.STARDUST_PUBLIC_UUID);
    assert.equal(node.tls, true);
    assert.equal(node.servername, ENV.STARDUST_PUBLIC_HOST);
    assert.equal(node['client-fingerprint'], 'chrome');
    assert.equal(node.udp, false);
  }
  assert.deepEqual(nodes[0]['xhttp-opts'], {
    path: ENV.STARDUST_XHTTP_PATH,
    mode: 'packet-up',
  });
  assert.equal(nodes[1]['ws-opts'].path, ENV.STARDUST_WS_PATH);
  assert.equal(nodes[1]['ws-opts'].headers.Host, ENV.STARDUST_PUBLIC_HOST);
  assert.ok(nodes.every(node => node.tfo !== true));
  assert.ok(nodes.every(node => node['interface-name'] === undefined));
});

test('private provider emits only the Tailscale Shadowsocks node', () => {
  const provider = load('../provider/stardust');
  const nodes = getClashNodes(provider.nodeList);

  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].type, 'ss');
  assert.equal(nodes[0].server, '100.93.145.69');
  assert.equal(nodes[0].port, 1080);
  assert.equal(nodes[0].cipher, '2022-blake3-aes-256-gcm');
  assert.equal(nodes[0].password, ENV.STARDUST_PRIVATE_SS_PASSWORD);
  assert.equal(nodes[0].udp, true);
  assert.equal(nodes[0].tfo, undefined);
  assert.equal(nodes[0]['interface-name'], undefined);
});

test('artifacts use the expected public and private providers', () => {
  const config = load('../surgio.conf');
  const router = config.artifacts.find(
    item => item.name === 'stardust_5b4d987c-4766-41b5-a87a-a6fbb4ea3e4d.yaml'
  );
  const desktop = config.artifacts.find(
    item => item.name === 'stardust_private_5b4d987c-4766-41b5-a87a-a6fbb4ea3e4d.yaml'
  );
  const web3 = config.artifacts.find(item => item.name === 'web3.yaml');

  assert.ok(router);
  assert.ok(desktop);
  assert.ok(web3);
  assert.equal(router.provider, 'stardust_public');
  assert.deepEqual(
    router.combineProviders,
    ['hailong', 'ecydy', 'ikuuu', 'hailong2']
  );
  assert.equal(desktop.provider, 'stardust_public');
  assert.deepEqual(
    desktop.combineProviders,
    ['stardust', 'hailong', 'ecydy', 'ikuuu', 'hailong2']
  );
  assert.equal(web3.provider, 'stardust_public');
  assert.deepEqual(web3.combineProviders, ['hailong', 'ecydy']);

  const referencedProviders = new Set(
    [router, desktop, web3].flatMap(
      artifact => [artifact.provider, ...artifact.combineProviders]
    )
  );
  for (const name of referencedProviders) {
    assert.doesNotThrow(() => require.resolve(`../provider/${name}`));
  }

  assert.equal(config.gateway.accessToken, ENV.SURGIO_GATEWAY_TOKEN);
});

test('requiredEnv rejects absent and empty values with the variable name', () => {
  const requiredEnv = require('../provider/required-env');
  const name = 'REQUIRED_ENV_TEST_VALUE';
  const original = process.env[name];

  for (const value of [undefined, '']) {
    try {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
      assert.throws(() => requiredEnv(name), new RegExp(name));
    } finally {
      if (original === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = original;
      }
    }
  }
});

test('transport health checks do not depend on region-specific sites', () => {
  const clash = fs.readFileSync('template/clash.tpl', 'utf8');
  for (const group of ['🌐 AI', '🇺🇸 US']) {
    const block = clash.match(
      new RegExp(`\\n- type: url-test\\n  name: ${group}[^\\n]*\\n[\\s\\S]*?(?=\\n- type:)`)
    );
    assert.ok(block, `${group} proxy group is missing`);
    const urls = block[0]
      .split('\n')
      .map(line => line.trim())
      .filter(line => line.startsWith('url:'));
    assert.deepEqual(urls, ['url: {{ proxyTestUrl }}']);
  }

  for (const file of ['template/clash.tpl', 'template/clash_web3.tpl']) {
    const content = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(content, /url:\s+https:\/\/(?:chat\.openai\.com|www\.hulu\.com)/);
  }
});
