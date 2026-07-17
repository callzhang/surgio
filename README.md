# Stardust科学上网Clash脚本生成器
[![Netlify Status](https://api.netlify.com/api/v1/badges/b1007d37-183e-4e01-b5d5-798bd555a58c/deploy-status)](https://app.netlify.com/sites/surgio/deploys)

**名词定义**
- 脚本：clash使用的脚本，即.yaml文件
- 模板：本工具使用生成脚本的模板，即.tpl文件
- 规则：clash科学上网的规则

**文件结构**
![Image](surgio.png "功能分解")
- surgio.conf.js：主模板文件
    - remoteSnippets：定义了远程规则，其中gfwlist为我们自己维护
    - artifacts：定了生成的模板文件
    - gateway：定义了远程部署方式
- provider: 保存了我们的几个梯子源
    - stardust: 我们自己部署的梯子，当前包含 gpu4 Shadowsocks 节点
    - hailong: BigME Clash 订阅源
    - liangxin: 良心云 Clash 订阅源，当前订阅 token 不可用，暂未参与 artifact
    - ecydy: Ecydy Clash 订阅源
    - ikuuu: Ikuuu Clash 订阅源
    - hitun/no626: 历史 provider，未必会参与当前 artifact；hitun 当前域名不可解析，暂未启用
- template：模板文件，用于生成最后的clash脚本
    - snippet：规则集
        - my_rules：自定义规则
        - 其他：网友自定义规则
    - clash.tpl：脚本模版
        - 配置逻辑：按区域分梯子，每隔一定时间测速，最后使用“自动选择”来选择最快的区域的梯子
        - 效果：全自动配置，无需手动

**使用方式**
- 首先需要在翻墙环境才可以下载remote snippets
- 本地生成：`npx surgio generate`，生成的模板会保存在“dist”文件夹里
- 校验 Clash 配置：`verge-mihomo -t -d <Clash Verge 配置目录> -f dist/<配置文件名>.yaml`
- 一键校验并生成：完成下方环境配置后运行仓库跟踪的 `./update.sh`；脚本只运行 test、lint 和 generate，不上传文件
- 部署至云端：`npx vercel --prod`，具体见[文档](https://surgio.js.org/guide/advance/api-gateway.html#%E9%83%A8%E7%BD%B2-vercel)
- `dist/` 是本地生成物，已在 `.gitignore` 中忽略，不需要提交

## 公共与私人订阅

- 路由器使用 `stardust_5b4d987c-4766-41b5-a87a-a6fbb4ea3e4d.yaml`，其中只包含 Cloudflare 公共节点和第三方 provider。
- Tailscale 桌面端使用 `stardust_private_5b4d987c-4766-41b5-a87a-a6fbb4ea3e4d.yaml`，此外还包含 gpu4 私有节点。
- 包含节点凭据的 artifact 只通过带 `access_token` 的 Surgio Gateway 认证 URL 分发，绝不上传到公共 OSS。
- 仓库跟踪的 `./update.sh` 只运行 test、lint 和 generate，不执行 upload。
- 环境变量名统一列在 `.env.example`；真实值只保存在被 Git 忽略的 `.env` 和托管平台 secrets 中。
- 引用 `hailong2` provider 时必须配置 `HAILONG2_SUBSCRIPTION_URL`。
- 凭据 artifact 不执行上传。现有公共 rule-provider 文件不包含节点凭据，因此可以继续保留在 OSS；后续发布 rule-only 文件属于单独受控操作，需要明确的 allow-list 设计。

## 本地环境配置

1. 运行 `cp .env.example .env`。
2. 在 `.env` 中填写 Gateway、Stardust 节点和当前启用 provider 所需的真实 secrets。
3. 运行 `chmod 600 .env`。
4. 运行 `./update.sh`。

当前 artifact 使用的 provider 环境变量为 `HAILONG_SUBSCRIPTION_URL`、`ECYDY_SUBSCRIPTION_URL`、`IKUUU_SUBSCRIPTION_URL` 和 `HAILONG2_SUBSCRIPTION_URL`，本地、CI 和托管环境都必须配置。`HITUN_SUBSCRIPTION_URL`、`LIANGXIN_SUBSCRIPTION_URL` 和 `NO626_SUBSCRIPTION_URL` 只在重新启用对应 provider 时需要配置，不加入当前 CI artifact 生成环境。

Git 历史中出现过的旧 provider token 必须先在对应 provider 服务侧轮换，轮换完成后才能重新使用。

## Surgio 网络调试变量
> 注意: 以下环境变量仅供调试使用

- SURGIO_NETWORK_TIMEOUT
    - 默认值: 5000 单位: 秒
- SURGIO_NETWORK_RETRY
    - 默认值: 0
    - 举例，当最大重试次数为 2 时，加上原始的请求最多会请求 3 次。
- SURGIO_NETWORK_CONCURRENCY
    - 默认值: 5
- SURGIO_REMOTE_SNIPPET_CACHE_MAXAGE
    - 默认值: 43200000（12 小时）
- SURGIO_PROVIDER_CACHE_MAXAGE
    - 默认值: 600000（10 分钟）

# 其他
如果遇到本地文件缺失，可以使用`npm install surgio`或者`npm update`来更新本地文件
