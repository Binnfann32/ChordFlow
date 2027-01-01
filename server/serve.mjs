/**
 * ChordFlow 本地静态服务（桌面壳与「直接跑成品」用）。
 *
 * 为什么不再用 vite dev server 当运行时：
 *   1. dev server 是给「改代码」用的：每个模块单独一个请求、走 HMR 注入，实测首屏
 *      50 条资源 / 4~8MB，构建产物只有 3 条 / 0.93MB；
 *   2. dev server 每次重启都会让浏览器里留下半截缓存条目，ETag 命中 304 时把坏字节
 *      还回来，采样解码就永远失败（「Edge 里永远音色异常」就是这么来的）。
 *      静态服务只发构建好的文件，且带内容哈希的资源按 immutable 缓存，不会出现这种半截条目。
 *
 * 做的事很窄：发 dist、按 Accept-Encoding 给文本资源发构建期压好的 br / gzip 侧车、
 * 入口页带 ETag 与 103 Early Hints、给 /api/practice 一个 JSON 落盘口。
 * 运行：node server/serve.mjs [--port 5191] [--root dist]
 */
import { createServer } from 'node:http';
import { createReadStream, mkdirSync, readFileSync, renameSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { homedir } from 'node:os';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(
  process.argv.includes('--root') ? process.argv[process.argv.indexOf('--root') + 1] : join(HERE, '..', 'dist')
);
const PORT = (() => {
  const i = process.argv.indexOf('--port');
  const fromArg = i >= 0 ? Number(process.argv[i + 1]) : NaN;
  const fromEnv = Number(process.env.PORT);
  return Number.isFinite(fromArg) ? fromArg : Number.isFinite(fromEnv) ? fromEnv : 5191;
})();
const HOST = '127.0.0.1';

/** 练习数据落盘位置：和系统惯例一致，不放进项目目录，重装/清浏览器数据都不会丢。 */
const DATA_DIR = join(homedir(), 'Library', 'Application Support', 'ChordFlow');
const PRACTICE_FILE = join(DATA_DIR, 'practice.json');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.mid': 'audio/midi',
  '.midi': 'audio/midi',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

/**
 * 入口页引用的同源资源，启动时读一次 index.html 解析出来。
 * HTML 响应先发 103 Early Hints 把它们预加载出去，浏览器不用等 HTML 解析完才发起请求。
 * script / link 标签带 crossorigin，预加载链接也要带同一个模式，否则会二次下载。
 */
const ASSET_HINTS = (() => {
  try {
    const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
    const hints = [];
    const re = /<(?:script|link)\b[^>]*?(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"[^>]*>/g;
    let m;
    while ((m = re.exec(html))) {
      const as = m[1].endsWith('.css') ? 'style' : 'script';
      hints.push(`<${m[1]}>; rel=preload; as=${as}; crossorigin`);
    }
    return hints;
  } catch {
    return [];
  }
})();

/** 压缩缓存：侧车文件缺失时（旧 dist）兜底用；键是绝对路径，值是 { stamp, body } */
const gzCache = new Map();
const TEXT_EXT = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.md']);

function compressible(ext, size) {
  return TEXT_EXT.has(ext) && size > 1024 && size < 8 * 1024 * 1024;
}

function cachedGzip(file, stamp, size) {
  const hit = gzCache.get(file);
  if (hit && hit.stamp === stamp) return hit.body;
  // 压缩比不划算（已压缩过的内容、极小文件）就不留缓存，直接不压
  const body = gzipSync(readFileSync(file), { level: 6 });
  if (body.length >= size * 0.92) return null;
  gzCache.set(file, { stamp, body });
  return body;
}

/** 按 Accept-Encoding 选编码：br > gzip > 原样（认 q=0 拒绝） */
function pickEncoding(header) {
  if (!header) return 'identity';
  let brQ = 0;
  let gzQ = 0;
  for (const part of String(header).split(',')) {
    const [rawName, ...params] = part.trim().toLowerCase().split(';');
    const name = rawName.trim();
    if (name !== 'br' && name !== 'gzip' && name !== 'x-gzip') continue;
    let q = 1;
    for (const p of params) {
      const m = /^\s*q\s*=\s*([0-9.]+)/.exec(p);
      if (m) q = Number(m[1]);
    }
    if (name === 'br') brQ = q;
    else gzQ = Math.max(gzQ, q);
  }
  if (brQ > 0) return 'br';
  if (gzQ > 0) return 'gzip';
  return 'identity';
}

/**
 * 构建期（vite.config.ts 的 precompress-dist 插件）已经在每个文本资源旁写好 .br / .gz 侧车。
 * 这里直接读侧车，不在请求线程里做压缩；≤1MB 的压缩件读一次就驻留内存，之后每个请求零磁盘 IO。
 */
const MEM_LIMIT = 1024 * 1024;
const memCache = new Map(); // `${path}|${stamp}` → Buffer

function readSidecar(file, stamp, enc) {
  const path = `${file}.${enc === 'br' ? 'br' : 'gz'}`;
  let side;
  try {
    side = statSync(path);
  } catch {
    return null;
  }
  // 侧车比源文件旧说明是上一次构建残留的，宁可不走它，也不能把旧入口发出去
  if (side.mtimeMs < stamp) return null;
  const key = `${path}|${side.mtimeMs}|${side.size}`;
  const hit = memCache.get(key);
  if (hit) return hit;
  let body;
  try {
    body = readFileSync(path);
  } catch {
    return null;
  }
  if (body.length <= MEM_LIMIT) {
    if (memCache.size > 64) memCache.clear();
    memCache.set(key, body);
  }
  return body;
}

function send(res, status, headers, body) {
  res.writeHead(status, headers);
  if (body === undefined) res.end();
  else res.end(body);
}

function etagOf(stamp, size) {
  // 内容哈希产物换了名字，这里用「大小 + 修改时刻」做校验足够区分构建
  return `"${size.toString(16)}-${Math.floor(stamp).toString(16)}"`;
}

function earlyHints(res) {
  if (ASSET_HINTS.length === 0) return;
  if (typeof res.writeEarlyHints === 'function') {
    try {
      res.writeEarlyHints({ link: ASSET_HINTS });
    } catch {
      /* 连接已断等情况忽略，正文照发 */
    }
  }
}

/** 文件流错误（构建替换瞬间 / 磁盘错误）不能让进程崩：头已发就断开连接，未发就回 500 */
function pipeFile(stream, res) {
  stream.on('error', (err) => {
    errCount += 1;
    logEvent('STREAM_ERROR', `${res.req?.url ?? ''} ${err && err.code ? err.code : err}`);
    if (!res.headersSent) send(res, 500, { 'Content-Type': 'text/plain; charset=utf-8' }, 'read error');
    else res.destroy();
  });
  stream.pipe(res);
}

function serveFile(req, res, file, ext, size, stamp, extraHeaders = {}) {
  const isText = compressible(ext, size);
  const enc = isText ? pickEncoding(req.headers['accept-encoding']) : 'identity';
  const headers = {
    'Content-Type': MIME[ext] ?? 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    ...extraHeaders,
  };
  if (isText) {
    const etag = etagOf(stamp, size);
    headers['Vary'] = 'Accept-Encoding';
    headers['ETag'] = etag;
    // 入口页永远整页回源：构建期间压缩侧车晚于 index.html 写完，
    // 单看 stat 生成的 ETag 可能把旧入口正文和新 ETag 配成一对，之后 304 一直沿用旧入口。
    const entryHtml = ext === '.html' && file === INDEX_HTML;
    if (!entryHtml && req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
  }
  if (isText && enc !== 'identity') {
    let body = readSidecar(file, stamp, enc);
    let coding = enc;
    if (!body && enc === 'br') {
      // 只有 gzip 侧车时退一档
      body = readSidecar(file, stamp, 'gzip');
      coding = 'gzip';
    }
    if (!body) {
      // 侧车缺失（未重新构建的旧 dist）：退回运行时压缩
      body = cachedGzip(file, stamp, size);
      coding = 'gzip';
    }
    if (body) {
      headers['Content-Encoding'] = coding;
      headers['Content-Length'] = body.length;
      if (ext === '.html' && file === INDEX_HTML) earlyHints(res);
      send(res, 200, headers, body);
      return;
    }
  }
  headers['Content-Length'] = size;
  if (ext === '.html' && file === INDEX_HTML) earlyHints(res);
  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  pipeFile(createReadStream(file), res);
}

/** 带内容哈希的产物文件可以永久缓存；入口页与数据文件每次回源校验。 */
function cacheControlFor(pathname, ext) {
  if (pathname.startsWith('/assets/')) return 'public, max-age=31536000, immutable';
  if (ext === '.html') return 'no-store';
  if (ext === '.json') return 'no-cache';
  return 'public, max-age=3600';
}

function safeResolve(root, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const target = normalize(join(root, decoded));
  // 目录穿越拦截：解析后必须仍在 root 之内
  if (target !== root && !target.startsWith(root + sep)) return null;
  return target;
}

/* ------------------------------ 练习数据接口 ------------------------------ */

function readPractice() {
  try {
    return JSON.parse(readFileSync(PRACTICE_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function writePractice(payload) {
  mkdirSync(DATA_DIR, { recursive: true });
  // 先写临时文件再改名：写一半断电/被杀，旧文件仍是完整的
  const tmp = `${PRACTICE_FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(payload), 'utf8');
  renameSync(tmp, PRACTICE_FILE);
  return payload;
}

function handleApi(req, res, pathname) {
  if (pathname === '/api/practice') {
    if (req.method === 'GET') {
      const data = readPractice();
      send(res, 200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      }, JSON.stringify(data ?? { ok: false }));
      return true;
    }
    if (req.method === 'POST') {
      const chunks = [];
      let total = 0;
      req.on('data', (c) => {
        total += c.length;
        if (total > 4 * 1024 * 1024) {
          // 练习数据是 KB 级，超过 4MB 一定是异常请求
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('payload must be object');
          writePractice({ ...body, savedAt: new Date().toISOString() });
          send(res, 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, '{"ok":true}');
        } catch (err) {
          send(res, 400, { 'Content-Type': 'application/json; charset=utf-8' }, JSON.stringify({ ok: false, error: String(err) }));
        }
      });
      return true;
    }
    send(res, 405, { Allow: 'GET, POST' }, '');
    return true;
  }
  return false;
}

/* ------------------------------ 生命周期日志 ------------------------------ */
/**
 * 以前这个服务只有一行启动日志：进程什么时候没的、被谁带走的、退出的原因，
 * 事后全都查不到（桌面端报「连接被拒」时只能靠猜）。这里把启动参数、退出码、
 * 收到的信号、未捕获异常和心跳都记进同一份日志（由 launchd / launch.sh 重定向到
 * ~/Library/Logs/ChordFlow-server.log）。日志只写 stdout，交给外部重定向即可。
 */
const BOOT_AT = Date.now();
const HEARTBEAT_MS = 20 * 1000;

function logEvent(tag, msg = '') {
  const ts = new Date().toISOString();
  const line = `[lifecycle ${ts}] ${tag}${msg ? ` ${msg}` : ''}\n`;
  // 用同步写：exit 钩子里 console.log 的重定向缓冲可能还没刷出就退出了，最后一笔日志会丢
  try {
    writeSync(1, line);
  } catch {
    try {
      console.log(line.trimEnd());
    } catch {
      /* 日志通道已关闭：不影响服务本身 */
    }
  }
}

function fmtUptime() {
  const s = Math.round((Date.now() - BOOT_AT) / 1000);
  return s >= 3600 ? `${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60)}m` : `${s}s`;
}

let shuttingDown = false;
let reqCount = 0;
let errCount = 0;

/* --------------------------------- 服务 -------------------------------- */

function statOf(path) {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}

const INDEX_HTML = join(ROOT, 'index.html');

const server = createServer((req, res) => {
  reqCount += 1;
  // 客户端中途断开（刷新 / 关标签页）会让 res 触发 error（EPIPE / ECONNRESET），
  // 不接住就是 uncaught 'error' 直接把整个服务带走
  res.on('error', (err) => {
    const code = err && err.code;
    if (code !== 'ECONNRESET' && code !== 'EPIPE' && code !== 'ERR_STREAM_PREMATURE_CLOSE') {
      errCount += 1;
      logEvent('RES_ERROR', `${req.method} ${req.url} ${code ?? err?.message ?? err}`);
    }
  });
  try {
    handleRequest(req, res);
  } catch (err) {
    errCount += 1;
    logEvent('REQ_ERROR', `${req.method} ${req.url} ${err && err.stack ? err.stack : err}`);
    if (!res.headersSent) {
      send(res, 500, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }, 'internal error');
    } else {
      res.destroy();
    }
  }
});

function handleRequest(req, res) {
  let pathname = '/';
  try {
    pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
  } catch {
    send(res, 400, {}, '');
    return;
  }
  if (pathname.startsWith('/api/') && handleApi(req, res, pathname)) return;
  if (pathname.startsWith('/api/')) {
    send(res, 404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, '{"ok":false,"error":"not found"}');
    return;
  }

  let target = safeResolve(ROOT, pathname);
  if (!target) {
    send(res, 403, {}, '');
    return;
  }
  // 目录与缺失路径都交回入口页（单页应用）
  let st = statOf(target);
  if (st && st.isDirectory()) {
    target = join(target, 'index.html');
    st = statOf(target);
  }
  let isHtmlFallback = false;
  if ((!st || !st.isFile()) && pathname === '/favicon.ico') {
    // 没放 favicon 时别把入口页当 404 兜底发回去（白拉 12KB）：直接 204
    send(res, 204, { 'Cache-Control': 'public, max-age=86400' }, '');
    return;
  }
  if (!st || !st.isFile()) {
    // 构建产物 / 采样文件缺失就是 404，不能拿入口页兜底：
    // - 旧入口引用的失效 JS 会被当成 HTML 返回，浏览器按模块脚本解析失败，App 整个不启动；
    // - 缺失的 /samples/*.json 返回入口页 HTML（200）会被客户端当成「音色索引」去解析，
    //   报出来的是 JSON 解析错误，把真正原因（文件不存在）盖掉了。
    if (pathname.startsWith('/assets/') || pathname.startsWith('/samples/')) {
      send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }, 'file not found');
      return;
    }
    const fallbackSt = statOf(INDEX_HTML);
    if (!fallbackSt) {
      send(res, 404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'dist 尚未构建：先 npm run build');
      return;
    }
    target = INDEX_HTML;
    st = fallbackSt;
    isHtmlFallback = true;
  }

  const ext = extname(target).toLowerCase();
  const size = st.size;
  const stamp = st.mtimeMs;
  const filePath = target;

  // Range 请求：给音频 / pack 这类大文件用，返回 206 与片段
  const range = req.headers.range;
  if (range && /^bytes=/.test(range)) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (m) {
      let start = m[1] === '' ? NaN : Number(m[1]);
      let end = m[2] === '' ? NaN : Number(m[2]);
      if (Number.isNaN(start) && !Number.isNaN(end)) {
        start = Math.max(0, size - end);
        end = size - 1;
      } else if (Number.isNaN(end)) {
        end = size - 1;
      }
      if (Number.isNaN(start) || start < 0 || start >= size || end < start) {
        send(res, 416, { 'Content-Range': `bytes */${size}` }, '');
        return;
      }
      end = Math.min(end, size - 1);
      res.writeHead(206, {
        'Content-Type': MIME[ext] ?? 'application/octet-stream',
        'Content-Range': `bytes ${start}-${end}/${size}`,
        'Content-Length': end - start + 1,
        'Accept-Ranges': 'bytes',
        'Cache-Control': cacheControlFor(pathname, ext),
      });
      pipeFile(createReadStream(filePath, { start, end }), res);
      return;
    }
  }

  serveFile(req, res, filePath, ext, size, stamp, {
    'Cache-Control': isHtmlFallback && pathname !== '/' ? 'no-cache' : cacheControlFor(pathname, ext),
  });
}

server.requestTimeout = 0;

/* --------------------------- socket / 进程级兜底 --------------------------- */

// 空闲 keep-alive 连接不必长留（浏览器会自行重连），也让退出更快
server.keepAliveTimeout = 30_000;

server.on('connection', (socket) => {
  // 没有 error 监听的 socket 一旦 ECONNRESET 就是未捕获异常 → 进程退出
  socket.on('error', (err) => {
    const code = err && err.code;
    if (code && code !== 'ECONNRESET' && code !== 'EPIPE') logEvent('SOCKET_ERROR', String(code));
  });
});

server.on('clientError', (err, socket) => {
  // 浏览器提前断开 / 发了畸形请求：只记一笔并丢弃，不影响其他连接
  if (socket.writable && !socket.destroyed) {
    try {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    } catch {
      /* 已断开 */
    }
  } else {
    socket.destroy();
  }
});

server.on('error', (err) => {
  const code = err && err.code;
  if (code === 'EADDRINUSE') {
    // 端口已有实例：这是「重复启动」而不是故障。退出码 0，配合 launchd 的
    // SuccessfulExit=false 语义不会触发反复重启（否则会在日志里刷屏）
    logEvent('PORT_IN_USE', `port=${PORT} 已被占用（可能已有实例在运行），本次启动退出`);
    process.exit(0);
  }
  logEvent('SERVER_ERROR', `${code ?? ''} ${err && err.message ? err.message : err}`);
  process.exit(1);
});

/* ------------------------------- 生命周期事件 ------------------------------ */

logEvent(
  'BOOT',
  `pid=${process.pid} ppid=${process.ppid} node=${process.version} port=${PORT} root=${ROOT} argv=${process.argv.slice(1).join(' ')}`
);

const heartbeat = setInterval(() => {
  const mem = process.memoryUsage();
  logEvent(
    'ALIVE',
    `pid=${process.pid} uptime=${fmtUptime()} rss=${Math.round(mem.rss / 1048576)}MB heap=${Math.round(mem.heapUsed / 1048576)}MB req=${reqCount} err=${errCount}`
  );
}, HEARTBEAT_MS);
heartbeat.unref?.();

process.on('exit', (code) => {
  logEvent(
    'EXIT',
    `code=${code} pid=${process.pid} uptime=${fmtUptime()} req=${reqCount} err=${errCount} rss=${Math.round(process.memoryUsage().rss / 1048576)}MB`
  );
});

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logEvent('SHUTDOWN', `signal=${signal} pid=${process.pid} uptime=${fmtUptime()}`);
  clearInterval(heartbeat);
  const code = signal === 'SIGTERM' ? 143 : signal === 'SIGINT' ? 130 : 129;
  // 浏览器可能留着 keep-alive 连接，server.close 不会自行结束它们；直接断开并限时兜底退出
  try {
    server.close(() => process.exit(code));
    server.closeAllConnections?.();
  } catch {
    /* ignore */
  }
  setTimeout(() => process.exit(code), 1000).unref();
}

for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGQUIT']) {
  process.on(sig, () => shutdown(sig));
}

process.on('uncaughtException', (err) => {
  logEvent('UNCAUGHT', err && err.stack ? err.stack.replace(/\n/g, ' | ') : String(err));
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  logEvent('UNHANDLED_REJECTION', reason && reason.stack ? reason.stack.replace(/\n/g, ' | ') : String(reason));
  process.exit(1);
});

process.on('warning', (w) => {
  logEvent('WARNING', `${w && w.name} ${w && w.message}`);
});

server.listen(PORT, HOST, () => {
  console.log(`ChordFlow static server → http://${HOST}:${PORT}  (root: ${ROOT})`);
  if (ASSET_HINTS.length) console.log(`early hints: ${ASSET_HINTS.join('  ')}`);
  logEvent('LISTEN', `http://${HOST}:${PORT} pid=${process.pid}`);
});
