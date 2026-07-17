'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');

const EXPECTED_ENV_NAMES = [
  'AK',
  'SK',
  'REDIS_URL',
  'SURGIO_GATEWAY_TOKEN',
  'STARDUST_PUBLIC_HOST',
  'STARDUST_PUBLIC_UUID',
  'STARDUST_XHTTP_PATH',
  'STARDUST_WS_PATH',
  'STARDUST_PRIVATE_SS_PASSWORD',
  'HAILONG2_SUBSCRIPTION_URL',
  'CLOUDFLARE_TUNNEL_ID',
];

const UPLOAD_COMMAND = /\bsurgio\s+upload\b/;
const CREDENTIAL_LOGGING =
  /Debug environment variables|echo[^\n]*(?:\$\{#|\b(?:AK|SK|SURGIO_GATEWAY_TOKEN|STARDUST_PRIVATE_SS_PASSWORD|HAILONG2_SUBSCRIPTION_URL)\b)|(?:credential|凭据).*length/i;

test('repository protects credential-bearing subscription artifacts', () => {
  const packageJson = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  assert.equal(
    packageJson.scripts.update,
    'npm test && npm run lint && surgio generate'
  );
  assert.doesNotMatch(packageJson.scripts.update, UPLOAD_COMMAND);

  for (const file of ['.github/workflows/generate.yml', 'update.sh']) {
    const content = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(content, UPLOAD_COMMAND, `${file} must not upload artifacts`);
    assert.doesNotMatch(
      content,
      CREDENTIAL_LOGGING,
      `${file} must not log credential state or length`
    );
  }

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
