/**
 * 练习数据落盘同步（本地静态服务的 /api/practice）。
 *
 * 为什么要它：配置、进度统计、自定义进行都只存在浏览器的 localStorage 里 ——
 * 清一次站点数据、换一个浏览器、或者换一个 Edge profile，练了半个月的记录就没了。
 * 桌面版本来就跑在本机，把这几条数据落一份到
 *   ~/Library/Application Support/ChordFlow/practice.json
 * 就多了一道保险：换浏览器打开时从磁盘恢复，之后每次写入都顺手同步一次。
 *
 * 设计取舍：
 *   - localStorage 仍是主存储（读写零延迟、界面代码一行不用改），磁盘是镜像；
 *   - 用一个「本地最后改动时刻」判定谁新：本地有改动且晚于磁盘落盘 → 推上去，
 *     磁盘晚于本地（换浏览器、清过数据）→ 拉下来覆盖本地；
 *   - 同步靠包住 localStorage.setItem：只在涉及这几个同步键时排一次防抖写；
 *   - 写入失败静默降级：vite dev server / 纯静态托管没有这个接口，程序照常跑。
 */
const SYNC_KEYS = [
  'rnb_chord_trainer_v2_state', // 设置、自建进行、界面偏好
  'chordtrainer_stats_v1', // 练习统计与掌握度
  'rnb_chord_trainer_v2_midi_selection', // 上次选的 MIDI 输入
];
const MARK_KEY = 'chordflow_disk_sync_at';
const ENDPOINT = '/api/practice';
const BOOT_TIMEOUT_MS = 600;
const FLUSH_DEBOUNCE_MS = 900;

type DiskPayload = Record<string, string | undefined> & { savedAt?: string };

let enabled = false;
let flushTimer = 0;
let retryTimer = 0;
let consecutiveFails = 0;
let failureNotified = false;
// 全新的浏览器（本地一条数据都没有）开机时也会自动写一份默认配置；
// 若直接推送，就会把另一台已练过的浏览器留下的磁盘快照顶掉。
// 所以全新浏览器先「扣住」推送，等用户第一次真正操作（点按/按键）后才开始同步。
let armed = true;

function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* 隐私模式 / 配额满：只保留磁盘那一份 */
  }
}

function readLocalSnapshot(): DiskPayload {
  const out: DiskPayload = {};
  for (const key of SYNC_KEYS) {
    const v = safeGet(key);
    if (v != null) out[key] = v;
  }
  return out;
}

async function postSnapshot(): Promise<void> {
  if (!enabled || !armed) return;
  const body = readLocalSnapshot();
  if (Object.keys(body).length === 0) return;
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 5000);
  let ok = false;
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      keepalive: true,
      signal: ctrl.signal,
    });
    ok = res.ok;
    if (ok) safeSet(MARK_KEY, new Date().toISOString());
  } catch {
    ok = false;
  } finally {
    window.clearTimeout(timer);
  }
  if (ok) {
    window.clearTimeout(retryTimer);
    retryTimer = 0;
    const recovered = failureNotified;
    consecutiveFails = 0;
    failureNotified = false;
    if (recovered) window.dispatchEvent(new CustomEvent('chordflow:disk-sync-recovered'));
    return;
  }
  consecutiveFails += 1;
  // 失败后自动补推（3 秒一次，最多连续重试 3 次再交给正常防抖与用户下次操作）
  if (consecutiveFails < 3 && !retryTimer) {
    retryTimer = window.setTimeout(() => {
      retryTimer = 0;
      void postSnapshot();
    }, 3000);
  }
  if (consecutiveFails >= 2 && !failureNotified) {
    failureNotified = true;
    window.dispatchEvent(new CustomEvent('chordflow:disk-sync-failed'));
  }
}

/** 本地服务恢复时立即补推一次最新快照 */
export function flushDiskSyncNow(): void {
  if (!enabled || !armed || consecutiveFails === 0) return;
  window.clearTimeout(retryTimer);
  retryTimer = 0;
  void postSnapshot();
}

function scheduleFlush(): void {
  if (!enabled) return;
  window.clearTimeout(flushTimer);
  flushTimer = window.setTimeout(() => {
    void postSnapshot();
  }, FLUSH_DEBOUNCE_MS);
}

/** 给 localStorage.setItem 包一层：只有同步键变化才触发，其它键原样透传 */
function installWriteHook(): void {
  const proto = Object.getPrototypeOf(localStorage) as Storage;
  const origSetItem = proto.setItem;
  proto.setItem = function patchedSetItem(key: string, value: string): void {
    origSetItem.call(this, key, value);
    if (!SYNC_KEYS.includes(key)) return;
    // 本地改动时刻：patch 内部用原生方法写，避免再次进入这个分支
    try {
      origSetItem.call(this, MARK_KEY, new Date().toISOString());
    } catch {
      /* 写不进 mark 不影响主流程 */
    }
    scheduleFlush();
  };
}

/**
 * 启动时调用一次；必须在读取 state / stats 之前 await 完。
 * 返回后无论成败都不再抛错：本地服务没有这个接口时程序照旧运行。
 */
export async function initDiskSync(): Promise<void> {
  try {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), BOOT_TIMEOUT_MS);
    const res = await fetch(ENDPOINT, { signal: ctrl.signal, cache: 'no-store' });
    window.clearTimeout(timer);
    if (!res.ok) return;
    if (!(res.headers.get('content-type') ?? '').includes('application/json')) return; // vite dev / 纯静态托管
    const disk = (await res.json()) as DiskPayload & { ok?: boolean };
    enabled = true;
    installWriteHook();

    const hasLocal = Object.keys(readLocalSnapshot()).length > 0;
    const localAt0 = safeGet(MARK_KEY) ?? '';
    if (!hasLocal && localAt0 === '') {
      armed = false;
      const arm = (): void => {
        if (armed) return;
        armed = true;
        void postSnapshot();
      };
      window.addEventListener('pointerdown', arm, { capture: true });
      window.addEventListener('keydown', arm, { capture: true });
    }
    if (!disk || disk.ok === false) {
      // 接口在、但还没落盘过：本地有数据就推一份上去
      if (hasLocal) await postSnapshot();
      return;
    }
    const diskAt = typeof disk.savedAt === 'string' ? disk.savedAt : '';
    const localAt = safeGet(MARK_KEY) ?? '';
    // 磁盘比本地新（换浏览器、清过站点数据）→ 用磁盘覆盖本地
    if (diskAt && diskAt > localAt) {
      for (const key of SYNC_KEYS) {
        const v = disk[key];
        if (typeof v === 'string' && v.length > 0) safeSet(key, v);
      }
      safeSet(MARK_KEY, diskAt);
    } else if (hasLocal && localAt !== diskAt) {
      // 本地有改动没推上去 → 立刻补推
      await postSnapshot();
    }
    // 关闭/刷新页面前补一次，防抖窗口内的最后一次改动不丢
    window.addEventListener('pagehide', () => void postSnapshot());
  } catch {
    /* 没有本地服务（vite dev、在线静态托管）时静默跳过 */
  }
}