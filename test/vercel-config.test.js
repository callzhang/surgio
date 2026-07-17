'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const { nodeFileTrace } = require('@vercel/nft');

test('Vercel includes local modules loaded by runtime config', () => {
  const config = JSON.parse(fs.readFileSync('vercel.json', 'utf8'));
  const gatewayBuild = config.builds.find(build => build.src === '/gateway.js');

  assert.ok(gatewayBuild);
  assert.ok(
    gatewayBuild.config.includeFiles.includes('lib/**'),
    'gateway bundle must contain local modules loaded by surgio.conf.js'
  );
});

test('Vercel config does not use the unsupported top-level memory field', () => {
  const config = JSON.parse(fs.readFileSync('vercel.json', 'utf8'));

  assert.equal(config.memory, undefined);
});

test('Vercel traces Surgio and its runtime dependencies from gateway entry', async () => {
  const { fileList } = await nodeFileTrace(['gateway.js'], {
    base: process.cwd(),
  });

  assert.ok(
    fileList.has('node_modules/surgio/build/index.js'),
    'gateway trace must contain Surgio loaded by runtime config'
  );
  assert.ok(
    [...fileList].some(file => file.startsWith('node_modules/compare-versions/')),
    'gateway trace must contain Surgio runtime dependencies'
  );
});
