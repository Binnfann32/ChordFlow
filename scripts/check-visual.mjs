/**
 * 视觉几何检查：把这几轮靠人眼和临时脚本量过的「几何结论」固化成可复跑的检查。
 *
 * 检查四项（都能在无头 Edge 里量出来）：
 *   1. 和弦进行胶囊排整排居中，且没有横向滚动条（scrollWidth === clientWidth）；
 *   2. 磁带当前格中心与视口中心重合；
 *   3. 胶囊排里只有一个当前胶囊高亮，邻格不参与高亮；
 *   4. 琴键按下后可见高度少约 1.7%（两种窗宽下都要对得上）。
 *
 * 用法：先起服务（npm run preview 或 node server/serve.mjs），再
 *   CF_URL=http://localhost:5191/ node scripts/check-visual.mjs
 * 找不到 Edge 时打印跳过并返回 0，不挡构建。
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const URL = process.env.CF_URL || 'http://localhost:5191/';
const EDGE_CANDIDATES = [
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];
const BROWSER = EDGE_CANDIDATES.find((p) => existsSync(p));
if (!BROWSER) {
  console.log('[check:visual] 未找到 Edge / Chrome，跳过视觉检查');
  process.exit(0);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let nextPort = 9411;

async function openPage(width, height) {
  const port = nextPort++;
  const profile = `/tmp/chordflow-visual-${port}`;
  const child = spawn(
    BROWSER,
    [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      `--window-size=${width},${height}`,
      URL,
    ],
    { stdio: 'ignore', detached: true }
  );
  child.unref();
  let page;
  for (let i = 0; i < 50; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      page = list.find((t) => t.type === 'page' && /^https?:/.test(t.url));
      if (page) break;
    } catch {
      /* 浏览器还没起来 */
    }
    await sleep(300);
  }
  if (!page) throw new Error('无法连接无头浏览器');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    }
  });
  await new Promise((r) => ws.addEventListener('open', r));
  const send = (method, params = {}) => {
    const i = ++id;
    ws.send(JSON.stringify({ id: i, method, params }));
    return new Promise((r) => pending.set(i, r));
  };
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    return r.result?.result?.value ?? r.result?.exceptionDetails?.exception?.description ?? null;
  };
  await send('Runtime.enable');
  // 检查脚本不碰用户的落盘快照：拦掉 /api/practice，量几何就够了
  await send('Network.enable');
  await send('Network.setBlockedURLs', { urls: ['*/api/practice*'] });
  // 关掉首次引导与窄窗提示，让页面进入干净状态
  await evaluate(`(() => {
    const m = document.getElementById('onboarding-modal');
    if (m) { const b = [...m.querySelectorAll('button')].find(x => /跳过/.test(x.textContent)); b && b.click(); }
    const a = document.querySelector('.window-size-alert button:last-child');
    if (a) a.click();
  })()`);
  return {
    evaluate,
    close: () => {
      try {
        ws.close();
      } catch {}
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {}
    },
  };
}

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
}

/* ------------------------- 1) 和弦进行视图（胶囊 + 磁带） ------------------------- */
{
  const page = await openPage(1600, 1000);
  try {
    await sleep(2600);
    await page.evaluate(`(() => {
      const b = [...document.querySelectorAll('button')].find(x => /和弦进行/.test(x.textContent));
      b && b.click();
    })()`);
    await sleep(900);
    const chips = await page.evaluate(`(() => {
      const c = document.getElementById('chips');
      const kids = [...c.querySelectorAll('.chip')];
      const f = kids[0].getBoundingClientRect();
      const l = kids[kids.length - 1].getBoundingClientRect();
      return {
        bandCx: (f.left + l.right) / 2,
        vpCx: innerWidth / 2,
        scrollW: c.scrollWidth, clientW: c.clientWidth,
        current: kids.filter(k => k.classList.contains('current')).length,
        chips: kids.length,
      };
    })()`);
    check(
      '胶囊排整排居中',
      Math.abs(chips.bandCx - chips.vpCx) <= 3,
      `带中心 ${chips.bandCx.toFixed(1)} vs 视口中心 ${chips.vpCx.toFixed(1)}`
    );
    check('胶囊排没有横向滚动条', chips.scrollW === chips.clientW, `scrollW ${chips.scrollW} / clientW ${chips.clientW}`);
    check('当前胶囊唯一', chips.current === 1, `${chips.chips} 只胶囊里当前高亮 ${chips.current} 只`);

    const tape = await page.evaluate(`(() => {
      const row = document.querySelector('.tape-row[data-state="current"]');
      if (!row) return null;
      const r = row.getBoundingClientRect();
      const cs = getComputedStyle(row.querySelector('.tape-symbol'));
      return { cx: r.x + r.width / 2, vpCx: innerWidth / 2, shadow: cs.textShadow };
    })()`);
    check(
      '磁带当前格居中',
      tape && Math.abs(tape.cx - tape.vpCx) <= 3,
      tape ? `当前格中心 ${tape.cx.toFixed(1)} vs 视口中心 ${tape.vpCx.toFixed(1)}` : '找不到当前格'
    );
    check(
      '当前和弦有文字光晕',
      tape && tape.shadow && tape.shadow !== 'none',
      tape ? String(tape.shadow).slice(0, 60) : ''
    );
  } finally {
    page.close();
  }
}

/* --------------------------------- 2) 琴键按下量 -------------------------------- */
for (const [w, h] of [
  [1600, 1000],
  [2560, 1440],
]) {
  const page = await openPage(w, h);
  try {
    await sleep(2600);
    const press = await page.evaluate(`(async () => {
      const keys = [...document.querySelectorAll('#piano .key.white')];
      if (!keys.length) return null;
      const k = keys[Math.floor(keys.length / 2)];
      const base = k.getBoundingClientRect();
      k.classList.add('pressed');
      await new Promise(r => setTimeout(r, 220));
      const r = k.getBoundingClientRect();
      k.classList.remove('pressed');
      return { vp: innerWidth, baseH: base.height, pressedH: r.height, shrinkPct: (1 - r.height / base.height) * 100 };
    })()`);
    check(
      `琴键按下缩短 1.7%（窗宽 ${w}）`,
      press && Math.abs(press.shrinkPct - 1.7) <= 0.25,
      press ? `键高 ${press.baseH.toFixed(1)} → ${press.pressedH.toFixed(1)}，缩短 ${press.shrinkPct.toFixed(2)}%` : '找不到琴键'
    );
  } finally {
    page.close();
  }
}

let failed = 0;
for (const r of results) {
  if (!r.ok) failed++;
  console.log(`${r.ok ? '  ✓' : '  ✗'} ${r.name}  —  ${r.detail}`);
}
console.log(failed === 0 ? `[check:visual] ${results.length} 项全部通过` : `[check:visual] ${failed} 项未通过`);
process.exit(failed === 0 ? 0 : 1);