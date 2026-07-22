'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const subscriptionUrl = process.env.SUBSCRIPTION_URL;
const providerDir = path.join(process.cwd(), 'provider');
const configFile = path.join(process.cwd(), 'surgio.conf.js');

if (!subscriptionUrl) {
  throw new Error('SUBSCRIPTION_URL is required');
}

function jsString(value) {
  return JSON.stringify(value)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function getHostname(urlValue) {
  try {
    return new URL(urlValue).hostname;
  } catch {
    throw new Error(`Invalid subscription URL: ${urlValue}`);
  }
}

function displayNameFor(urlValue) {
  const hostname = getHostname(urlValue);

  if (hostname.includes('liangxin')) return '良心';
  if (hostname.includes('ikuuu')) return 'ikuuu';
  if (hostname.includes('no626')) return 'no626';

  return hostname
    .replace(/^www\./, '')
    .split('.')[0]
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .toLowerCase() || 'sub';
}

function providerNameFor(urlValue) {
  const hash = crypto.createHash('md5').update(urlValue).digest('hex').slice(0, 10);
  return `sub_${hash}`;
}

function existingProviderFor(urlValue) {
  if (!fs.existsSync(providerDir)) return undefined;

  for (const file of fs.readdirSync(providerDir)) {
    if (!file.endsWith('.js')) continue;

    const fullPath = path.join(providerDir, file);
    const content = fs.readFileSync(fullPath, 'utf8');
    if (content.includes(urlValue)) return path.basename(file, '.js');
  }

  return undefined;
}

function ensureProvider(providerName, urlValue) {
  const file = path.join(providerDir, `${providerName}.js`);
  if (fs.existsSync(file)) return;

  const displayName = displayNameFor(urlValue);
  const suffix = crypto.createHash('md5').update(urlValue).digest('hex').slice(0, 6);
  const nodeSuffix = `${displayName}-${suffix}`;
  const content = `'use strict';

const { utils } = require('surgio');

module.exports = {
  url: ${jsString(urlValue)},
  type: 'clash',
  requestUserAgent: 'clash-verge',
  udpRelay: true,
  addFlag: true,
  nodeFilter: utils.discardKeywords(['剩余流量', '套餐到期', '距离下次重置剩余']),
  tfo: true,
  renameNode: name => {
    return name + ' | ${nodeSuffix}';
  },
};
`;

  fs.writeFileSync(file, content);
}

function ensureCombineProvider(providerName) {
  const content = fs.readFileSync(configFile, 'utf8');
  const updated = content.replace(
    /combineProviders:\s*\[([^\]]*)\]/,
    (match, listSource) => {
      const providers = listSource
        .split(',')
        .map(item => item.trim().replace(/^['"]|['"]$/g, ''))
        .filter(Boolean);

      if (!providers.includes(providerName)) providers.push(providerName);

      return `combineProviders: [${providers.map(item => `'${item}'`).join(', ')}]`;
    },
  );

  if (updated === content && !content.includes(providerName)) {
    throw new Error('Could not find combineProviders in surgio.conf.js');
  }

  fs.writeFileSync(configFile, updated);
}

const existingProviderName = existingProviderFor(subscriptionUrl);

if (existingProviderName) {
  console.log(JSON.stringify({
    status: 'existing',
    providerName: existingProviderName,
  }));
  process.exit(0);
}

const providerName = providerNameFor(subscriptionUrl);
ensureProvider(providerName, subscriptionUrl);
ensureCombineProvider(providerName);
console.log(JSON.stringify({
  status: 'created',
  providerName,
}));
