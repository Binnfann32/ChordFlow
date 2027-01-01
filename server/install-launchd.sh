#!/bin/bash
# 安装 / 卸载 ChordFlow 本地服务的 launchd 托管。
#
# 为什么要有它：这个服务以前是 launch.sh 用 nohup 随手拉起来的，没有任何保活，
# 被谁带走、什么时候没的都查不到；进程一没，页面里所有 /samples/*、/api/practice
# 立刻 ERR_CONNECTION_REFUSED，而页面自己又不会把服务拉回来（浏览器做不到）。
# 交给 launchd 之后：
#   - 开机 / 登录自动起（RunAtLoad）；
#   - 进程异常退出、被 kill -9 或外部信号带走 → 自动拉起（KeepAlive + SuccessfulExit=false，
#     正常退出码 0 才不再重启：比如端口已被别的实例占用时的退出）；
#   - 日志统一写到 ~/Library/Logs/ChordFlow-server.log（含 [lifecycle] 启停/信号/心跳）。
#
# 用法：
#   bash server/install-launchd.sh              安装或更新并立即加载
#   bash server/install-launchd.sh --uninstall  卸载（停服务并删除 plist）
#   bash server/install-launchd.sh --status     查看托管状态
set -u

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
LABEL="local.chordflow.server"
PLIST="${HOME}/Library/LaunchAgents/${LABEL}.plist"
LOG="${HOME}/Library/Logs/ChordFlow-server.log"
DOMAIN="gui/$(id -u)"
PORT=5191
URL="http://localhost:${PORT}/"

case "${1:-install}" in
  --status)
    launchctl print "${DOMAIN}/${LABEL}" 2>&1 | grep -E "^\s*(state|pid|last exit code|runs|path) =" | head -8
    echo "--- health ---"
    curl -s -o /dev/null -w "http://localhost:${PORT}/ -> %{http_code}\n" --max-time 2 "$URL" || echo "服务未响应"
    exit 0
    ;;
  --uninstall)
    launchctl bootout "${DOMAIN}/${LABEL}" 2>/dev/null || true
    rm -f "$PLIST"
    echo "已卸载 ${LABEL}（plist 已删除，5191 上的服务已停止）"
    exit 0
    ;;
esac

mkdir -p "$(dirname "$PLIST")" "$(dirname "$LOG")"
chmod +x "$APP_DIR/server/run-server.sh" 2>/dev/null || true

# 端口如果被一个不是 launchd 管的旧进程占着，先提示用户处理，避免新服务 EADDRINUSE 退出
if ! launchctl print "${DOMAIN}/${LABEL}" >/dev/null 2>&1; then
  if curl -s -o /dev/null --max-time 1 "$URL"; then
    OLD_PID="$(lsof -nP -iTCP:${PORT} -sTCP:LISTEN -t 2>/dev/null | head -1)"
    echo "端口 ${PORT} 已被手动启动的进程占用（pid ${OLD_PID:-未知}）。"
    echo "先停掉它（kill ${OLD_PID:-<pid>}），再重新执行本脚本。"
    exit 1
  fi
fi

cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>${APP_DIR}/server/run-server.sh</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${APP_DIR}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>HOME</key>
    <string>${HOME}</string>
    <key>CHORDFLOW_PORT</key>
    <string>${PORT}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>2</integer>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  <string>${LOG}</string>
  <key>StandardErrorPath</key>
  <string>${LOG}</string>
</dict>
</plist>
EOF

plutil -lint "$PLIST" >/dev/null || { echo "plist 校验失败：${PLIST}"; exit 1; }

# 已加载就先卸载再装，保证换成新 plist（bootout 会顺带停掉旧进程）
if launchctl print "${DOMAIN}/${LABEL}" >/dev/null 2>&1; then
  launchctl bootout "${DOMAIN}/${LABEL}" 2>/dev/null || true
  for _ in $(seq 1 20); do
    launchctl print "${DOMAIN}/${LABEL}" >/dev/null 2>&1 || break
    sleep 0.2
  done
fi

if ! launchctl bootstrap "${DOMAIN}" "$PLIST"; then
  echo "launchctl bootstrap 失败：当前环境的 launchd 拒绝加载用户代理（常见于受限环境或被系统策略禁用）。"
  echo "plist 已写入 ${PLIST}，但本次没有生效；程序坞启动器会自动改用后台守护模式保活。"
  exit 1
fi
launchctl enable "${DOMAIN}/${LABEL}" 2>/dev/null || true

for _ in $(seq 1 40); do
  sleep 0.3
  if curl -s -o /dev/null --max-time 1 "$URL"; then
    echo "已安装并启动：${LABEL}"
    echo "  plist : ${PLIST}"
    echo "  日志  : ${LOG}"
    echo "  状态  : bash '${APP_DIR}/server/install-launchd.sh' --status"
    echo "  停用  : bash '${APP_DIR}/server/install-launchd.sh' --uninstall"
    exit 0
  fi
done
echo "plist 已安装，但服务 12 秒内未就绪，请查看 ${LOG}"
exit 1
