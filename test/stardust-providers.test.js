'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const { getClashNodes } = require('surgio/build/utils/clash');

const ENV = {
  AK: 'test-only-access-key-id',
  SK: 'test-only-access-key-secret',
  STARDUST_PUBLIC_HOST: 'edge.invalid',
  STARDUST_PUBLIC_UUID: '11111111-1111-4111-8111-111111111111',
  STARDUST_XHTTP_PATH: '/xhttp-test',
  STARDUST_WS_PATH: '/ws-test',
  STARDUST_PRIVATE_SS_PASSWORD: 'test-only-password',
  HAILONG_SUBSCRIPTION_URL: 'https://subscription.invalid/hailong',
  ECYDY_SUBSCRIPTION_URL: 'https://subscription.invalid/ecydy',
  IKUUU_SUBSCRIPTION_URL: 'https://subscription.invalid/ikuuu',
  HAILONG2_SUBSCRIPTION_URL: 'https://subscription.invalid/test',
  HITUN_SUBSCRIPTION_URL: 'https://subscription.invalid/hitun',
  LIANGXIN_SUBSCRIPTION_URL: 'https://subscription.invalid/liangxin',
  NO626_SUBSCRIPTION_URL: 'https://subscription.invalid/no626',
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
  const publicProfile = config.artifacts.find(
    item => item.name === 'stardust_5b4d987c-4766-41b5-a87a-a6fbb4ea3e4d.yaml'
  );
  const router = config.artifacts.find(
    item => item.name === 'stardust_router_5b4d987c-4766-41b5-a87a-a6fbb4ea3e4d.yaml'
  );
  const desktop = config.artifacts.find(
    item => item.name === 'stardust_private_5b4d987c-4766-41b5-a87a-a6fbb4ea3e4d.yaml'
  );
  const web3 = config.artifacts.find(item => item.name === 'web3.yaml');

  assert.ok(publicProfile);
  assert.ok(router);
  assert.ok(desktop);
  assert.ok(web3);
  assert.equal(publicProfile.provider, 'stardust_public');
  assert.equal(router.provider, 'stardust_public');
  assert.deepEqual(
    router.combineProviders,
    ['hailong', 'ecydy', 'ikuuu', 'hailong2']
  );
  assert.equal(router.customParams.merlinclash, true);
  assert.equal(router.customParams.dns, false);
  assert.equal(desktop.provider, 'stardust_public');
  assert.deepEqual(
    desktop.combineProviders,
    ['stardust', 'hailong', 'ecydy', 'ikuuu', 'hailong2']
  );
  assert.equal(web3.provider, 'stardust_public');
  assert.deepEqual(web3.combineProviders, ['hailong', 'ecydy']);

  const referencedProviders = new Set(
    [publicProfile, router, desktop, web3].flatMap(
      artifact => [artifact.provider, ...artifact.combineProviders]
    )
  );
  for (const name of referencedProviders) {
    assert.doesNotThrow(() => require.resolve(`../provider/${name}`));
  }

  assert.equal(config.gateway.accessToken, ENV.SURGIO_GATEWAY_TOKEN);
});

test('artifact download URLs use the Vercel production gateway', () => {
  const config = load('../surgio.conf');

  assert.equal(
    config.urlBase,
    'https://surgio-sandy.vercel.app/get-artifact/'
  );
});

test('requiredEnv rejects absent and empty values with the variable name', () => {
  const requiredEnv = require('../lib/required-env');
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

test('provider directory contains only gateway-loadable provider configs', () => {
  Object.assign(process.env, ENV);
  const files = fs
    .readdirSync('provider')
    .filter(file => file.endsWith('.js'))
    .sort();

  for (const file of files) {
    const provider = load(`../provider/${file}`);
    assert.equal(
      typeof provider,
      'object',
      `${file} is scanned as a provider by @surgio/gateway`
    );
    assert.equal(
      typeof provider.type,
      'string',
      `${file} must export a provider type`
    );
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

test('clash template does not initialize unused rule providers', () => {
  const template = fs.readFileSync('template/clash.tpl', 'utf8');
  const providerBlock = template.match(
    /\nrule-providers:[\s\S]*?\n\nrules:/
  );

  assert.ok(providerBlock, 'rule-providers block is missing');

  const defined = [
    ...providerBlock[0].matchAll(/^ {2}([a-zA-Z0-9_-]+):\s*$/gm),
  ].map(match => match[1]);
  const referenced = new Set(
    [...template.matchAll(/^- RULE-SET,([^,]+),/gm)].map(match => match[1])
  );
  const unused = defined.filter(name => !referenced.has(name));

  assert.deepEqual(unused, []);
});
