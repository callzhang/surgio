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

test('router artifact uses public provider and desktop artifact adds private provider', () => {
  const config = load('../surgio.conf');
  const router = config.artifacts.find(
    item => item.name === 'stardust_5b4d987c-4766-41b5-a87a-a6fbb4ea3e4d.yaml'
  );
  const desktop = config.artifacts.find(
    item => item.name === 'stardust_private_5b4d987c-4766-41b5-a87a-a6fbb4ea3e4d.yaml'
  );

  assert.ok(router);
  assert.ok(desktop);
  assert.equal(router.provider, 'stardust_public');
  assert.ok(!router.combineProviders.includes('stardust'));
  assert.equal(desktop.provider, 'stardust_public');
  assert.ok(desktop.combineProviders.includes('stardust'));
  assert.equal(config.gateway.accessToken, ENV.SURGIO_GATEWAY_TOKEN);
});

test('transport health checks do not depend on region-specific sites', () => {
  for (const file of ['template/clash.tpl', 'template/clash_web3.tpl']) {
    const content = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(content, /url:\s+https:\/\/(?:chat\.openai\.com|www\.hulu\.com)/);
  }
});
