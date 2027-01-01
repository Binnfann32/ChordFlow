#!/bin/bash
# ChordFlow · macOS 双击启动脚本
# 在 Finder 中双击本文件会用「终端」打开并运行（.sh 默认会被文本编辑器打开）。
# 如提示没有权限：在终端执行 chmod +x start.command，或直接 bash start.command

set -u
cd "$(dirname "$0")" || exit 1

# 出错时保留终端窗口，避免双击启动后窗口一闪而过看不到原因
die() {
    echo ""
    echo "[错误] $1"
    shift
    for line in "$@"; do
        echo "        $line"
    done
    if [ -t 0 ]; then
        echo ""
        read -r -p "按回车键关闭窗口..." _
    fi
    exit 1
}

echo "============================================================"
echo "  ChordFlow · 顺其自然，顺其和弦。  启动中..."
echo "============================================================"
echo ""

HOST_ARCH="$(uname -m)"
if [ "$HOST_ARCH" = "arm64" ]; then
    WANT_ARCH="arm64"
else
    WANT_ARCH="x64"
fi

# ---------- 1. Node.js 检查（含 Apple 芯片架构检查） ----------
if ! command -v node >/dev/null 2>&1; then
    die "未检测到 Node.js。" \
        "Apple 芯片（M1–M5）Mac 请安装 macOS (Apple Silicon) arm64 版 Node.js 18+ LTS：" \
        "https://nodejs.org/"
fi
if ! command -v npm >/dev/null 2>&1; then
    die "未检测到 npm，请重新安装完整版 Node.js：https://nodejs.org/"
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 18 ]; then
    die "当前 Node.js 版本过低（$(node --version)），需要 18 或更高版本"
fi

NODE_PLATFORM="$(node -p "process.platform")"
NODE_ARCH="$(node -p "process.arch")"
if [ "$NODE_PLATFORM" != "darwin" ]; then
    die "当前 Node.js 平台是 ${NODE_PLATFORM}，不是 macOS（darwin）。" \
        "请确认 PATH 中不是从 Windows/Linux 拷贝来的 Node.js。"
fi
if [ "$NODE_PLATFORM-$NODE_ARCH" != "darwin-${WANT_ARCH}" ]; then
    if [ "$WANT_ARCH" = "arm64" ] && [ "$NODE_ARCH" = "x64" ]; then
        die "Node.js 架构不匹配：本机是 ${HOST_ARCH}，当前 Node 是 ${NODE_ARCH}。" \
            "这通常是装了 Intel（x64）版 Node.js，在 M 系列芯片上会走 Rosetta 并导致原生依赖报错。" \
            "请到 https://nodejs.org/ 下载 macOS (Apple Silicon) arm64 安装包重装后，再双击 start.command。"
    fi
    die "Node.js 架构不匹配：本机是 ${HOST_ARCH}，当前 Node 是 ${NODE_ARCH}。"
fi

PLATFORM_TAG="darwin-${NODE_ARCH}"
echo "[OK] Node.js $(node --version)（${PLATFORM_TAG}）"

# ---------- 2. 依赖检查：处理从 Windows / Intel Mac 拷来的 node_modules ----------
ESBUILD_PKG="node_modules/@esbuild/${PLATFORM_TAG}"
ROLLUP_PKG="node_modules/@rollup/rollup-${PLATFORM_TAG}"
NEED_INSTALL=0
NEED_CLEAN=0

if [ ! -d node_modules ] || [ ! -x node_modules/.bin/vite ]; then
    NEED_INSTALL=1
elif [ ! -d "$ESBUILD_PKG" ] || [ ! -d "$ROLLUP_PKG" ]; then
    NEED_CLEAN=1
    NEED_INSTALL=1
elif [ -f node_modules/.chordflow-platform ] && [ "$(cat node_modules/.chordflow-platform)" != "$PLATFORM_TAG" ]; then
    NEED_CLEAN=1
    NEED_INSTALL=1
fi

if [ "$NEED_CLEAN" -eq 1 ]; then
    echo "[修复] 现有 node_modules 与当前 Mac（${PLATFORM_TAG}）不匹配，"
    echo "       可能来自 Windows 或另一架构的电脑；正在清理后重新安装..."
    rm -rf node_modules
fi

if [ "$NEED_INSTALL" -eq 1 ]; then
    echo "[安装] 正在安装适配 ${PLATFORM_TAG} 的项目依赖（约 10–60 秒）..."
    if ! npm install --include=optional --no-audit --no-fund; then
        die "依赖安装失败，请检查网络后重试。" \
            "仍失败可尝试：rm -rf node_modules && npm cache clean --force && npm install --include=optional"
    fi
    if [ ! -d "$ESBUILD_PKG" ] || [ ! -d "$ROLLUP_PKG" ] || [ ! -x node_modules/.bin/vite ]; then
        die "依赖安装完成后仍缺少 ${PLATFORM_TAG} 原生包（esbuild / rollup）。" \
            "请确认 Node.js 是 ${PLATFORM_TAG} 架构，再执行：" \
            "rm -rf node_modules && npm cache clean --force && npm install --include=optional"
    fi
    printf '%s' "$PLATFORM_TAG" > node_modules/.chordflow-platform
    echo "[完成] 依赖安装完成（${PLATFORM_TAG}）"
    echo ""
fi

# ---------- 3. 启动本地服务（默认静态服务；CHORDFLOW_DEV=1 才走 vite dev） ----------
PORT=5191
echo "[启动] 本地服务: http://localhost:${PORT}"
echo "        按 Control+C 停止服务；MIDI 键盘输入请用 Chrome / Edge 打开"
echo ""

open_page() {
    sleep 2
    if [ -d "/Applications/Google Chrome.app" ]; then
        open -a "Google Chrome" "http://localhost:${PORT}" >/dev/null 2>&1
    elif [ -d "/Applications/Microsoft Edge.app" ]; then
        open -a "Microsoft Edge" "http://localhost:${PORT}" >/dev/null 2>&1
    else
        open "http://localhost:${PORT}" >/dev/null 2>&1
        echo "[提示] 未找到 Chrome / Edge，已用默认浏览器打开；Web MIDI 需要 Chrome 或 Edge。"
    fi
}
open_page &
opener_pid=$!
cleanup() {
    kill "$opener_pid" 2>/dev/null || true
}
trap cleanup EXIT

CHORDFLOW_PORT="$PORT" /bin/bash "$PWD/server/run-server.sh"