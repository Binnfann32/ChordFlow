#!/bin/bash
# ChordFlow · macOS 运行环境检测（双击本文件用「终端」打开）
# 用法：Finder 双击，或终端执行 ./check-env.command / bash check-env.command

GREEN='\033[0;32m'; RED='\033[0;31m'; YELLOW='\033[0;33m'; NC='\033[0m'
ok()   { echo -e "${GREEN}[OK]${NC}   $1"; }
fail() { echo -e "${RED}[X]${NC}    $1"; FAIL_COUNT=$((FAIL_COUNT+1)); }
warn() { echo -e "${YELLOW}[!]${NC}    $1"; }
FAIL_COUNT=0

cd "$(dirname "$0")" || exit 1

HOST_ARCH="$(uname -m)"
if [ "$HOST_ARCH" = "arm64" ]; then WANT_ARCH="arm64"; else WANT_ARCH="x64"; fi

echo "============================================================"
echo "  ChordFlow · 顺其自然，顺其和弦。  运行环境监测"
echo "============================================================"
echo

echo "系统架构: $(uname -s) ${HOST_ARCH}"
echo

# ---------- 1. Node.js（架构必须匹配 Apple 芯片） ----------
NODE_PLATFORM=""
NODE_ARCH=""
if command -v node >/dev/null 2>&1; then
    NODE_VER=$(node -v)
    NODE_MAJOR=${NODE_VER#v}; NODE_MAJOR=${NODE_MAJOR%%.*}
    NODE_PLATFORM=$(node -p "process.platform")
    NODE_ARCH=$(node -p "process.arch")
    ok "Node.js ${NODE_VER}（${NODE_PLATFORM}-${NODE_ARCH}）"
    [ "$NODE_MAJOR" -lt 18 ] 2>/dev/null && fail "Node.js 需要 18 或更高版本"
    if [ "$NODE_PLATFORM" != "darwin" ]; then
        fail "Node.js 平台是 ${NODE_PLATFORM}，不是 macOS（可能 PATH 里混入了别的系统的 Node）"
    elif [ "$NODE_ARCH" != "$WANT_ARCH" ]; then
        if [ "$WANT_ARCH" = "arm64" ] && [ "$NODE_ARCH" = "x64" ]; then
            fail "装了 Intel（x64）版 Node.js，Apple 芯片请改装 arm64（Apple Silicon）版：https://nodejs.org/"
        else
            fail "Node.js 架构（${NODE_ARCH}）与本机（${WANT_ARCH}）不一致"
        fi
    else
        ok "Node.js 架构与本机匹配（${NODE_ARCH}）"
    fi
else
    fail "Node.js 未安装 —— Apple 芯片 Mac 请安装 macOS (Apple Silicon) arm64 版 18+ LTS: https://nodejs.org/"
fi

# ---------- 2. npm ----------
if command -v npm >/dev/null 2>&1; then
    ok "npm $(npm -v)"
else
    fail "npm 未安装 —— 随 Node.js 一起安装"
fi

# ---------- 3. 依赖安装状态（检查 macOS 原生二进制包） ----------
if [ ! -d "node_modules" ]; then
    warn "node_modules 不存在 —— 双击 start.command 会自动安装依赖"
else
    DEP_OK=1
    for p in vite typescript tone; do
        if [ ! -d "node_modules/$p" ]; then
            fail "依赖缺失: $p —— 双击 start.command 会自动清理并重装"
            DEP_OK=0
        fi
    done
    if [ -n "$NODE_PLATFORM" ] && [ -n "$NODE_ARCH" ]; then
        TAG="${NODE_PLATFORM}-${NODE_ARCH}"
        if [ ! -d "node_modules/@esbuild/${TAG}" ] || [ ! -d "node_modules/@rollup/rollup-${TAG}" ]; then
            fail "node_modules 里的原生包不是当前架构（${TAG}）—— 可能是从 Windows/Intel Mac 拷来的；双击 start.command 会自动修复"
            DEP_OK=0
        else
            ok "原生依赖架构匹配（esbuild / rollup ${TAG}）"
        fi
    fi
    [ "$DEP_OK" -eq 1 ] && ok "项目依赖完整（vite / typescript / tone）"
fi

# ---------- 4. 端口占用 ----------
if lsof -nP -iTCP:5191 -sTCP:LISTEN >/dev/null 2>&1; then
    warn "端口 5191 已被占用 —— 可能是已在运行的本应用；如需重启请先关闭旧进程"
else
    ok "端口 5191 可用"
fi

# ---------- 5. 琴键采样 ----------
SAMPLE_COUNT=$(find public/samples/rhodes -name '*.ogg' 2>/dev/null | wc -l | tr -d ' ')
if [ "$SAMPLE_COUNT" -ge 13 ] 2>/dev/null; then
    ok "电钢采样就绪（${SAMPLE_COUNT} 个采样点，覆盖 C2–C7）"
elif [ "$SAMPLE_COUNT" -gt 0 ] 2>/dev/null; then
    warn "电钢采样不完整（${SAMPLE_COUNT}/13 个）—— 音色回退质量下降，请重新拉取采样"
else
    fail "找不到 public/samples/rhodes 采样目录 —— 电钢音色将无法加载"
fi

# ---------- 6. 浏览器 MIDI 支持 ----------
if [ -d "/Applications/Google Chrome.app" ] || [ -d "/Applications/Microsoft Edge.app" ] \
   || command -v google-chrome >/dev/null 2>&1 || command -v chromium >/dev/null 2>&1; then
    ok "检测到 Chrome / Edge —— 支持 Web MIDI（MIDI 键盘输入需 HTTPS 或 localhost）"
else
    warn "未检测到 Chrome / Edge —— Web MIDI 需要这两款浏览器，Safari 不支持"
fi

echo
echo "============================================================"
if [ "$FAIL_COUNT" -eq 0 ]; then
    echo "  环境监测完成：未发现阻断性问题，可双击 start.command 启动"
else
    echo "  环境监测完成：发现 ${FAIL_COUNT} 个阻断性问题，请先修复上方 [X] 项"
fi
echo "============================================================"

if [ -t 0 ] && [ "$FAIL_COUNT" -ne 0 ]; then
    echo
    read -r -p "按回车键关闭窗口..." _
fi