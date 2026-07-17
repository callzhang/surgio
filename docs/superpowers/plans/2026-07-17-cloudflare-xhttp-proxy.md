# Cloudflare XHTTP Public Proxy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build an authenticated Surgio subscription containing a Cloudflare Tunnel-backed VLESS XHTTP primary node and WebSocket compatibility node, while keeping the Tailscale Shadowsocks node private.

**Architecture:** Surgio reads deployment values from environment-backed public and private providers and emits separate router/public and desktop/private artifacts. Cloudflare terminates public TLS and forwards a named Tunnel to loopback-only gpu4 services; Xray-core handles XHTTP `packet-up` and WebSocket, while unknown paths return an ordinary 404. The existing authenticated Surgio Gateway distributes subscriptions; public OSS upload is removed from the credential-bearing path.

**Tech Stack:** Node.js 18+, Surgio 3.16, Node test runner, Mihomo, Xray-core, Cloudflare Tunnel (`cloudflared`), systemd, Netlify/Vercel Surgio Gateway.

---

## File map

- `lib/required-env.js`: validates deployment inputs outside the gateway-scanned provider directory.
- `provider/stardust_public.js`: defines the Cloudflare XHTTP and WebSocket VLESS nodes.
- `provider/stardust.js`: retains only the Tailscale Shadowsocks node and reads its rotated password from the environment.
- `surgio.conf.js`: separates public/router and private/desktop artifacts and moves gateway authentication to an environment variable.
- `template/clash.tpl`: uses transport reachability rather than OpenAI/Hulu availability for node health.
- `template/clash_web3.tpl`: receives the same neutral health-check behavior where applicable.
- `test/stardust-providers.test.js`: verifies provider schema, secret boundaries, transport settings, and artifact separation.
- `test/gpu4-config.test.js`: verifies generated gpu4 runtime files bind only to loopback, route unknown paths to 404, and use isolated hardened systemd units.
- `deploy/gpu4/render-config.js`: renders Xray, Caddy, the Cloudflare configurations API payload, and three isolated `stardust-*` systemd units outside the repository. The Tunnel connector token is fetched separately and is never rendered or committed.
- `deploy/gpu4/prepare-tunnel.js`: captures Wrangler OAuth in memory, PUT/GET-verifies the remotely-managed configuration, and atomically creates the per-run connector token.
- `deploy/gpu4/verify-dns.js`: fail-closed DNS API and Cloudflare edge verification gate.
- `test/cloudflare-deploy.test.js`: mocks Wrangler, Cloudflare Tunnel/DNS APIs, and the edge response without exposing secrets.
- `.env.example`: documents required variable names without values.
- `.github/workflows/generate.yml`: tests generation but no longer uploads credential-bearing artifacts to public OSS.
- `README.md`: documents public/private subscriptions, deployment inputs, validation, and rotation.
- `update.sh`: local-only ignored script; sources `.env`, tests, lints, and generates without public upload.

## Task 1: Add the provider boundary tests

**Files:**
- Create: `test/stardust-providers.test.js`
- Modify: `package.json`

- [ ] **Step 1: Add the Node test command**

Add this script to `package.json`:

```json
"test": "node --test test/*.test.js"
```

- [ ] **Step 2: Write the failing provider tests**

Create `test/stardust-providers.test.js`:

```js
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
  assert.deepEqual(
    nodes.map(node => node.network),
    ['xhttp', 'ws']
  );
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
```

- [ ] **Step 3: Run the tests and verify the expected failure**

Run:

```bash
npm test
```

Expected: FAIL because `provider/stardust_public.js` and the private artifact do not exist.

- [ ] **Step 4: Commit the failing tests**

```bash
git add package.json test/stardust-providers.test.js
git commit -m "test: define public and private proxy boundaries"
```

## Task 2: Implement environment-backed public and private providers

**Files:**
- Create: `lib/required-env.js`
- Create: `provider/stardust_public.js`
- Modify: `provider/stardust.js`
- Test: `test/stardust-providers.test.js`

- [ ] **Step 1: Create the environment validator**

Create `lib/required-env.js`:

```js
'use strict';

module.exports = function requiredEnv(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
};
```

- [ ] **Step 2: Create the public provider**

Create `provider/stardust_public.js`:

```js
'use strict';

const requiredEnv = require('../lib/required-env');

const hostname = requiredEnv('STARDUST_PUBLIC_HOST');
const uuid = requiredEnv('STARDUST_PUBLIC_UUID');

module.exports = {
  type: 'custom',
  nodeList: [
    {
      nodeName: '🇺🇸 stardust-gpu4-cf-xhttp',
      type: 'vless',
      hostname,
      port: 443,
      method: 'none',
      uuid,
      network: 'xhttp',
      tls: true,
      sni: hostname,
      clientFingerprint: 'chrome',
      udpRelay: false,
      xhttpOpts: {
        path: requiredEnv('STARDUST_XHTTP_PATH'),
        mode: 'packet-up',
      },
      clashConfig: { clashCore: 'clash.meta' },
    },
    {
      nodeName: '🇺🇸 stardust-gpu4-cf-ws',
      type: 'vless',
      hostname,
      port: 443,
      method: 'none',
      uuid,
      network: 'ws',
      tls: true,
      sni: hostname,
      clientFingerprint: 'chrome',
      udpRelay: false,
      wsOpts: {
        path: requiredEnv('STARDUST_WS_PATH'),
        headers: { Host: hostname },
      },
      clashConfig: { clashCore: 'clash.meta' },
    },
  ],
};
```

- [ ] **Step 3: Remove the tracked private password**

Change `provider/stardust.js` so the password is loaded from the environment and the node remains Tailscale-only:

```js
'use strict';

const requiredEnv = require('../lib/required-env');

module.exports = {
  type: 'custom',
  nodeList: [
    {
      nodeName: '🇺🇸 stardust-gpu4-ts',
      type: 'shadowsocks',
      hostname: '100.93.145.69',
      port: 1080,
      method: '2022-blake3-aes-256-gcm',
      password: requiredEnv('STARDUST_PRIVATE_SS_PASSWORD'),
      clashConfig: { clashCore: 'clash.meta' },
      udpRelay: true,
    },
  ],
};
```

- [ ] **Step 4: Run provider tests**

Run:

```bash
npm test
```

Expected: public and private node tests PASS; artifact separation still FAILS.

- [ ] **Step 5: Commit provider implementation**

```bash
git add lib/required-env.js provider/stardust_public.js provider/stardust.js
git commit -m "feat: add environment-backed Cloudflare proxy nodes"
```

## Task 3: Split artifacts and neutralize transport health checks

**Files:**
- Modify: `surgio.conf.js:49-105`
- Modify: `template/clash.tpl:207-227`
- Modify: `template/clash_web3.tpl`
- Test: `test/stardust-providers.test.js`

- [ ] **Step 1: Split router and desktop artifacts**

Keep the existing `stardust_5b4d987c-4766-41b5-a87a-a6fbb4ea3e4d.yaml` name for the router, change its provider to `stardust_public`, and add a private artifact:

```js
{
  name: `stardust_${uuid}.yaml`,
  template: 'clash',
  provider: 'stardust_public',
  combineProviders: ['hailong', 'ecydy', 'ikuuu', 'hailong2'],
  customParams: { dns: true },
},
{
  name: `stardust_private_${uuid}.yaml`,
  template: 'clash',
  provider: 'stardust_public',
  combineProviders: ['stardust', 'hailong', 'ecydy', 'ikuuu', 'hailong2'],
  customParams: { dns: true },
},
```

Change `web3.yaml` to use `stardust_public`. Change gateway authentication to:

```js
gateway: {
  auth: true,
  accessToken: require('./lib/required-env')('SURGIO_GATEWAY_TOKEN'),
  useCacheOnError: true,
},
```

- [ ] **Step 2: Replace site-specific health checks**

In `template/clash.tpl`, replace both the AI and US test URLs with:

```yaml
url: {{ proxyTestUrl }}
```

Apply the same rule to any OpenAI, Hulu, Netflix, or region-specific `url-test` URL in `template/clash_web3.tpl`. Do not change routing rules; only change liveness checks.

- [ ] **Step 3: Add health-check assertions**

Append to `test/stardust-providers.test.js`:

```js
const fs = require('node:fs');

test('transport health checks do not depend on region-specific sites', () => {
  for (const file of ['template/clash.tpl', 'template/clash_web3.tpl']) {
    const content = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(content, /url:\s+https:\/\/(?:chat\.openai\.com|www\.hulu\.com)/);
  }
});
```

- [ ] **Step 4: Run unit tests and lint**

```bash
npm test
npm run lint
```

Expected: PASS.

- [ ] **Step 5: Commit artifact separation**

```bash
git add surgio.conf.js template/clash.tpl template/clash_web3.tpl test/stardust-providers.test.js
git commit -m "feat: separate router and Tailscale artifacts"
```

## Task 4: Protect subscription distribution

**Files:**
- Create: `.env.example`
- Modify: `.github/workflows/generate.yml`
- Modify: `README.md`
- Modify locally only: `.env`, `update.sh`

- [ ] **Step 1: Document non-secret variable names**

Create `.env.example`:

```dotenv
AK=
SK=
REDIS_URL=
SURGIO_GATEWAY_TOKEN=
STARDUST_PUBLIC_HOST=
STARDUST_PUBLIC_UUID=
STARDUST_XHTTP_PATH=
STARDUST_WS_PATH=
STARDUST_PRIVATE_SS_PASSWORD=
CLOUDFLARE_TUNNEL_ID=
```

- [ ] **Step 2: Stop CI from uploading credentials to public OSS**

Change `.github/workflows/generate.yml` so the final command block is:

```yaml
- name: Test and generate Surgio artifacts
  env:
    SURGIO_GATEWAY_TOKEN: ${{ secrets.SURGIO_GATEWAY_TOKEN }}
    STARDUST_PUBLIC_HOST: ${{ secrets.STARDUST_PUBLIC_HOST }}
    STARDUST_PUBLIC_UUID: ${{ secrets.STARDUST_PUBLIC_UUID }}
    STARDUST_XHTTP_PATH: ${{ secrets.STARDUST_XHTTP_PATH }}
    STARDUST_WS_PATH: ${{ secrets.STARDUST_WS_PATH }}
    STARDUST_PRIVATE_SS_PASSWORD: ${{ secrets.STARDUST_PRIVATE_SS_PASSWORD }}
    SURGIO_NETWORK_TIMEOUT: 30000
    SURGIO_NETWORK_RETRY: 3
    NODE_OPTIONS: '--no-warnings'
  run: |
    set -e
    set -o pipefail
    npm test
    npm run lint
    npx surgio generate
```

Remove the CI `npx surgio upload` command and the AK/SK debug step. The gateway remains the credential-bearing subscription channel.

- [ ] **Step 3: Make the ignored local update script safe**

Replace `update.sh` locally with:

```bash
#!/bin/bash

set -e
set -o pipefail

set -a
. ./.env
set +a

npm test
npm run lint
npx surgio generate
```

Do not add `update.sh` or `.env` to git. Do not run `surgio upload` after the new UUID is configured.

- [ ] **Step 4: Document authenticated subscription URLs**

Add to `README.md`:

```markdown
## 公共与私人订阅

- 路由器使用 `stardust_5b4d987c-4766-41b5-a87a-a6fbb4ea3e4d.yaml`，只包含 Cloudflare 公共节点和第三方 provider。
- 已加入 Tailscale 的电脑使用 `stardust_private_5b4d987c-4766-41b5-a87a-a6fbb4ea3e4d.yaml`，额外包含 gpu4 私有节点。
- 凭据型 artifact 只通过 Surgio Gateway 分发，URL 必须包含 `access_token`；不得上传到公开 OSS。
- `./update.sh` 只测试、lint 和生成，不执行公开上传。
```

- [ ] **Step 5: Verify no tracked source contains the old credential contract**

Run:

```bash
git grep -nE "accessToken: '[^']+'|password: '[^']+'" -- '*.js'
```

Expected: no tracked gateway token or Shadowsocks password literal in provider/config files.

- [ ] **Step 6: Commit subscription protection**

```bash
git add .env.example .github/workflows/generate.yml README.md
git commit -m "security: protect credential-bearing subscriptions"
```

## Task 5: Add deterministic gpu4 runtime rendering

**Files:**
- Create: `deploy/gpu4/render-config.js`
- Create: `test/gpu4-config.test.js`

- [ ] **Step 1: Write a failing renderer test**

Create `test/gpu4-config.test.js` that runs the renderer into a temporary directory and asserts:

```js
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { render } = require('../deploy/gpu4/render-config');

test('gpu4 configs expose only a loopback origin behind the tunnel', () => {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'gpu4-config-'));
  render(output, {
    STARDUST_PUBLIC_HOST: 'edge.invalid',
    STARDUST_PUBLIC_UUID: '11111111-1111-4111-8111-111111111111',
    STARDUST_XHTTP_PATH: '/xhttp-test',
    STARDUST_WS_PATH: '/ws-test',
    CLOUDFLARE_TUNNEL_ID: '22222222-2222-4222-8222-222222222222',
  });

  const xray = JSON.parse(fs.readFileSync(path.join(output, 'xray.json')));
  assert.deepEqual(xray.inbounds.map(item => item.listen), ['127.0.0.1', '127.0.0.1']);
  assert.deepEqual(xray.inbounds.map(item => item.streamSettings.network), ['xhttp', 'ws']);
  assert.equal(xray.inbounds[0].streamSettings.xhttpSettings.mode, 'packet-up');

  const caddy = fs.readFileSync(path.join(output, 'Caddyfile'), 'utf8');
  assert.match(caddy, /handle_path \/xhttp-test\*/);
  assert.match(caddy, /handle_path \/ws-test\*/);
  assert.match(caddy, /respond "Not Found" 404/);

  const tunnel = JSON.parse(
    fs.readFileSync(path.join(output, 'cloudflare-tunnel.json'), 'utf8')
  );
  assert.deepEqual(tunnel, {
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

  const unit = fs.readFileSync(
    path.join(output, 'stardust-cloudflared.service'),
    'utf8'
  );
  assert.match(
    unit,
    /^ExecStart=\/usr\/local\/bin\/cloudflared --no-autoupdate tunnel run --token-file \/etc\/stardust-proxy\/cloudflared\.token$/m
  );
  assert.doesNotMatch(unit, /credentials-file|Environment=|(?:^|\s)--token(?:=|\s)/m);
});
```

- [ ] **Step 2: Run the renderer test**

```bash
npm test
```

Expected: FAIL because the renderer does not exist.

- [ ] **Step 3: Implement the renderer**

Create `deploy/gpu4/render-config.js`:

```js
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { VlessNodeConfigValidator } = require('surgio/build/validators/vless');

function required(env, name) {
  const value = env[name];
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
}

function hostname(env) {
  const value = required(env, 'STARDUST_PUBLIC_HOST');
  const parsed = new URL(`https://${value}`);
  if (parsed.hostname !== value || parsed.pathname !== '/') {
    throw new Error('STARDUST_PUBLIC_HOST must be a hostname');
  }
  return value;
}

function publicPath(env, name) {
  const value = required(env, name);
  const parsed = new URL(value, 'https://renderer.invalid');
  if (parsed.pathname !== value || value === '/') {
    throw new Error(`${name} must be a non-root URL path`);
  }
  return value;
}

function writePrivate(filename, content) {
  fs.writeFileSync(filename, content, { mode: 0o600 });
  fs.chmodSync(filename, 0o600);
}

function render(output, env) {
  const host = hostname(env);
  const uuid = required(env, 'STARDUST_PUBLIC_UUID');
  const xhttpPath = publicPath(env, 'STARDUST_XHTTP_PATH');
  const wsPath = publicPath(env, 'STARDUST_WS_PATH');
  required(env, 'CLOUDFLARE_TUNNEL_ID');

  VlessNodeConfigValidator.parse({
    nodeName: 'validation',
    type: 'vless',
    hostname: host,
    port: 443,
    method: 'none',
    uuid,
    network: 'xhttp',
    tls: true,
    xhttpOpts: { path: xhttpPath, mode: 'packet-up' },
  });

  const xray = {
    log: { loglevel: 'warning' },
    inbounds: [
      {
        tag: 'vless-xhttp',
        listen: '127.0.0.1',
        port: 10000,
        protocol: 'vless',
        settings: { clients: [{ id: uuid }], decryption: 'none' },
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
        settings: { clients: [{ id: uuid }], decryption: 'none' },
        streamSettings: { network: 'ws', wsSettings: { path: '/' } },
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
  writePrivate(path.join(output, 'xray.json'), `${JSON.stringify(xray, null, 2)}\n`);
  writePrivate(path.join(output, 'Caddyfile'), caddy);
  writePrivate(
    path.join(output, 'cloudflare-tunnel.json'),
    `${JSON.stringify(tunnelConfiguration, null, 2)}\n`
  );
}

if (require.main === module) {
  const output = process.argv[2];
  if (!output) {
    throw new Error('output directory is required');
  }
  render(output, process.env);
  process.stdout.write('Rendered 6 runtime files\n');
}

module.exports = { render };
```

The CLI contract requires a newly created empty output directory:

```bash
node deploy/gpu4/render-config.js "$FRESH_RUNTIME_DIR"
```

Expected stdout: `Rendered 6 runtime files` and no secret values. The six non-secret files are `xray.json`, `Caddyfile`, `cloudflare-tunnel.json`, and `stardust-{xray,caddy,cloudflared}.service`; every file has mode `0600` and the output directory has mode `0700`. `CLOUDFLARE_TUNNEL_ID` remains a validated input but is absent from these files because the configurations payload and token-file unit do not need it.

- [ ] **Step 4: Run tests and inspect rendered bindings**

```bash
npm test
FRESH_RUNTIME_DIR=$(mktemp -d /private/tmp/stardust-gpu4-runtime.XXXXXX)
STARDUST_PUBLIC_HOST=edge.invalid \
STARDUST_PUBLIC_UUID=11111111-1111-4111-8111-111111111111 \
STARDUST_XHTTP_PATH=/xhttp-test \
STARDUST_WS_PATH=/ws-test \
CLOUDFLARE_TUNNEL_ID=22222222-2222-4222-8222-222222222222 \
node deploy/gpu4/render-config.js "$FRESH_RUNTIME_DIR"
rg -n '0\.0\.0\.0|100\.93\.145\.69' "$FRESH_RUNTIME_DIR"
```

Expected: tests PASS; final `rg` returns no matches.

- [ ] **Step 5: Commit runtime rendering**

```bash
git add deploy/gpu4/render-config.js test/gpu4-config.test.js
git commit -m "feat: render loopback-only gpu4 proxy config"
```

## Task 6: Run read-only compatibility and infrastructure preflight

**Files:** none

- [ ] **Step 1: Confirm the router controller and Mihomo build**

Run locally:

```bash
curl --noproxy '*' --fail --silent --show-error http://192.168.51.1:9990/version
curl --noproxy '*' --fail --silent --show-error http://192.168.51.1:9990/configs
```

Expected: JSON identifying Mihomo v1.19.26 and the current running configuration. If the controller requires a secret, repeat with `Authorization: Bearer $MIHOMO_CONTROLLER_SECRET` without printing the secret.

- [ ] **Step 2: Obtain authorization for remote inspection**

Before SSH, state that the exact target is `stardust-gpu4-stardust` and the commands only inspect OS, installed binaries, listeners, systemd services, Xray config-test support, and Cloudflare tunnel login state.

- [ ] **Step 3: Inspect gpu4 without changing it**

Run after authorization:

```bash
ssh stardust-gpu4-stardust 'uname -a; command -v xray; command -v caddy; command -v cloudflared; systemctl is-active xray caddy cloudflared 2>/dev/null || true; systemctl cat xray caddy cloudflared 2>/dev/null || true; ss -lntup; cloudflared tunnel list --output json 2>/dev/null || true'
```

Expected: Linux host details plus an explicit inventory of listeners and existing services. The preflight found an active existing `cloudflared.service` and Open WebUI on port `8080`; both are out of scope for the proxy deployment. If systemd or a required binary is unavailable, stop before mutation and revise the deployment commands for the observed OS; do not install packages by assumption and do not publish an unverified version or checksum.

- [ ] **Step 4: Confirm the exact Mihomo XHTTP schema locally**

Use the installed Surgio mapper and a dummy UUID:

```bash
STARDUST_PUBLIC_HOST=edge.invalid \
STARDUST_PUBLIC_UUID=11111111-1111-4111-8111-111111111111 \
STARDUST_XHTTP_PATH=/xhttp-test \
STARDUST_WS_PATH=/ws-test \
node -e "const p=require('./provider/stardust_public'); const {getClashNodes}=require('surgio/build/utils/clash'); console.log(JSON.stringify(getClashNodes(p.nodeList), null, 2))"
```

Expected: `network: "xhttp"`, `xhttp-opts.mode: "packet-up"`, TLS, SNI, and no TFO/interface binding.

## Task 7: Deploy gpu4 services and Cloudflare Tunnel

**Files:**
- Per-run local runtime: `$LOCAL_RUNTIME_DIR/xray.json`
- Per-run local runtime: `$LOCAL_RUNTIME_DIR/Caddyfile`
- Per-run local runtime: `$LOCAL_RUNTIME_DIR/cloudflare-tunnel.json` (Cloudflare configurations API payload)
- Per-run local secret: `$LOCAL_RUNTIME_DIR/cloudflared.token` (temporary seventh file, never committed or printed)
- Per-run local runtime: `$LOCAL_RUNTIME_DIR/stardust-{xray,caddy,cloudflared}.service`
- Remote config: `/etc/stardust-proxy/`
- Remote units: `/etc/systemd/system/stardust-{xray,caddy,cloudflared}.service`

- [ ] **Step 1: Generate new credentials without printing them**

First set `STARDUST_PUBLIC_HOST` in the ignored `.env` to the chosen hostname from the user's Cloudflare zone. Then rotate every credential with this local command:

```bash
node -e "const crypto=require('node:crypto'); const fs=require('node:fs'); const dotenv=require('dotenv'); const file='.env'; const values=dotenv.parse(fs.readFileSync(file)); if(!values.STARDUST_PUBLIC_HOST) throw new Error('STARDUST_PUBLIC_HOST is required'); Object.assign(values,{STARDUST_PUBLIC_UUID:crypto.randomUUID(),STARDUST_XHTTP_PATH:'/assets/'+crypto.randomBytes(18).toString('hex'),STARDUST_WS_PATH:'/stream/'+crypto.randomBytes(18).toString('hex'),SURGIO_GATEWAY_TOKEN:crypto.randomBytes(32).toString('hex'),STARDUST_PRIVATE_SS_PASSWORD:crypto.randomBytes(32).toString('base64')}); fs.writeFileSync(file,Object.entries(values).map(([key,value])=>key+'='+value).join('\n')+'\n',{mode:0o600}); fs.chmodSync(file,0o600)"
```

Expected: exit 0 and no stdout. Do not reuse any value already present in git history or public OSS.

- [ ] **Step 2: Obtain authorization for the exact external changes**

List these actions before execution: update the existing remotely-managed tunnel configuration through the Cloudflare API using local Wrangler OAuth, fetch its connector token into a per-run mode-`0600` local file, create the `stardust-proxy` system account and dedicated config directory, install verified binaries under `/usr/local/bin` only if Task 6 proves necessary, keep the sixth non-secret API payload local while staging and installing five non-secret deployment files plus the temporary token, enable/restart only the three `stardust-*` services, rotate the private Shadowsocks key, and later replace the router subscription. DNS requires a separate Dashboard/manual action or DNS Edit token. Explicitly state that `llm-open-webui.service`, the active existing `cloudflared.service`, and any existing Xray/Caddy units will not be modified or restarted.

- [ ] **Step 3: Configure the existing remotely-managed tunnel with Wrangler OAuth**

Reuse the existing remotely-managed tunnel selected by `CLOUDFLARE_TUNNEL_ID`; do not place a real tunnel or account identifier in this document and do not create a local credential file. Set `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_TUNNEL_ID`, and the renderer inputs in the current shell without printing them. `deploy/gpu4/prepare-tunnel.js` runs `npx wrangler auth token --json` as a child process with stdout captured in memory, strips any non-JSON Wrangler preamble, parses `{ type, token }`, and never forwards the OAuth token or API response bodies to stdout/stderr.

After Step 4 renders `cloudflare-tunnel.json`, use that captured bearer token for:

1. `PUT /accounts/{account_id}/cfd_tunnel/{tunnel_id}/configurations` with the rendered file as the exact request body.
2. `GET /accounts/{account_id}/cfd_tunnel/{tunnel_id}/configurations`, compare `result.config` with the rendered payload's `config`, and fail closed on any mismatch.
3. `GET /accounts/{account_id}/cfd_tunnel/{tunnel_id}/token`, take `result` only in memory, and write it to `$LOCAL_RUNTIME_DIR/cloudflared.token` with mode `0600`.

The helper may print only fixed success labels. It must reject a missing or non-string token, non-2xx API responses, `success !== true`, configuration drift, or a pre-existing `cloudflared.token`. The local cleanup trap registered in Step 4 covers this temporary seventh secret file.

Wrangler OAuth currently has Tunnel configuration and token permissions but no DNS Records permission. Therefore DNS is a separate gate: create proxied CNAME `$STARDUST_PUBLIC_HOST` pointing to `$CLOUDFLARE_TUNNEL_ID.cfargotunnel.com` in the Cloudflare Dashboard, or use the separate narrowly scoped `CLOUDFLARE_DNS_API_TOKEN`. Verify the proxied record before any edge test; do not retry DNS mutation with the Wrangler OAuth token.

- [ ] **Step 4: Render and validate locally**

Treat the code bodies in Steps 4, 5, and 6 as consecutive sections of one non-interactive Bash script and run that combined script with `bash -se`. The variables and `EXIT` trap created here deliberately remain active across all three sections; do not run them as separate processes or paste them into an interactive shell.

```bash
set -euo pipefail
umask 077
set -a
. ./.env
set +a
: "${CLOUDFLARE_ACCOUNT_ID:?CLOUDFLARE_ACCOUNT_ID is required}"
: "${CLOUDFLARE_TUNNEL_ID:?CLOUDFLARE_TUNNEL_ID is required}"

STAGING_DIR=''
LOCAL_RUNTIME_DIR=$(mktemp -d /private/tmp/stardust-gpu4-runtime.XXXXXX)
case "$LOCAL_RUNTIME_DIR" in
  /private/tmp/stardust-gpu4-runtime.*) ;;
  *) exit 1 ;;
esac
runtime_suffix=${LOCAL_RUNTIME_DIR#/private/tmp/stardust-gpu4-runtime.}
case "$runtime_suffix" in
  ''|*[!A-Za-z0-9]*) exit 1 ;;
esac
chmod 700 "$LOCAL_RUNTIME_DIR"
test "$(stat -f '%Lp' "$LOCAL_RUNTIME_DIR")" = 700
test -z "$(find "$LOCAL_RUNTIME_DIR" -mindepth 1 -maxdepth 1 -print -quit)"

cleanup_deploy_artifacts() {
  local cleanup_status=0
  local staging=${STAGING_DIR:-}
  local runtime=${LOCAL_RUNTIME_DIR:-}
  local runtime_valid=1
  local suffix

  if [[ -n "$staging" ]]; then
    ssh stardust-gpu4-stardust bash -se -- "$staging" <<'REMOTE' || \
      cleanup_status=$?
set -euo pipefail
staging=$1
case "$staging" in
  /tmp/stardust-proxy.*) ;;
  *) exit 1 ;;
esac
suffix=${staging#/tmp/stardust-proxy.}
case "$suffix" in
  ''|*[!A-Za-z0-9]*) exit 1 ;;
esac
rm -rf -- "$staging"
REMOTE
  fi

  if [[ -n "$runtime" ]]; then
    case "$runtime" in
      /private/tmp/stardust-gpu4-runtime.*) ;;
      *) cleanup_status=1; runtime_valid=0 ;;
    esac
    suffix=${runtime#/private/tmp/stardust-gpu4-runtime.}
    case "$suffix" in
      ''|*[!A-Za-z0-9]*) cleanup_status=1; runtime_valid=0 ;;
    esac
    if [[ "$runtime_valid" -eq 1 && -d "$runtime" ]]; then
      if ! rm -rf -- "$runtime"; then
        cleanup_status=1
      fi
    fi
  fi
  return "$cleanup_status"
}
trap cleanup_deploy_artifacts EXIT

runtime_files=(
  xray.json
  Caddyfile
  cloudflare-tunnel.json
  stardust-xray.service
  stardust-caddy.service
  stardust-cloudflared.service
)
node deploy/gpu4/render-config.js "$LOCAL_RUNTIME_DIR"
entry_count=$(find "$LOCAL_RUNTIME_DIR" -mindepth 1 -maxdepth 1 -print | \
  wc -l | tr -d '[:space:]')
test "$entry_count" = 6
for file in "${runtime_files[@]}"; do
  test -f "$LOCAL_RUNTIME_DIR/$file"
  test ! -L "$LOCAL_RUNTIME_DIR/$file"
  test -s "$LOCAL_RUNTIME_DIR/$file"
  test "$(stat -f '%Lp' "$LOCAL_RUNTIME_DIR/$file")" = 600
done
node -e \
  "JSON.parse(require('node:fs').readFileSync(process.argv[1], 'utf8'))" \
  "$LOCAL_RUNTIME_DIR/xray.json"

if command -v xray >/dev/null 2>&1; then
  xray run -test -config "$LOCAL_RUNTIME_DIR/xray.json"
fi
if command -v caddy >/dev/null 2>&1; then
  caddy validate --config "$LOCAL_RUNTIME_DIR/Caddyfile" --adapter caddyfile
fi
node -e \
  "JSON.parse(require('node:fs').readFileSync(process.argv[1], 'utf8'))" \
  "$LOCAL_RUNTIME_DIR/cloudflare-tunnel.json"
node deploy/gpu4/prepare-tunnel.js "$LOCAL_RUNTIME_DIR"
test "$(find "$LOCAL_RUNTIME_DIR" -mindepth 1 -maxdepth 1 -print | \
  wc -l | tr -d '[:space:]')" = 7
test -f "$LOCAL_RUNTIME_DIR/cloudflared.token"
test ! -L "$LOCAL_RUNTIME_DIR/cloudflared.token"
test -s "$LOCAL_RUNTIME_DIR/cloudflared.token"
test "$(stat -f '%Lp' "$LOCAL_RUNTIME_DIR/cloudflared.token")" = 600
```

Expected: a new empty mode-`0700` directory is created for this run; the renderer creates exactly six regular, non-empty, mode-`0600` non-secret files; both JSON files parse and every locally available validator passes. The real helper then PUTs and GET-verifies the remotely-managed configuration and creates `cloudflared.token` as the temporary seventh mode-`0600` file. Its only stdout is `Cloudflare tunnel prepared`; any helper or file check failure blocks deployment. The local runtime remains available only through Step 6 and is covered by the active cleanup trap. Do not proceed unless every check exits 0, and do not include unverified download versions or checksums in deployment commands.

- [ ] **Step 5: Create the isolated service identity and back up its directory**

After authorization, create the non-login service account and dedicated paths. If the dedicated config directory already exists, back up only that directory before replacement:

```bash
ssh stardust-gpu4-stardust 'bash -se' <<'REMOTE'
set -euo pipefail

getent group stardust-proxy >/dev/null || sudo groupadd --system stardust-proxy
id -u stardust-proxy >/dev/null 2>&1 || \
  sudo useradd --system --gid stardust-proxy --home-dir /nonexistent \
    --shell /usr/sbin/nologin stardust-proxy
test "$(id -gn stardust-proxy)" = stardust-proxy
test "$(getent passwd stardust-proxy | cut -d: -f6-7)" = \
  '/nonexistent:/usr/sbin/nologin'

config_dir=/etc/stardust-proxy
test "$config_dir" = /etc/stardust-proxy
legacy_files=()
if sudo test -d "$config_dir"; then
  while IFS= read -r entry; do
    test "$(dirname "$entry")" = "$config_dir"
    base=$(basename "$entry")
    case "$base" in
      cloudflared.yml) ;;
      ????????-????-????-????-????????????.json)
        stem=${base%.json}
        case "$stem" in
          *[!0-9A-Fa-f-]*) exit 1 ;;
        esac
        ;;
      *) continue ;;
    esac
    legacy_files+=("$entry")
    printf 'Legacy Tunnel file: %s\n' "$entry"
  done < <(sudo find "$config_dir" -mindepth 1 -maxdepth 1 \
    \( -name cloudflared.yml -o -name '*.json' \) -print)

  backup_dir="/var/backups/stardust-proxy/$(date +%Y%m%d-%H%M%S)"
  sudo install -d -o root -g root -m 700 "$backup_dir"
  sudo cp -a "$config_dir" "$backup_dir"/
  sudo test -d "$backup_dir/stardust-proxy"
  printf '%s\n' "$backup_dir"

  if sudo test -e "$config_dir/cloudflare-tunnel.json" || \
    sudo test -L "$config_dir/cloudflare-tunnel.json"; then
    printf 'Unexpected local-only API artifact in remote config\n' >&2
    exit 1
  fi
  for legacy in "${legacy_files[@]}"; do
    test "$(dirname "$legacy")" = "$config_dir"
    if sudo test -L "$legacy"; then
      printf 'Refusing legacy Tunnel symlink: %s\n' "$legacy" >&2
      exit 1
    fi
    sudo test -f "$legacy"
    sudo rm -- "$legacy"
  done
fi

sudo install -d -o stardust-proxy -g stardust-proxy -m 700 \
  "$config_dir"
test "$(sudo stat -c '%U:%G:%a' "$config_dir")" = \
  'stardust-proxy:stardust-proxy:700'
REMOTE
```

Record the legacy inventory and returned backup directory. Removal is allowed only after strict `/etc/stardust-proxy` path checks and a verified backup. The migration removes only `cloudflared.yml` and UUID-named credentials JSON; it must not remove `xray.json`, the local-only `cloudflare-tunnel.json` request artifact, or any unrelated JSON. The old layout was never deployed, so the inventory is normally empty. Do not back up, replace, or delete `/etc/cloudflared/config.yml` or other services' configuration.

- [ ] **Step 6: Install the isolated configs and units**

Create a random mode-`0700` remote staging directory and register cleanup before copying anything. `cloudflare-tunnel.json` is a local PUT request artifact and is never copied or permanently installed. Copy only five non-secret deployment files (`xray.json`, `Caddyfile`, and three units) plus the temporary `cloudflared.token`, forcing every staging file to mode `0600`. The cleanup trap runs on both success and failure, so no second secret-bearing copy remains under `/tmp`. Install the token as `/etc/stardust-proxy/cloudflared.token` owned by `stardust-proxy:stardust-proxy` with mode `0600`; never use a credentials JSON, command-line token, or `Environment=` token.

```bash
set -euo pipefail
: "${LOCAL_RUNTIME_DIR:?Step 4 must run in this shell first}"
test -d "$LOCAL_RUNTIME_DIR"
test "$(stat -f '%Lp' "$LOCAL_RUNTIME_DIR")" = 700
deploy_files=(
  xray.json
  Caddyfile
  stardust-xray.service
  stardust-caddy.service
  stardust-cloudflared.service
)
for file in "${deploy_files[@]}"; do
  test -f "$LOCAL_RUNTIME_DIR/$file"
  test ! -L "$LOCAL_RUNTIME_DIR/$file"
  test -s "$LOCAL_RUNTIME_DIR/$file"
  test "$(stat -f '%Lp' "$LOCAL_RUNTIME_DIR/$file")" = 600
done
test -f "$LOCAL_RUNTIME_DIR/cloudflare-tunnel.json"
test ! -L "$LOCAL_RUNTIME_DIR/cloudflare-tunnel.json"
test -f "$LOCAL_RUNTIME_DIR/cloudflared.token"
test ! -L "$LOCAL_RUNTIME_DIR/cloudflared.token"
test -s "$LOCAL_RUNTIME_DIR/cloudflared.token"
test "$(stat -f '%Lp' "$LOCAL_RUNTIME_DIR/cloudflared.token")" = 600

STAGING_DIR=$(ssh stardust-gpu4-stardust 'bash -se' <<'REMOTE'
set -euo pipefail
umask 077
mktemp -d /tmp/stardust-proxy.XXXXXX
REMOTE
)
case "$STAGING_DIR" in
  /tmp/stardust-proxy.*) ;;
  *) exit 1 ;;
esac
staging_suffix=${STAGING_DIR#/tmp/stardust-proxy.}
case "$staging_suffix" in
  ''|*[!A-Za-z0-9]*) exit 1 ;;
esac
scp \
  "$LOCAL_RUNTIME_DIR/xray.json" \
  "$LOCAL_RUNTIME_DIR/Caddyfile" \
  "$LOCAL_RUNTIME_DIR/cloudflared.token" \
  "$LOCAL_RUNTIME_DIR/stardust-xray.service" \
  "$LOCAL_RUNTIME_DIR/stardust-caddy.service" \
  "$LOCAL_RUNTIME_DIR/stardust-cloudflared.service" \
  "stardust-gpu4-stardust:$STAGING_DIR/"

ssh stardust-gpu4-stardust bash -se -- "$STAGING_DIR" <<'REMOTE'
set -euo pipefail
staging=$1
case "$staging" in
  /tmp/stardust-proxy.*) ;;
  *) exit 1 ;;
esac
suffix=${staging#/tmp/stardust-proxy.}
case "$suffix" in
  ''|*[!A-Za-z0-9]*) exit 1 ;;
esac
deploy_files='xray.json Caddyfile stardust-xray.service stardust-caddy.service stardust-cloudflared.service'
test "$(stat -c '%a' "$staging")" = 700
for file in $deploy_files; do
  test -f "$staging/$file"
  chmod 600 "$staging/$file"
  test "$(stat -c '%a' "$staging/$file")" = 600
done
test -f "$staging/cloudflared.token"
chmod 600 "$staging/cloudflared.token"
test "$(stat -c '%a' "$staging/cloudflared.token")" = 600
test "$(find "$staging" -mindepth 1 -maxdepth 1 -print | \
  wc -l | tr -d '[:space:]')" = 6

sudo install -o stardust-proxy -g stardust-proxy -m 600 \
  "$staging/xray.json" /etc/stardust-proxy/xray.json
sudo install -o stardust-proxy -g stardust-proxy -m 600 \
  "$staging/Caddyfile" /etc/stardust-proxy/Caddyfile
sudo install -o stardust-proxy -g stardust-proxy -m 600 \
  "$staging/cloudflared.token" /etc/stardust-proxy/cloudflared.token
for unit in stardust-xray.service stardust-caddy.service stardust-cloudflared.service; do
  sudo install -o root -g root -m 600 \
    "$staging/$unit" "/etc/systemd/system/$unit"
done

for file in xray.json Caddyfile cloudflared.token; do
  test "$(sudo stat -c '%U:%G:%a' "/etc/stardust-proxy/$file")" = \
    'stardust-proxy:stardust-proxy:600'
done
for unit in stardust-xray.service stardust-caddy.service stardust-cloudflared.service; do
  test "$(sudo stat -c '%U:%G:%a' "/etc/systemd/system/$unit")" = \
    'root:root:600'
done

sudo -u stardust-proxy /usr/local/bin/xray run -test \
  -config /etc/stardust-proxy/xray.json
sudo -u stardust-proxy /usr/local/bin/caddy validate \
  --config /etc/stardust-proxy/Caddyfile --adapter caddyfile
test -s /etc/stardust-proxy/cloudflared.token
sudo -u stardust-proxy test -r /etc/stardust-proxy/cloudflared.token
sudo systemd-analyze verify \
  /etc/systemd/system/stardust-xray.service \
  /etc/systemd/system/stardust-caddy.service \
  /etc/systemd/system/stardust-cloudflared.service
REMOTE

cleanup_deploy_artifacts
trap - EXIT
unset STAGING_DIR LOCAL_RUNTIME_DIR runtime_files deploy_files
```

Expected: remote staging contains exactly five non-secret deployment files plus the token; `/etc/stardust-proxy` receives only Xray, Caddy, and the token while the three units go to systemd. `cloudflare-tunnel.json` remains only in the local random runtime until cleanup. Owner/mode checks, Xray/Caddy validators, token existence/readability, and systemd unit verification succeed. If any command fails, the shell exits immediately and the shared trap attempts both remote staging and local runtime cleanup. On success, explicit cleanup removes both directories before disabling the trap. Do not proceed to Step 7 unless this entire block exits 0.

- [ ] **Step 7: Enable only the isolated services and verify local listeners**

Reload systemd and enable/restart only the three `stardust-*` units. Then verify their listeners and the untouched existing services:

```bash
ssh stardust-gpu4-stardust 'bash -se' <<'REMOTE'
set -euo pipefail

sudo systemctl daemon-reload
sudo systemctl enable --now \
  stardust-xray.service \
  stardust-caddy.service \
  stardust-cloudflared.service
for service in \
  stardust-xray.service \
  stardust-caddy.service \
  stardust-cloudflared.service \
  cloudflared.service \
  llm-open-webui.service; do
  test "$(systemctl is-active "$service")" = active
done
sudo systemctl --no-pager --full status \
  stardust-xray.service \
  stardust-caddy.service \
  stardust-cloudflared.service
sudo ss -lntp
status=$(curl --silent --show-error http://127.0.0.1:18080/ \
  -o /dev/null -w '%{http_code}')
test "$status" = 404
REMOTE
```

Expected: the three `stardust-*` services are active; Xray listens only on `127.0.0.1:10000` and `127.0.0.1:10001`; Caddy only on `127.0.0.1:18080`; root path returns 404. Existing `cloudflared.service` remains active and unchanged, and port `8080` remains assigned to `llm-open-webui.service`. Do not run `restart`, `stop`, `disable`, or `enable` against either existing service.

- [ ] **Step 8: Verify DNS, API configuration, and Cloudflare edge behavior**

```bash
set -euo pipefail
umask 077
set -a
. ./.env
set +a
: "${CLOUDFLARE_ACCOUNT_ID:?CLOUDFLARE_ACCOUNT_ID is required}"
: "${CLOUDFLARE_TUNNEL_ID:?CLOUDFLARE_TUNNEL_ID is required}"

VERIFY_RUNTIME_DIR=''
cleanup_verify_runtime() {
  local runtime=${VERIFY_RUNTIME_DIR:-}
  local suffix
  [[ -n "$runtime" ]] || return 0
  case "$runtime" in
    /private/tmp/stardust-gpu4-verify.*) ;;
    *) return 1 ;;
  esac
  suffix=${runtime#/private/tmp/stardust-gpu4-verify.}
  case "$suffix" in
    ''|*[!A-Za-z0-9]*) return 1 ;;
  esac
  rm -rf -- "$runtime"
}
trap cleanup_verify_runtime EXIT

VERIFY_RUNTIME_DIR=$(mktemp -d /private/tmp/stardust-gpu4-verify.XXXXXX)
chmod 700 "$VERIFY_RUNTIME_DIR"
test "$(stat -f '%Lp' "$VERIFY_RUNTIME_DIR")" = 700
test -z "$(find "$VERIFY_RUNTIME_DIR" -mindepth 1 -maxdepth 1 -print -quit)"
verify_files=(
  xray.json
  Caddyfile
  cloudflare-tunnel.json
  stardust-xray.service
  stardust-caddy.service
  stardust-cloudflared.service
)
node deploy/gpu4/render-config.js "$VERIFY_RUNTIME_DIR"
test "$(find "$VERIFY_RUNTIME_DIR" -mindepth 1 -maxdepth 1 -print | \
  wc -l | tr -d '[:space:]')" = 6
for file in "${verify_files[@]}"; do
  test -f "$VERIFY_RUNTIME_DIR/$file"
  test ! -L "$VERIFY_RUNTIME_DIR/$file"
  test -s "$VERIFY_RUNTIME_DIR/$file"
  test "$(stat -f '%Lp' "$VERIFY_RUNTIME_DIR/$file")" = 600
done
node deploy/gpu4/prepare-tunnel.js "$VERIFY_RUNTIME_DIR" --verify-only
test "$(find "$VERIFY_RUNTIME_DIR" -mindepth 1 -maxdepth 1 -print | \
  wc -l | tr -d '[:space:]')" = 6
test ! -e "$VERIFY_RUNTIME_DIR/cloudflared.token"
test ! -L "$VERIFY_RUNTIME_DIR/cloudflared.token"
cleanup_verify_runtime
trap - EXIT
unset VERIFY_RUNTIME_DIR verify_files

node deploy/gpu4/verify-dns.js
```

This block is independent from the deployment shell: it loads the ignored environment without printing it, creates a fresh random mode-`0700` runtime, re-renders and validates exactly six mode-`0600` files, and invokes `prepare-tunnel.js --verify-only`. Verify-only performs one configurations GET and exact comparison; it never PUTs, accesses the token endpoint, or creates/modifies `cloudflared.token`. The cleanup trap removes the verification runtime on success or failure.

Only after configuration verification and cleanup does `verify-dns.js` run. It uses `CLOUDFLARE_DNS_API_TOKEN` only in memory, selects the matching active zone, and exact-checks one record with `type=CNAME`, `name=$STARDUST_PUBLIC_HOST`, `content=$CLOUDFLARE_TUNNEL_ID.cfargotunnel.com`, and `proxied=true`. If the token is absent it fails closed and requires Dashboard/Chrome evidence; the edge test must not continue automatically. With a token, the helper performs the operational second gate itself: HTTPS root status must be 404 and both `server: cloudflare` and `cf-ray` must exist. Its only stdout is `Cloudflare DNS and edge verified`. All commands in this block must succeed for Step 8 to pass.

## Task 8: Deploy the protected gateway and generate artifacts

**Files:** deployment environment only; `dist/` remains ignored

- [ ] **Step 1: Configure gateway environment secrets**

Set `SURGIO_GATEWAY_TOKEN`, `STARDUST_PUBLIC_HOST`, `STARDUST_PUBLIC_UUID`, `STARDUST_XHTTP_PATH`, `STARDUST_WS_PATH`, and `STARDUST_PRIVATE_SS_PASSWORD` in the existing Netlify/Vercel gateway environment. Do not place values in `vercel.json`, `netlify.toml`, GitHub workflow YAML, or repository files.

- [ ] **Step 2: Deploy the existing gateway**

Use the currently active hosting target from `urlBase`. Verify without authentication:

```bash
curl --silent --show-error -o /dev/null -w '%{http_code}\n' "https://surgio.netlify.app/get-artifact/stardust_5b4d987c-4766-41b5-a87a-a6fbb4ea3e4d.yaml"
```

Expected: HTTP 401.

Verify with the token without printing the response body:

```bash
curl --fail --silent --show-error \
  -o /private/tmp/stardust-router.yaml \
  "https://surgio.netlify.app/get-artifact/stardust_5b4d987c-4766-41b5-a87a-a6fbb4ea3e4d.yaml?access_token=$SURGIO_GATEWAY_TOKEN"
```

Expected: HTTP success and a non-empty artifact.

- [ ] **Step 3: Generate and inspect artifacts locally**

```bash
./update.sh
rg -n '100\.93\.145\.69|interface-name:|tfo: true' dist/stardust_5b4d987c-4766-41b5-a87a-a6fbb4ea3e4d.yaml
rg -n 'network: xhttp|mode: packet-up|network: ws' dist/stardust_5b4d987c-4766-41b5-a87a-a6fbb4ea3e4d.yaml
```

Expected: first `rg` has no matches; second finds both public transports.

- [ ] **Step 4: Validate with Mihomo**

```bash
verge-mihomo -t -d /private/tmp/mihomo-check -f dist/stardust_5b4d987c-4766-41b5-a87a-a6fbb4ea3e4d.yaml
```

Expected: configuration test succeeds. If only the router binary is authoritative, perform the same validation through Magic Catling before switching the active subscription.

## Task 9: Cut over the router and verify end to end

**Files:** Magic Catling subscription state; no repository files

- [ ] **Step 1: Obtain authorization for router cutover and key rotation**

State the exact new authenticated subscription URL, that Magic Catling will reload Mihomo, and that the old private Shadowsocks password will be invalidated after public connectivity succeeds.

- [ ] **Step 2: Replace the router subscription**

Configure Magic Catling to use the authenticated public artifact and reload it. Confirm Zashboard lists both `stardust-gpu4-cf-xhttp` and `stardust-gpu4-cf-ws`, but not `stardust-gpu4-ts`.

- [ ] **Step 3: Test XHTTP first**

Select the XHTTP node manually and test:

```bash
curl --fail --silent --show-error https://www.gstatic.com/generate_204 -o /dev/null
curl --fail --silent --show-error https://chat.openai.com/cdn-cgi/trace -o /private/tmp/openai-trace.txt
```

Expected: transport test succeeds; application test returns through gpu4. Inspect Mihomo logs for absence of `protocol not available`, `unsupported network`, `no such device`, and TFO errors.

- [ ] **Step 4: Test the WebSocket compatibility node**

Select the WebSocket node manually and repeat the neutral transport test. Expected: success without changing the XHTTP node definition.

- [ ] **Step 5: Verify active-probe behavior and origin hiding**

From a device not using Tailscale, request the hostname root and five random paths. Expected: ordinary 404 responses. Confirm DNS returns Cloudflare addresses and a scan of the known gpu4 public address does not expose Xray, Caddy, or Shadowsocks public ports.

- [ ] **Step 6: Rotate the old private Shadowsocks key**

After both public transports pass, apply the new `STARDUST_PRIVATE_SS_PASSWORD` to the Tailscale-only service, restart only that service, and verify the private desktop artifact connects while the old key fails.

- [ ] **Step 7: Retire the leaked public artifact**

With explicit destructive-cloud authorization, remove or deny public access to the old OSS credential-bearing artifact. Confirm its old URL no longer returns configuration content. Do not delete public rule-only files used by `rule-providers`.

- [ ] **Step 8: Run the complete regression suite**

```bash
npm test
npm run lint
./update.sh
git diff --check
git status --short
```

Expected: tests and lint pass, generation succeeds, no whitespace errors, and only intentional changes remain.

- [ ] **Step 9: Commit documentation evidence**

Update `README.md` with final non-secret hostname labels, validation commands, and service names, then commit without runtime credentials:

```bash
git add README.md
git commit -m "docs: add Cloudflare proxy operations runbook"
```

## Completion criteria

- Router artifact contains XHTTP and WebSocket Cloudflare nodes and no Tailscale address.
- Private artifact additionally contains the Tailscale Shadowsocks node.
- New credentials never appear in tracked files, command output, public OSS, or test fixtures.
- gpu4 public DNS exposes only Cloudflare, and origin proxy listeners bind only to loopback or Tailscale.
- Unknown public paths return ordinary 404.
- XHTTP and WebSocket both pass from a non-Tailscale client.
- Transport health checks no longer depend on OpenAI or Hulu availability.
- Old Shadowsocks credentials are invalid and old credential-bearing OSS artifacts are no longer publicly readable.
