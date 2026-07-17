# Cloudflare XHTTP 公共代理设计

## 目标

为没有加入 Tailscale 的路由器和普通电脑提供可用的 gpu4 代理入口，同时降低以下风险：

1. 公网扫描直接发现 Shadowsocks 服务或 gpu4 源站地址。
2. 网络观察者根据裸代理协议、固定代理端口或 WebSocket Upgrade 特征进行批量识别。
3. 主动探测者在不知道有效路径和凭据时确认代理服务存在。
4. 私有 Tailscale 地址被错误分发给无法访问 tailnet 的设备。

本设计不承诺匿名或不可追踪。Cloudflare、域名注册商、服务器提供商以及长时间流量时序仍可能形成关联。针对账户和付款身份的调查不在设计保证范围内。

## 约束

- Cloudflare 套餐预算为每月 5 美元。
- 不依赖 Cloudflare Spectrum；自定义 TCP/UDP Spectrum 不属于该预算范围。
- 普通客户端不得要求安装 Tailscale、WARP 或 `cloudflared`。
- 路由器使用 Magic Catling 2 和 Mihomo。当前报告版本为 v1.19.26，但必须以实际配置加载结果确认 XHTTP 能力。
- gpu4 不为公共节点开放 Shadowsocks、XHTTP 或管理端口。
- Cloudflare Workers 不承载代理数据，只可用于普通网站内容或轻量健康检查。
- 公共入口以 TCP 流量为主；第一阶段不承诺通用 UDP 转发。

## 方案选择

公共主入口采用：

`VLESS + XHTTP packet-up + TLS + Cloudflare Tunnel`

另设一个独立的手动兼容入口：

`VLESS + WebSocket + TLS + Cloudflare Tunnel`

XHTTP 与 WebSocket 是并列传输方式，不互相嵌套。Mihomo 不实施自动协议降级；用户可以在代理组中手动选择兼容入口。XHTTP 选择 `packet-up`，因为它把上行拆成普通 HTTP POST 请求，比依赖双向流式上传的模式更能容忍 CDN、反向代理和 Tunnel 的缓冲行为。

## 架构

```text
Magic Catling / Mihomo
  -> Cloudflare 443/TLS
  -> Cloudflare Tunnel
  -> 按主机名和路径分流
       -> XHTTP packet-up 路径 -> Xray-core loopback 入站
       -> WebSocket 兼容路径   -> Xray-core loopback 入站
       -> 其他路径             -> 正常网站或普通 404
  -> Internet

Tailscale 客户端
  -> 100.93.145.69:1080
  -> 原 Shadowsocks 2022 私有入口
```

### Cloudflare 边缘与 Tunnel

- 使用 Cloudflare 托管的域名和橙云代理主机名。
- `cloudflared` 在 gpu4 上以 remotely-managed connector token 建立仅出站的 named tunnel；ingress 和 WARP routing 配置保存在 Cloudflare API，不使用本地 Tunnel YAML 或 account certificate credentials JSON。
- Tunnel 根据主机名和路径把请求直接送到 loopback 服务，避免经过 Workers。
- 未匹配的路径返回正常网站内容或普通 404，不泄露 Xray、XHTTP、VLESS 或内部端口信息。
- gpu4 防火墙不开放公共代理入站端口；公网只能看到 Cloudflare 边缘地址。
- ECH 仅作为客户端和网络均支持时的增强项，不能作为隐藏域名的必要条件或验收条件。

### gpu4 服务

- 公共代理使用三个独立 unit：`stardust-xray.service`、`stardust-caddy.service` 和 `stardust-cloudflared.service`；它们统一以无登录权限的 `stardust-proxy` 账户运行，并只读取 `/etc/stardust-proxy`。
- `stardust-cloudflared.service`：公共代理专属的 Cloudflare 连接器，仅从 `/etc/stardust-proxy/cloudflared.token` 读取 remotely-managed Tunnel token 并建立出站连接；token 不得出现在命令行、`Environment=`、日志或 git 中。不得覆盖或重启 gpu4 已有且 active 的 `cloudflared.service`，因为现有 unit 可能承载其他 Tunnel。
- Caddy 仅监听 `127.0.0.1:18080`，作为 Tunnel 的本地 HTTP origin；关闭 admin API 和配置持久化，因此不需要向无 home 的服务账户目录写入状态。只读预检确认 `127.0.0.1:8080` 已由现有 Open WebUI 占用，`18080` 实测空闲。
- `xray-core`：提供两个仅监听 `127.0.0.1` 的 VLESS 入站，一个 XHTTP，一个 WebSocket。
- 普通网站服务：处理根路径和所有未匹配路径。
- 三个专属 unit 使用固定的 `/usr/local/bin` 二进制路径、`network-online.target` 依赖、失败重启和不阻断 loopback/出站网络的 systemd 加固。部署和验证不得操作 `llm-open-webui.service`、`cloudflared.service` 或其他既有 unit。
- 原 Shadowsocks 2022 服务继续只面向 Tailscale，不作为公共入口。
- 所有公共入口凭据重新生成；现有仓库和公开 OSS 中出现过的 Shadowsocks 密钥视为已泄露并轮换。

## 客户端和 Surgio 配置

### 节点分离

Surgio 将节点拆成两个 provider：

- `stardust_public`：包含 Cloudflare XHTTP 主节点和 Cloudflare WebSocket 手动兼容节点，供路由器和普通电脑使用。
- `stardust_private`：包含 Tailscale Shadowsocks 节点，只供已加入 tailnet 的个人设备使用。

路由器 artifact 不得引用 `100.64.0.0/10` 地址。私人桌面 artifact 可以组合 public 和 private provider。

### 凭据与订阅

- VLESS UUID、XHTTP 路径和 WebSocket 路径分别生成，不复用现有 Shadowsocks 密钥。
- 含私人节点或公共节点凭据的 artifact 不上传到无需鉴权即可读取的 OSS URL。
- 订阅入口必须要求不可猜测的访问令牌；访问令牌与节点 UUID 分离，任一泄露时可以单独轮换。
- 仓库只保存环境变量名或部署时注入接口，不提交真实 UUID、秘密路径、Tunnel token 或 Cloudflare API token。

### Mihomo 能力门槛

部署前先用最小节点配置验证 Magic Catling 当前 binary 是否接受 `network: xhttp` 及对应 `xhttp-opts`。验收包括：

1. 配置校验成功且节点出现在代理列表。
2. TCP 网站访问成功。
3. 失败日志不是 `unsupported network`、`protocol not available` 或未知字段错误。
4. 连续连接和空闲后重连均成功。

如果当前 binary 不通过门槛，则先替换为官方、架构匹配且支持 XHTTP 的 Mihomo binary；不能通过模板静默改回 WebSocket。WebSocket 节点保留为用户手动选择的兼容入口。

## 流量与健康检查

- 节点连通性测试使用中立的 HTTP 204 地址，只验证传输可达性。
- OpenAI、Hulu 等区域性站点不再作为节点存活判据，避免把站点地区限制误判为代理失效。
- AI 可用性作为独立检查，不影响基础节点在代理组中的存活状态。
- XHTTP 和 WebSocket 分别检查，以便区分 Cloudflare/Tunnel 故障与单一传输兼容问题。
- 公共节点第一阶段设置 `udp: false`；需要 UDP 的设备继续使用其他明确支持 UDP 的节点。

## 失败处理

- XHTTP 不可用但 WebSocket 可用：保留 XHTTP 失败证据，用户可手动选择 WebSocket，不自动改写协议。
- 两个公共入口都不可用：检查 Cloudflare DNS、Tunnel 状态、gpu4 loopback 服务和 Xray 日志，避免直接暴露源站端口作为临时修复。
- 域名被阻断：使用独立配置和独立凭据的备用主机名进行人工切换；不实现自动域名轮换。
- 凭据泄露：轮换对应 UUID、路径或订阅令牌，不复用旧值。
- Tunnel 中断：Tailscale 私有节点继续独立工作，但不会被当作普通路由器的自动后备节点。

## 验证

### 配置验证

- Xray 配置测试通过。
- `prepare-tunnel.js` 通过 `npx wrangler auth token --json` 在内存中取得 OAuth token，PUT Cloudflare configurations API、GET 回读并与本地渲染的 `cloudflare-tunnel.json` payload 做 exact compare，然后将 connector token 原子写入本次随机 runtime；stdout 只能包含固定成功消息。
- 边缘验收前必须在全新随机 runtime 重新渲染，再运行 `prepare-tunnel.js --verify-only`；该模式只能 GET configurations 并 exact compare，不得 PUT、访问 token endpoint 或创建/修改 token 文件。
- `/etc/stardust-proxy/cloudflared.token` 存在、权限仅允许服务账户读取，且 systemd unit 使用 `--token-file`，不含 token 明文、`Environment=`、credentials JSON 或本地 Tunnel YAML。
- Surgio lint 和 artifact 生成通过。
- 生成的路由器 artifact 不包含 Tailscale IP、真实密钥、Tunnel token 或 `tfo: true`。
- 私人 artifact 与公共 artifact 的 provider 边界符合设计。

### 网络验证

- 从未加入 Tailscale 的网络通过 XHTTP 节点访问普通 HTTPS 网站。
- 从未加入 Tailscale 的网络手动选择 WebSocket 节点也能访问。
- 对公共主机名根路径和随机路径探测时只得到正常网站内容或普通 404。
- gpu4 公网地址扫描不到公共 Shadowsocks、XHTTP、WebSocket 或管理端口。
- 路由器重启、Mihomo 重载和 Tunnel 重连后恢复正常。

### 回归验证

- 已有香港、新加坡等 provider 不因新增节点而失效。
- AI 代理组不再因为 Hulu 或 OpenAI 健康检查把传输正常的节点判死。
- Tailscale 客户端仍可使用轮换后的私有 Shadowsocks 节点。

## 实施顺序

1. 确认 Cloudflare 域名、gpu4 操作系统和现有 Xray/cloudflared 状态。
2. 验证 Magic Catling Mihomo binary 的 XHTTP 客户端能力。
3. 生成并安全保存新的公共与私有凭据。
4. 使用本地 Wrangler OAuth 创建或复用 remotely-managed Cloudflare Tunnel，并运行 `prepare-tunnel.js` 在内存中调用 Cloudflare API 写入 ingress 配置、GET exact 回读、取得 connector token；不得把 OAuth token 或 Tunnel token 输出到 stdout。
5. renderer 在本次随机本地 runtime 生成六个非 secret 产物；`cloudflare-tunnel.json` 仅供本地 API PUT，绝不 scp 或永久安装。gpu4 只安装 `xray.json`、`Caddyfile`、三个 `stardust-*` unit 和本次运行临时生成的 token 文件，不复用既有服务。
6. 在 Cloudflare Dashboard 手工创建 DNS，或使用单独具备 DNS Edit 权限的 `CLOUDFLARE_DNS_API_TOKEN`：proxied CNAME `$STARDUST_PUBLIC_HOST` 指向 `$CLOUDFLARE_TUNNEL_ID.cfargotunnel.com`。Wrangler OAuth 当前没有 DNS Records 权限；`verify-dns.js` 必须 exact 验证 CNAME 后再要求根路径返回 404 且同时存在 Cloudflare `server` 与 `cf-ray` headers。缺少 DNS token 时 helper fail closed，并要求 Dashboard/Chrome evidence，edge test 不得继续。
7. 从非 Tailscale 网络验证 XHTTP 与 WebSocket。
8. 拆分 Surgio public/private provider 和 artifact。
9. 修改健康检查并生成、lint、上传订阅。
10. 路由器加载公共 artifact 后进行端到端验证。
11. 轮换旧 Shadowsocks 密钥并确认公开 OSS 不再分发旧凭据。

## 实施授权边界

本地 Surgio 文件修改、生成和 lint 属于常规实现步骤。SSH 修改 gpu4、创建或修改 Cloudflare Tunnel/DNS、重启远端服务、上传订阅以及轮换现网密钥会改变外部运行状态，执行前必须明确列出目标和动作并取得用户授权。
