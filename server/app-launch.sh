#!/bin/bash
# ChordFlow 程序坞快捷方式启动器（/Applications/ChordFlow.app 调用；仓库内副本：server/app-launch.sh）：
# 1) 本地服务已在本机 5191 端口运行 → 直接用 Chrome / Edge（没有则默认浏览器）打开；
# 2) 否则先把本地服务拉起来，就绪后再打开：
#    - 装了 launchd 托管（bash server/install-launchd.sh）→ 用 launchctl 触发，服务由 launchd 保活；
#    - 没装 → 退回后台 nohup，并带一把并发锁：连点两次 Dock 图标时只有一个启动器真正起服务，
#      另一个只等结果，不会再各起一个、后到的因端口被占（EADDRINUSE）直接退出。
PORT=5191
URL="http://localhost:${PORT}/"
APP_DIR="/Applications/ChordFlow-mac"
LOG_DIR="${HOME}/Library/Logs"
LOG="${LOG_DIR}/ChordFlow-server.log"
LABEL="local.chordflow.server"
PLIST="${HOME}/Library/LaunchAgents/${LABEL}.plist"
DOMAIN="gui/$(id -u)"
RUNNER="${APP_DIR}/server/run-server.sh"
LOCK_DIR="${TMPDIR:-/tmp}/chordflow-launch.lock"
export PATH="/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"

open_browser() {
  # 测试 / 脚本调用时可关掉自动开浏览器
  [ "${CHORDFLOW_NO_OPEN:-0}" = "1" ] && return 0
  if [ -d "/Applications/Google Chrome.app" ]; then
    open -a "Google Chrome" "$URL"
  elif [ -d "/Applications/Microsoft Edge.app" ]; then
    open -a "Microsoft Edge" "$URL"
  else
    open "$URL"
  fi
}

is_up() {
  curl -s -o /dev/null --max-time 1 "$URL"
}

# 等本地服务就绪：最多 16 秒；就绪即打开浏览器并退出
wait_and_open() {
  for _ in $(seq 1 40); do
    sleep 0.4
    if is_up; then
      open_browser
      exit 0
    fi
  done
}

if is_up; then
  open_browser
  exit 0
fi

# ---------- 路径 A：launchd 托管（RunAtLoad + KeepAlive，服务被带走会自动拉起） ----------
if [ -f "$PLIST" ] && [ -x /bin/launchctl ]; then
  launched=0
  if /bin/launchctl print "${DOMAIN}/${LABEL}" >/dev/null 2>&1; then
    # 已在托管中但没在监听（刚被杀、被 throttled 等）：让 launchd 立刻再起一次
    if /bin/launchctl kickstart "${DOMAIN}/${LABEL}" >/dev/null 2>&1; then launched=1; fi
  elif /bin/launchctl bootstrap "$DOMAIN" "$PLIST" >/dev/null 2>&1; then
    launched=1
  fi
  if [ "$launched" = "1" ]; then
    wait_and_open
    echo "本地服务 16 秒内未就绪（launchd 托管），详见 ${LOG}"
    exit 1
  fi
  # launchd 拒绝加载（受限环境 / 被系统禁用）：落到下面的后台守护兜底，不把用户挡在门外
fi

# ---------- 路径 B：未装托管，后台 nohup 兜底 ----------
if [ ! -d "$APP_DIR" ]; then
  echo "找不到项目目录 ${APP_DIR}"
  exit 1
fi
if ! command -v node >/dev/null 2>&1; then
  echo "未检测到 Node.js（需要 18 或更高版本）"
  exit 1
fi
if [ ! -f "$RUNNER" ]; then
  echo "缺少 ${RUNNER}，请更新 ${APP_DIR} 后重试"
  exit 1
fi

mkdir -p "$LOG_DIR"
started=0
for _ in $(seq 1 40); do
  if is_up; then
    open_browser
    exit 0
  fi
  if [ "$started" = "0" ]; then
    # 陈旧锁清理：持锁超过 20 秒说明上一次启动器异常退出过，不能让锁永久挡住启动
    if [ -d "$LOCK_DIR" ]; then
      lock_mtime="$(stat -f %m "$LOCK_DIR" 2>/dev/null || echo 0)"
      lock_age=$(( $(date +%s) - lock_mtime ))
      if [ "$lock_age" -gt 20 ]; then
        rmdir "$LOCK_DIR" 2>/dev/null || true
      fi
    fi
    if mkdir "$LOCK_DIR" 2>/dev/null; then
      trap 'rmdir "$LOCK_DIR" 2>/dev/null || true' EXIT
      # 已有守护进程在跑（服务刚崩、正等 2 秒重启的窗口）就别再起第二个，等它自己回来即可
      if ! pgrep -f "$RUNNER --supervise" >/dev/null 2>&1; then
        (cd "$APP_DIR" && nohup /bin/bash "$RUNNER" --supervise >>"$LOG" 2>&1 &)
      fi
      started=1
    fi
  fi
  sleep 0.4
done
rmdir "$LOCK_DIR" 2>/dev/null || true
echo "本地服务 16 秒内未就绪，详见 ${LOG}"
exit 1
