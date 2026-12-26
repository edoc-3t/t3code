# edoc-3t 自建连接

一台 Linux VPS 运行 **Caddy、registry 和 iroh-relay**。每台电脑主动建立一条长连接，无需在家里或办公网络开放端口。电脑和安卓手机各用独立密钥加入同一个设备列表，访问已授权电脑上的项目、终端和会话。支持 iroh 的原生客户端可以尝试直连，直连不可用时可以经自建中继通信。普通浏览器和旧客户端仍使用电脑子域名和内置隧道。

**信任范围**　浏览器和内置隧道的 HTTPS 在 VPS 的 Caddy 终止，具备 VPS 管理权限的人能接触这条路径上的转发内容。iroh 在端点间加密传输，但设备与端点的对应关系仍由自建注册服务发布。请使用自己控制的主机，并只邀请你信任的设备。每个成员能看到哪些电脑由电脑一侧的可见性和授权决定。手机是控制端，不能对外提供执行环境或管理其他设备。

## 1. 部署 VPS

准备一台已安装 Docker 和 Docker Compose 插件（[2.23.1 或更高版本](https://docs.docker.com/reference/compose-file/configs/)，以支持内联配置）的 Linux 主机。把 `t3.example.com` 和 `*.t3.example.com` 两条 DNS 记录指向它。直接解析至 VPS，确认启用的 A 和 AAAA 记录都可达。开放 TCP 80 和 443，默认配置由 Caddy 独占这两个端口。无需 Clerk、Cloudflare、官方 Relay 或第三方登录。

解压发布的独立部署包后，进入含有 `setup.sh` 的目录。使用完整源码时，进入 `infra/self-host`。把下面的示例域名替换为你的域名。

```bash
./setup.sh --domain t3.example.com
```

脚本生成本地配置，构建 registry，启动服务，打印首台电脑的邀请。邀请以 `t3x1.` 开头，单次使用，有效期 15 分钟。不要把它发到群聊、工单或公开日志。过期后运行 `./t3x invite --kind computer` 重新生成即可。

可先加 `--dry-run` 查看计划。`--email you@example.com` 指定证书账户邮箱。脚本不会安装系统软件或修改防火墙。Caddy 按已登记的设备名申请证书，首次访问机器子域名可能需要等待。

## 2. 让电脑上线

**桌面端**　运行 edoc-3t 版本，打开设置，搜索 `Your server`，选择 `Join my server`。确认邀请显示的服务器域名，填写电脑名并加入。第二台电脑使用一份新邀请。桌面端也可以从设备列表创建邀请。保持应用或服务在运行，电脑休眠或关机后不能执行任务。

**无桌面的主机**　使用本分支的 `t3`。在该电脑运行下面的命令。用源码启动时，在仓库根目录将 `t3` 换成 `node apps/server/src/bin.ts`。所有命令使用相同的用户和数据目录。

```bash
t3 devices join '<一次性邀请>' --name build-linux
t3 up --yes --no-lan
t3 devices tunnel status --json
t3 devices list --json
```

`up` 适用于已安装的 CLI 和支持后台服务的平台。源码试运行可换成 `t3 serve --no-lan`，保持前台运行，另开终端查看状态。内置隧道无需下载安装程序或填写命令。`devices list` 读取本机上次同步的列表。`t3 devices --help` 列出设备管理命令。

如需在无桌面的主机上启用 iroh，在本分支仓库根目录运行 `cargo build --locked --release --manifest-path native/iroh/Cargo.toml --bin edoc-iroh`。把服务进程环境变量 `EDOC3T_IROH_PATH` 设为 `native/iroh/target/release/edoc-iroh` 的绝对路径，Windows 文件名末尾加 `.exe`。新版桌面安装包内置该程序，无需手动构建。

**Android 和 iOS**　在 VPS 上运行 `./t3x invite --kind phone`，也可以用已加入的桌面端邀请手机。使用本分支的移动端扫码或粘贴邀请。手机回到前台时刷新，前台每 30 秒重新同步。手机上的设备列表不会自动授予 Agent 之间的委派权限。

**派工**　从环境列表切换到目标电脑，在目标电脑的目录中打开或新建项目，选用该机已安装并登录的 Agent。用第二台电脑反向选择第一台，确认两边都能连接。切换环境不会搬运代码、本机凭据或模型配置。

## 3. 管理、撤销和升级

VPS 上使用 `./t3x`，执行任务的电脑使用 `t3 devices`。二者职责不同。

| VPS 命令                       | 作用                           |
| ------------------------------ | ------------------------------ |
| `./t3x info`                   | 查看注册中心标识及设备总数     |
| `./t3x devices`                | 查看成员和最近同步情况         |
| `./t3x invites`                | 查看尚未兑换的邀请             |
| `./t3x invite --kind computer` | 给另一台电脑签发一次性邀请     |
| `./t3x invite --kind phone`    | 给手机签发一次性邀请           |
| `./t3x rename OLD NEW`         | 修改设备显示名                 |
| `./t3x revoke NAME`            | 按名称或 ID 移除设备           |
| `./t3x release LABEL`          | 手动释放被移除电脑保留的子域名 |

撤销电脑后，内置中继在每次新请求时检查成员关系，既有隧道会在维护周期内关闭。删除设备同时删除它的 iroh 端点绑定，中继会拒绝该端点的新连接。现有直连和会话还依赖目标电脑同步成员列表并撤销授权。离线电脑需要重新联网同步。不要假定所有既有会话瞬间消失。新邀请不能用于恢复原设备密钥。

**备份**　保留 `.env`、`secrets/`（如有）、自定义 `sites/` 和 Compose 的 registry 与 Caddy 数据卷。备份 SQLite 时停止写入或使用 SQLite 一致性备份。丢失注册数据库会改变服务器身份。升级时在原目录更新文件并重跑相同命令，沿用原数据卷，不要用 `down -v`。若提示 Caddy 容器定义变化，在维护时间加 `--recreate-caddy`。

## 可选配置

### 原生设备中继

新装默认启用 iroh，旧部署升级时保留原设置。下列命令任选一条，后续升级时不带开关即可沿用。普通模式复用 Caddy 的 HTTPS 证书，无需额外域名、证书或入站端口。

```bash
./setup.sh --domain t3.example.com --iroh
./setup.sh --domain t3.example.com --no-iroh
```

在目标电脑上打开一个会话，等设备列表刷新。看到 `P2P` 表示当前走直连，`Relay` 表示经过自建 iroh 中继，旁边显示往返延迟。仅显示在线状态时，尚未观测到活跃的 iroh 路径。直连与中继可在同一条连接内切换。已走内置隧道的健康会话会继续使用该隧道，下次连接时再尝试 iroh。

中继与注册服务共用域名。若前面另有反代，请转发 `/relay`（支持 WebSocket Upgrade）、`/ping` 和原有的 `/v1/*`。已入组设备通过带签名的 `POST /v1/iroh` 绑定自己的端点。只有可见的成员条目会带端点地址。中继通过 Docker 内网的 `registry:8084/iroh-access` 核对成员资格，不要把这个端口转发到公网。关闭中继会停止发布端点并禁止新绑定，保留既有绑定和 Web 隧道。

**可选 QUIC 地址发现（QAD）**　用于探测公网 UDP 地址，可帮助部分 NAT 网络建立直连，不能保证穿透成功。先准备受信任且覆盖注册域名的 PEM 完整证书链和匹配私钥，分别放入 `$T3X_DATA_DIR/iroh-tls/default.crt` 和 `default.key`（默认在本目录的 `iroh-tls/`）。仅将这两个文件放进该目录，限制私钥读取权限。不要使用指向目录外的软链接。放行 `7842/udp` 后执行以下命令。

```bash
./setup.sh --domain t3.example.com --iroh-qad
```

这会加载 `docker-compose.iroh-qad.yml`，让中继使用所提供的证书，Caddy 仍负责公网 HTTPS。自行续期并替换这两个文件，中继会重新读取证书。用 `--iroh` 切回普通模式并关闭 UDP 监听。本地试用模式不支持 QAD。

### 其他服务

- 同机还有其他站点时，先阅读 [sites 配置](sites/README.md)。可用 `T3X_COMPOSE_FILES=docker-compose.yml:docker-compose.host-network.yml ./setup.sh --domain t3.example.com`。此时 Caddy 使用宿主网络，注册 API、证书检查、主机入口和 iroh 分别绑定到回环 17080、17082、17083 和 17084。已有反向代理占用 80/443 时，请先处理端口冲突。
- `--frps` 把通配域名切到旧 frp 兼容模式。整套部署只能选择一套通配域名后端。兼容主机同时设置 `T3X_TUNNEL_TRANSPORT=frp`。`--no-frps` 切回默认内置隧道。全新部署请保留默认值。
- 新配置默认关闭产品遥测，不内置接收地址。无需为设备连接设置任何遥测变量。见 [诊断配置](../../docs/user/telemetry.md)。

## 安卓常驻提醒

手机加入服务器后，在自建服务器页面打开“自建服务通知”并允许系统通知。首次开启后，需等电脑同步设备列表，通常在一分钟内生效。同步后，主会话需要审批、等待输入、完成或失败时，手机会收到提醒。点击提醒可打开对应会话。无需另外部署推送服务或安装其他应用。

电脑通过签名的 `POST /v1/notifications` 上报事件。请求体只有去重标识 `id`、类型 `kind` 和会话标识 `threadId`，不上传项目名、会话标题、命令或聊天正文。注册服务能看到这些事件元数据，并按设备权限投递。

手机使用 `POST /v1/notifications/subscribe` 登记订阅，通过 `POST /v1/notifications/poll` 在 HTTPS 上长轮询。前置反代需允许长轮询。每台手机最多保留最近 1 小时的 128 条提醒，重连后补发。连续 24 小时没有连接的订阅失效。系统深度休眠可能延迟通知，强制停止应用后需要重新打开。

旧部署如曾启用 ntfy，可在替换文件前用旧配置执行 `docker compose --profile ntfy stop ntfy`。升级脚本不会清除原有账号文件和数据卷。

## 检查连接

1. `docker compose ps` 应显示 registry 健康、Caddy 运行。`curl -fsS https://t3.example.com/v1/info` 应返回注册信息。
2. 设备已经登记但显示离线时，检查 `t3 devices tunnel status --json`、电脑时间和 VPS 的 `docker compose logs --tail 80 registry caddy`。连接使用 `GET /v1/tunnel` 的 HTTP/1.1 Upgrade，前置代理需要原样转发该升级。
3. 根域名可访问但电脑地址无法打开时，检查通配 DNS、HTTPS 证书和电脑是否在线。503 可能表示设备尚无有效隧道。新部署没有 frps 容器是正常情况。
4. 独立部署包只含服务端，客户端需要使用同一 fork 的版本。上游商店应用不能识别本方案的注册邀请。
5. 开启 iroh 后，`docker compose ps iroh` 应显示健康，`curl -fsS -o /dev/null https://t3.example.com/ping` 应成功。此检查只确认中继入口可达，不能证明设备已直连。QAD 模式还需检查 UDP 7842 和证书链。

## 本机验证

在完整仓库的 `infra/self-host` 目录执行。部署组件测试需要 Node 24、Bash 和 Docker Compose。隧道测试还需要仓库依赖和 OpenSSL。可提供本机 Caddy 二进制，使用临时证书、临时数据库和回环端口验证，不需要修改 DNS 或系统信任库。

```bash
node --test registry/iroh.test.mjs registry/setup.test.mjs registry/deploy-config.test.mjs
T3X_CADDY_BIN=/path/to/caddy node --test e2e/builtin-tunnel.test.mjs
```

设备注册、授权、发现及部署工具移植自 [T3 Extend](https://github.com/SimpleEve/t3-extend/tree/9ec1578dc7e304f628637648b664385201c3b80d)，遵循 MIT 许可。默认 HTTP/2 隧道由 edoc-3t 实现。
