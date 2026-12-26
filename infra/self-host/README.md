# edoc-3t 自建连接

一台 Linux VPS 运行 **Caddy 和 registry**。每台电脑主动建立一条长连接，无需在家里或办公网络开放端口。电脑和安卓手机各用独立密钥加入同一个设备列表，通过 VPS 访问已授权电脑上的项目、终端和会话。

**信任范围**　HTTPS 在 VPS 的 Caddy 终止。具备 VPS 管理权限的人能接触转发内容。本方案没有端到端加密。请使用自己控制的主机，并只邀请你信任的设备。每个成员能看到哪些电脑由电脑一侧的可见性和授权决定。手机是控制端，不能对外提供执行环境或管理其他设备。

## 1. 部署 VPS

准备一台已安装 Docker 和 Docker Compose 插件的 Linux 主机。把 `t3.example.com` 和 `*.t3.example.com` 两条 DNS 记录指向它。直接解析至 VPS，确认启用的 A 和 AAAA 记录都可达。开放 TCP 80 和 443，默认配置由 Caddy 独占这两个端口。无需 Clerk、Cloudflare、官方 Relay 或第三方登录。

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

**Android**　在 VPS 上运行 `./t3x invite --kind phone`，也可以用已加入的桌面端邀请手机。使用本分支的移动端扫码或粘贴邀请。手机回到前台时刷新，前台每 30 秒重新同步。手机上的设备列表不会自动授予 Agent 之间的委派权限。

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

撤销电脑后，内置中继在每次新请求时检查成员关系，既有隧道会在维护周期内关闭。手机撤销还依赖各目标电脑同步成员列表。离线电脑需要重新联网同步。不要假定所有既有会话瞬间消失。新邀请不能用于恢复原设备密钥。

**备份**　保留 `.env`、`secrets/`（如有）、自定义 `sites/` 和 Compose 的 registry 与 Caddy 数据卷。备份 SQLite 时停止写入或使用 SQLite 一致性备份。丢失注册数据库会改变服务器身份。升级时在原目录更新文件并重跑相同命令，沿用原数据卷，不要用 `down -v`。若提示 Caddy 容器定义变化，在维护时间加 `--recreate-caddy`。

## 可选配置

- 同机还有其他站点时，先阅读 [sites 配置](sites/README.md)。可用 `T3X_COMPOSE_FILES=docker-compose.yml:docker-compose.host-network.yml ./setup.sh --domain t3.example.com`。此时 Caddy 使用宿主网络，注册 API、证书检查和主机入口分别绑定到回环 17080、17082 和 17083。已有反向代理占用 80/443 时，请先处理端口冲突。
- `--frps` 把通配域名切到旧 frp 兼容模式。整套部署只能选择一套通配域名后端。兼容主机同时设置 `T3X_TUNNEL_TRANSPORT=frp`。`--no-frps` 切回默认内置隧道。全新部署请保留默认值。
- `--ntfy` 仅启动可选 ntfy 服务。当前手机应用没有接入这套推送链路。`--no-ntfy` 停用该服务。
- 新配置默认关闭产品遥测，不内置接收地址。无需为设备连接设置任何遥测变量。见 [诊断配置](../../docs/user/telemetry.md)。

## 检查连接

1. `docker compose ps` 应显示 registry 健康、Caddy 运行。`curl -fsS https://t3.example.com/v1/info` 应返回注册信息。
2. 设备已经登记但显示离线时，检查 `t3 devices tunnel status --json`、电脑时间和 VPS 的 `docker compose logs --tail 80 registry caddy`。连接使用 `GET /v1/tunnel` 的 HTTP/1.1 Upgrade，前置代理需要原样转发该升级。
3. 根域名可访问但电脑地址无法打开时，检查通配 DNS、HTTPS 证书和电脑是否在线。503 可能表示设备尚无有效隧道。新部署没有 frps 容器是正常情况。
4. 独立部署包只含服务端，客户端需要使用同一 fork 的版本。上游商店应用不能识别本方案的注册邀请。

## 本机验证

在完整仓库的 `infra/self-host` 目录执行。部署组件测试需要 Node 24、Bash 和 Docker Compose。隧道测试还需要仓库依赖和 OpenSSL。可提供本机 Caddy 二进制，使用临时证书、临时数据库和回环端口验证，不需要修改 DNS 或系统信任库。

```bash
node --test registry/setup.test.mjs registry/deploy-config.test.mjs
T3X_CADDY_BIN=/path/to/caddy node --test e2e/builtin-tunnel.test.mjs
```

设备注册、授权、发现及部署工具移植自 [T3 Extend](https://github.com/SimpleEve/t3-extend/tree/9ec1578dc7e304f628637648b664385201c3b80d)，遵循 MIT 许可。默认 HTTP/2 隧道由 edoc-3t 实现。
