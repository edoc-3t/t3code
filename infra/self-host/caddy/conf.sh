#!/usr/bin/env bash
# 写出 Caddy 容器读的配置目录（compose 把整个目录挂进去，不是单个文件）。setup.sh、端到端测试和静态检查都用它。
#
#   caddy/conf.sh <目录> [--test] [--frps] [--iroh | --iroh-qad] [--iroh-host-port 端口] [--ntfy] [--email 地址]
#
# 目录包括 control.caddy、vhost.caddy（默认使用内置隧道，--frps 启用兼容模式）和
# Caddyfile（--test 用 Caddyfile.test）、ntfy.caddy（--ntfy 才有路由）、acme-email.caddy
# （有 --email 才有 email 一行）。开关在这些文件的内容里，不在 compose 的环境变量里：环境变量变了 Caddy 的定义就变了，
# 就得重建它；文件变了只需要重载。每个文件先写临时文件再 mv，换掉的是文件，不是目录。
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
dest=""
test_mode=0
ntfy=0
frps=0
iroh=0
iroh_upstream=iroh:3340
email=""
email_pattern='^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$'

while [ $# -gt 0 ]; do
  case "$1" in
    --test) test_mode=1; shift ;;
    --frps) frps=1; shift ;;
    --iroh) iroh=1; shift ;;
    --iroh-qad) iroh=qad; shift ;;
    --iroh-host-port)
      [[ ${2:-} =~ ^[0-9]{1,5}$ ]] && [ "$2" -ge 1 ] && [ "$2" -le 65535 ] ||
        { echo "--iroh-host-port 需要一个有效的端口" >&2; exit 1; }
      iroh_upstream="127.0.0.1:$2"
      shift 2 ;;
    --ntfy) ntfy=1; shift ;;
    --email) [ $# -ge 2 ] || { echo "--email 需要一个值" >&2; exit 1; }; email=$2; shift 2 ;;
    -*) echo "未知参数：$1" >&2; exit 1 ;;
    *) [ -z "$dest" ] || { echo "只能给一个目录" >&2; exit 1; }; dest=$1; shift ;;
  esac
done
[ -n "$dest" ] || { echo "用法：caddy/conf.sh <目录> [--test] [--frps] [--iroh | --iroh-qad] [--iroh-host-port 端口] [--ntfy] [--email 地址]" >&2; exit 1; }
if [ -n "$email" ] && [[ ! $email =~ $email_pattern ]]; then
  echo "邮箱必须是一个普通的邮箱地址" >&2
  exit 1
fi

mkdir -p "$dest"
# put <name> < content: the file appears whole under its name, or not at all.
put() {
  local tmp
  tmp=$(mktemp "$dest/.tmp.XXXXXX")
  cat >"$tmp"
  chmod 644 "$tmp"
  mv -f "$tmp" "$dest/$1"
}

if [ "$test_mode" = 1 ]; then put Caddyfile <"$here/Caddyfile.test"; else put Caddyfile <"$here/Caddyfile"; fi
if [ "$iroh" = 0 ]; then
  printf '%s\n' '# Native peer relay disabled.' | put iroh.caddy
else
  tls=""
  if [ "$iroh" = qad ]; then
    tls='tls
      tls_server_name {$T3X_DOMAIN}'
  fi
  put iroh.caddy <<IROH
@iroh path /relay /ping
handle @iroh {
  reverse_proxy $iroh_upstream {
    transport http {
      versions 1.1
      $tls
    }
  }
}
IROH
fi
if [ "$frps" = 1 ]; then
  put control.caddy <<'CONTROL'
handle /~!frp {
  reverse_proxy {$T3X_FRPS_CONTROL:frps:7000}
}
CONTROL
  upstream='{$T3X_FRPS_VHOST:frps:8080}'
else
  printf '%s\n' '# Native control uses /v1/tunnel.' | put control.caddy
  upstream='{$T3X_REGISTRY_VHOST:registry:8083}'
fi
# Plain HTTP upstreams preserve the full Host, including a local trial's public port.
put vhost.caddy <<VHOST
reverse_proxy $upstream {
  flush_interval -1
  header_up X-T3x-Client-IP {remote_host}
}
VHOST
if [ "$ntfy" = 1 ]; then put ntfy.caddy <"$here/caddy/ntfy.caddy"; else put ntfy.caddy <"$here/caddy/ntfy-off.caddy"; fi
if [ -n "$email" ]; then
  printf 'email %s\n' "$email" | put acme-email.caddy
else
  put acme-email.caddy <"$here/caddy/acme-email-off.caddy"
fi
