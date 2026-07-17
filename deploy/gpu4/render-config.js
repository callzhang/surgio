'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { VlessNodeConfigValidator } = require('surgio/build/validators');

function required(env, name) {
  const value = env[name];
  if (value === undefined || value === '') {
    throw new Error(`${name} is required`);
  }
  return value;
}

function hostname(env) {
  const value = required(env, 'STARDUST_PUBLIC_HOST');
  let parsed;
  try {
    parsed = new URL(`https://${value}`);
  } catch {
    throw new Error('STARDUST_PUBLIC_HOST must be a hostname');
  }
  if (parsed.hostname !== value || parsed.pathname !== '/') {
    throw new Error('STARDUST_PUBLIC_HOST must be a hostname');
  }
  return value;
}

function publicPath(env, name) {
  const value = required(env, name);
  const parsed = new URL(value, 'https://renderer.invalid');
  if (value === '/' || parsed.pathname !== value) {
    throw new Error(`${name} must be a non-root URL path`);
  }
  return value;
}

function tunnelId(env) {
  const value = required(env, 'CLOUDFLARE_TUNNEL_ID');
  if (encodeURIComponent(value) !== value) {
    throw new Error('CLOUDFLARE_TUNNEL_ID must be URL-safe');
  }
  return value;
}

function writePrivate(file, content) {
  fs.writeFileSync(file, content, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

function render(output, env) {
  const host = hostname(env);
  const uuid = required(env, 'STARDUST_PUBLIC_UUID');
  const xhttpPath = publicPath(env, 'STARDUST_XHTTP_PATH');
  const wsPath = publicPath(env, 'STARDUST_WS_PATH');
  const tunnel = tunnelId(env);

  VlessNodeConfigValidator.parse({
    type: 'vless',
    nodeName: 'gpu4-render-validation',
    hostname: host,
    port: 443,
    method: 'none',
    uuid,
    network: 'xhttp',
    xhttpOpts: { path: xhttpPath },
  });

  const xray = {
    log: { loglevel: 'warning' },
    inbounds: [
      {
        tag: 'vless-xhttp',
        listen: '127.0.0.1',
        port: 10000,
        protocol: 'vless',
        settings: {
          clients: [{ id: uuid }],
          decryption: 'none',
        },
        streamSettings: {
          network: 'xhttp',
          xhttpSettings: { path: '/', mode: 'packet-up' },
        },
      },
      {
        tag: 'vless-ws',
        listen: '127.0.0.1',
        port: 10001,
        protocol: 'vless',
        settings: {
          clients: [{ id: uuid }],
          decryption: 'none',
        },
        streamSettings: {
          network: 'ws',
          wsSettings: { path: '/' },
        },
      },
    ],
    outbounds: [
      { tag: 'direct', protocol: 'freedom' },
      { tag: 'blocked', protocol: 'blackhole' },
    ],
  };

  const caddy = `{
  auto_https off
  admin off
}

:8080 {
  bind 127.0.0.1

  handle_path ${xhttpPath}* {
    reverse_proxy 127.0.0.1:10000 {
      flush_interval -1
    }
  }

  handle_path ${wsPath}* {
    reverse_proxy 127.0.0.1:10001 {
      flush_interval -1
    }
  }

  respond "Not Found" 404
}
`;

  const cloudflared = `tunnel: ${tunnel}
credentials-file: /etc/cloudflared/${tunnel}.json

ingress:
  - hostname: ${host}
    service: http://127.0.0.1:8080
    originRequest:
      httpHostHeader: ${host}
  - service: http_status:404
`;

  fs.mkdirSync(output, { recursive: true, mode: 0o700 });
  fs.chmodSync(output, 0o700);
  writePrivate(path.join(output, 'xray.json'), `${JSON.stringify(xray, null, 2)}\n`);
  writePrivate(path.join(output, 'Caddyfile'), caddy);
  writePrivate(path.join(output, 'cloudflared.yml'), cloudflared);
}

module.exports = { render };

if (require.main === module) {
  const output = process.argv[2];
  if (!output) {
    throw new Error('output directory is required');
  }
  render(output, process.env);
  process.stdout.write('Rendered 3 runtime files\n');
}
