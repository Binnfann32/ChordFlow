#!/bin/bash
# ChordFlow 本地服务入口：
#   bash server/run-server.sh              前台运行服务（launchd 托管时用这个；exec 成 node 本身，信号直达）
#   bash server/run-server.sh --supervise  守护模式：拉起服务并在其异常退出后约 2 秒自动重启
#                                          （没装 launchd / launchd 被系统禁用时的兜底保活，由 launch.sh 启动）
#
# 选路规则：
#   1) 默认跑静态服务 server/serve.mjs（只发构建产物，不会留下半截缓存条目）；
#   2) dist 没构建、源码比 dist 新、或 CHORDFLOW_DEV=1 → 回退 vite dev server。
set -u

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${CHORDFLOW_PORT:-5191}"
SELF="$APP_DIR/server/run-server.sh"
export PATH="/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"

log() { echo "[$(date '+%F %T')] $*"; }

cd "$APP_DIR" || exit 1

if ! command -v node >/dev/null 2>&1; then
  log "未检测到 Node.js（需要 18 或更高版本）"
  exit 1
fi

use_dev() {
  if [ "${CHORDFLOW_DEV:-0}" = "1" ]; then
    log "CHORDFLOW_DEV=1，回退 vite dev server"
    return 0
  fi
  if [ ! -f "$APP_DIR/dist/index.html" ] || [ ! -f "$APP_DIR/server/serve.mjs" ]; then
    log "dist 尚未构建，回退 vite dev server"
    return 0
  fi
  # 不把 public/ 纳入判断：Finder 写入的 .DS_Store、新截的 README 图、pack:samples 都不代表代码变了，
  # 不该因此退回 vite dev server（dev server 的缓存语义会制造采样半截缓存）。
  if [ -n "$(find "$APP_DIR/src" "$APP_DIR/index.html" "$APP_DIR/vite.config.ts" -type f -newer "$APP_DIR/dist/index.html" 2>/dev/null | head -1)" ]; then
    log "源码比 dist 新，回退 vite dev server"
    return 0
  fi
  return 1
}

# ---------- 守护模式：异常退出（非 0）就重启；退出码 0 视为「不该再起」（如端口已被别的实例占用） ----------
if [ "${1:-}" = "--supervise" ]; then
  stopping=0
  child=""
  on_stop() {
    stopping=1
    if [ -n "$child" ]; then kill -TERM "$child" 2>/dev/null || true; fi
  }
  trap on_stop TERM INT HUP
  while [ "$stopping" = "0" ]; do
    log "supervisor: starting server (pid of supervisor $$)"
    /bin/bash "$SELF" &
    child=$!
    wait "$child"
    code=$?
    child=""
    [ "$stopping" = "1" ] && break
    if [ "$code" = "0" ]; then
      log "supervisor: server exited 0（端口已被占用或正常停止），不再重启"
      break
    fi
    log "supervisor: server exited with code ${code}，2 秒后自动重启"
    sleep 2
  done
  exit 0
fi

if use_dev; then
  exec node "$APP_DIR/node_modules/vite/bin/vite.js" --port "$PORT" --strictPort
fi
exec node "$APP_DIR/server/serve.mjs" --port "$PORT" --root "$APP_DIR/dist"
