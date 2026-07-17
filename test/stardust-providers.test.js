'use strict';

const assert = require('node:assert/strict');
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
  assert.equal(nodes[0].server, ENV.STARDUST_PUBLIC_HOST);
  assert.equal(nodes[0].servername, ENV.STARDUST_PUBLIC_HOST);
  assert.equal(nodes[0].udp, false);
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
  assert.equal(nodes[0].password, ENV.STARDUST_PRIVATE_SS_PASSWORD);
  assert.equal(nodes[0].tfo, undefined);
  assert.equal(nodes[0]['interface-name'], undefined);
});

test('router artifact uses public provider and desktop artifact adds private provider', () => {
  const config = load('../surgio.conf');
  const router = config.artifacts.find(item => item.name.startsWith('stardust_'));
  const desktop = config.artifacts.find(item => item.name.startsWith('stardust_private_'));

  assert.equal(router.provider, 'stardust_public');
  assert.ok(!router.combineProviders.includes('stardust'));
  assert.equal(desktop.provider, 'stardust_public');
  assert.ok(desktop.combineProviders.includes('stardust'));
  assert.equal(config.gateway.accessToken, ENV.SURGIO_GATEWAY_TOKEN);
});
