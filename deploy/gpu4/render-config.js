'use strict';

const fs = require('node:fs');
const { isIP } = require('node:net');
const path = require('node:path');
const { domainToASCII } = require('node:url');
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
  const ascii = domainToASCII(value);
  const labels = ascii.split('.');
  const valid =
    ascii === value &&
    ascii.length <= 253 &&
    isIP(ascii) === 0 &&
    labels.length > 1 &&
    labels.every(validDnsLabel);
  if (!valid) {
    throw new Error('STARDUST_PUBLIC_HOST must be a hostname');
  }
  return value;
}

function validDnsLabel(label) {
  return (
    label.length > 0 &&
    label.length <= 63 &&
    label[0] !== '-' &&
    label[label.length - 1] !== '-' &&
    Array.from(label).every(character => {
      const code = character.charCodeAt(0);
      return (
        isLowercaseAsciiLetter(code) || isAsciiDigit(code) || character === '-'
      );
    })
  );
}

function isLowercaseAsciiLetter(code) {
  return code >= 97 && code <= 122;
}

function isAsciiLetter(code) {
  return isLowercaseAsciiLetter(code) || (code >= 65 && code <= 90);
}

function isAsciiDigit(code) {
  return code >= 48 && code <= 57;
}

function publicPath(env, name) {
  const value = required(env, name);
  const segments = value.split('/');
  const publicSegments = segments.slice(1);
  const valid =
    value !== '/' &&
    segments[0] === '' &&
    segments.length > 1 &&
    publicSegments.every(
      segment =>
        segment.length > 0 &&
        Array.from(segment).every(character => {
          const code = character.charCodeAt(0);
          return (
            isAsciiLetter(code) ||
            isAsciiDigit(code) ||
            character === '-' ||
            character === '_'
          );
        })
    );
  if (!valid) {
    throw new Error(`${name} must be a non-root URL path`);
  }
  return value;
}

function uuid(env, name) {
  const value = required(env, name);
  try {
    VlessNodeConfigValidator.parse({
      type: 'vless',
      nodeName: 'gpu4-render-validation',
      hostname: 'renderer.invalid',
      port: 443,
      method: 'none',
      uuid: value,
      network: 'xhttp',
      xhttpOpts: { path: '/' },
    });
  } catch {
    throw new Error(`${name} must be a UUID`);
  }
  return value;
}

function writePrivate(file, content) {
  fs.writeFileSync(file, content, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

function pathsOverlap(first, second) {
  return (
    first === second ||
    first.startsWith(`${second}/`) ||
    second.startsWith(`${first}/`)
  );
}

function systemdUnit(description, execStart) {
  return `[Unit]
Description=${description}
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
User=stardust-proxy
Group=stardust-proxy
ExecStart=${execStart}
Restart=on-failure
RestartSec=5s
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
RestrictNamespaces=true
LockPersonality=true
CapabilityBoundingSet=
AmbientCapabilities=

[Install]
WantedBy=multi-user.target
`;
}

function render(output, env) {
  const host = hostname(env);
  const publicUuid = uuid(env, 'STARDUST_PUBLIC_UUID');
  const xhttpPath = publicPath(env, 'STARDUST_XHTTP_PATH');
  const wsPath = publicPath(env, 'STARDUST_WS_PATH');
  if (pathsOverlap(xhttpPath, wsPath)) {
    throw new Error(
      'STARDUST_XHTTP_PATH and STARDUST_WS_PATH must be disjoint'
    );
  }
  uuid(env, 'CLOUDFLARE_TUNNEL_ID');

  const xray = {
    log: { loglevel: 'warning' },
    inbounds: [
      {
        tag: 'vless-xhttp',
        listen: '127.0.0.1',
        port: 10000,
        protocol: 'vless',
        settings: {
          clients: [{ id: publicUuid }],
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
          clients: [{ id: publicUuid }],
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
  persist_config off
}

:18080 {
  bind 127.0.0.1

  @xhttp path ${xhttpPath} ${xhttpPath}/*
  handle @xhttp {
    uri strip_prefix ${xhttpPath}
    reverse_proxy 127.0.0.1:10000 {
      flush_interval -1
    }
  }

  @ws path ${wsPath} ${wsPath}/*
  handle @ws {
    uri strip_prefix ${wsPath}
    reverse_proxy 127.0.0.1:10001 {
      flush_interval -1
    }
  }

  respond "Not Found" 404
}
`;

  const tunnelConfiguration = {
    config: {
      ingress: [
        {
          hostname: host,
          service: 'http://127.0.0.1:18080',
          originRequest: { httpHostHeader: host },
        },
        { service: 'http_status:404' },
      ],
      'warp-routing': { enabled: false },
    },
  };

  fs.mkdirSync(output, { recursive: true, mode: 0o700 });
  fs.chmodSync(output, 0o700);
  writePrivate(path.join(output, 'xray.json'), `${JSON.stringify(xray, null, 2)}\n`);
  writePrivate(path.join(output, 'Caddyfile'), caddy);
  writePrivate(
    path.join(output, 'cloudflare-tunnel.json'),
    `${JSON.stringify(tunnelConfiguration, null, 2)}\n`
  );
  writePrivate(
    path.join(output, 'stardust-xray.service'),
    systemdUnit(
      'Stardust proxy Xray',
      '/usr/local/bin/xray run -config /etc/stardust-proxy/xray.json'
    )
  );
  writePrivate(
    path.join(output, 'stardust-caddy.service'),
    systemdUnit(
      'Stardust proxy Caddy origin',
      '/usr/local/bin/caddy run --config /etc/stardust-proxy/Caddyfile --adapter caddyfile'
    )
  );
  writePrivate(
    path.join(output, 'stardust-cloudflared.service'),
    systemdUnit(
      'Stardust proxy Cloudflare Tunnel',
      '/usr/local/bin/cloudflared --no-autoupdate tunnel run --token-file /etc/stardust-proxy/cloudflared.token'
    )
  );
}

module.exports = { render };

if (require.main === module) {
  const output = process.argv[2];
  if (!output) {
    throw new Error('output directory is required');
  }
  render(output, process.env);
  process.stdout.write('Rendered 6 runtime files\n');
}
