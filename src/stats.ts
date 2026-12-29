/**
 * 练习统计与掌握度模型（独立 localStorage，与设置状态分离）。
 *
 * - 每日聚合：练习时长（计时器运行秒数）、弹对/弹错次数；
 * - 和弦单元（按代号，如 Bb9）：ok/err 计数 + 最近练习日期 → 掌握度；
 * - 掌握度 = 准确率 × 遗忘衰减（艾宾浩斯：随距上次练习天数指数衰减）；
 * - 打卡连胜：完成一次 30 分钟计时即打卡，按日期去重，断连自动清零。
 */

const STATS_KEY = 'chordtrainer_stats_v1';

export interface UnitStat {
  ok: number;
  err: number;
  lastDay: string; // YYYY-MM-DD
}

export interface DayStat {
  seconds: number;
  ok: number;
  err: number;
}

export interface StatsData {
  days: Record<string, DayStat>;
  units: Record<string, UnitStat>;
  streak: { count: number; lastDay: string; days: string[] };
}

const EMPTY: StatsData = { days: {}, units: {}, streak: { count: 0, lastDay: '', days: [] } };

/** 今日日期串（本地时区） */
export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 距离某日期的天数（自然日差，双方均取零点避免时差误判） */
function daysSince(day: string): number {
  if (!day) return 999;
  const [y, m, d] = day.split('-').map(Number);
  const then = new Date(y, m - 1, d).setHours(0, 0, 0, 0);
  const now = new Date().setHours(0, 0, 0, 0);
  return Math.max(0, Math.round((now - then) / 86400000));
}

export function loadStats(): StatsData {
  try {
    const raw = localStorage.getItem(STATS_KEY);
    if (!raw) return structuredClone(EMPTY);
    const p = JSON.parse(raw) as Partial<StatsData>;
    if (!p || typeof p !== 'object') return structuredClone(EMPTY);
    const days = (p.days && typeof p.days === 'object' ? p.days : {}) as StatsData['days'];
    const units = (p.units && typeof p.units === 'object' ? p.units : {}) as StatsData['units'];
    const streak = p.streak ?? { count: 0, lastDay: '', days: [] };
    const data: StatsData = { days, units, streak };
    // 断连清零：上次打卡不是今天也不是昨天 → 连胜归零
    const gap = daysSince(streak.lastDay);
    if (streak.count > 0 && gap > 1) data.streak = { count: 0, lastDay: '', days: [] };
    return data;
  } catch {
    return structuredClone(EMPTY);
  }
}

export function saveStats(s: StatsData): void {
  try {
    localStorage.setItem(STATS_KEY, JSON.stringify(s));
  } catch {
    /* 存储不可用时静默降级 */
  }
}

/** 进程内统计状态。启动时若磁盘同步回了更新的数据，由 reloadStats() 换掉这一份 */
let global = loadStats();

/** 磁盘同步完成后重新读一次 localStorage（模块加载期已经读过一次，那时数据可能还没同步回来） */
export function reloadStats(): void {
  global = loadStats();
}

/** 记录一次和弦判定结果（unit = 和弦代号，如 Bb9） */
export function recordResult(unit: string | null, ok: boolean): void {
  if (!unit) return;
  const day = today();
  const d = global.days[day] ?? { seconds: 0, ok: 0, err: 0 };
  if (ok) d.ok++;
  else d.err++;
  global.days[day] = d;
  const u = global.units[unit] ?? { ok: 0, err: 0, lastDay: day };
  if (ok) u.ok++;
  else u.err++;
  u.lastDay = day;
  global.units[unit] = u;
  saveStats(global);
}

/** 计时器运行期间每秒累计练习时长 */
export function addPracticeSecond(): void {
  const day = today();
  const d = global.days[day] ?? { seconds: 0, ok: 0, err: 0 };
  d.seconds++;
  global.days[day] = d;
  // 每 15 秒落盘一次，避免高频写 localStorage
  if (d.seconds % 15 === 0) saveStats(global);
}

/** 完成一次 30 分钟计时 → 打卡（当日去重）。返回是否为今日首次打卡 */
export function checkIn(): boolean {
  const day = today();
  if (global.streak.days.includes(day)) return false;
  const gap = daysSince(global.streak.lastDay);
  global.streak.count = gap === 1 ? global.streak.count + 1 : 1;
  global.streak.lastDay = day;
  global.streak.days.push(day);
  // 只保留最近 120 天打卡记录（防膨胀，同时足够防伪）
  if (global.streak.days.length > 120) global.streak.days = global.streak.days.slice(-120);
  saveStats(global);
  return true;
}

/** 本周（周一为起点）打卡天数 */
export function weekCheckIns(s: StatsData = global): number {
  const now = new Date();
  const monday = new Date(now);
  monday.setDate(now.getDate() - ((now.getDay() + 6) % 7));
  monday.setHours(0, 0, 0, 0);
  return s.streak.days.filter((d) => {
    const [y, m, dd] = d.split('-').map(Number);
    return new Date(y, m - 1, dd).getTime() >= monday.getTime();
  }).length;
}

export interface MasteryInfo {
  unit: string;
  value: number; // 0~100
  acc: number; // 0~1 准确率
  decay: number; // 0~1 遗忘衰减
  attempts: number;
  lastDay: string;
  fresh: boolean; // 今日已练（衰减不生效）
}

/** 遗忘衰减曲线：当天 1.0 → 1 天 0.70 → 3 天 0.50 → 7 天 0.28 → 越久越趋近 0.18 */
function decayOf(daysAgo: number): number {
  if (daysAgo <= 0) return 1;
  const v = 0.18 + 0.82 * Math.exp(-daysAgo / 4.2);
  return v;
}

/** 单个和弦单元的掌握度（0~100） */
export function masteryOf(unit: string, s: StatsData = global): MasteryInfo {
  const u = s.units[unit];
  if (!u) return { unit, value: 0, acc: 0, decay: 0, attempts: 0, lastDay: '', fresh: false };
  const attempts = u.ok + u.err;
  // 准确率：贝叶斯平滑（4 次先验 0.5），次数越少越向 50% 收敛，避免"1 对 0 错=100%"
  const acc = (u.ok + 2) / (attempts + 4);
  const daysAgo = daysSince(u.lastDay);
  const decay = decayOf(daysAgo);
  return {
    unit,
    value: Math.round(acc * decay * 100),
    acc,
    decay,
    attempts,
    lastDay: u.lastDay,
    fresh: daysAgo === 0,
  };
}

export interface DailyReport {
  date: string;
  seconds: number;
  ok: number;
  err: number;
  streak: number;
  weekCount: number;
  strongest: MasteryInfo[];
  weakest: MasteryInfo[];
  recommendations: MasteryInfo[]; // 明日推荐：低掌握度（排除今日已练且掌握度达标者）
}

/** 生成今日练习报告 */
export function buildReport(s: StatsData = global): DailyReport {
  const day = today();
  const d = s.days[day] ?? { seconds: 0, ok: 0, err: 0 };
  const units = Object.keys(s.units);
  const infos = units.map((u) => masteryOf(u, s));
  const strongest = [...infos].sort((a, b) => b.value - a.value).slice(0, 3);
  const weakest = [...infos]
    .filter((x) => x.attempts > 0)
    .sort((a, b) => a.value - b.value)
    .slice(0, 3);
  // 复习候选：隔天弱项优先；今日已练但未达标者仍需补练，只有达标才排除。
  const recommendations = [...infos]
    .filter((x) => x.value < 70 && x.attempts > 0 && (!x.fresh || x.value < 70))
    .sort((a, b) => (Number(a.fresh) - Number(b.fresh)) || (a.value - b.value))
    .slice(0, 5);
  return {
    date: day,
    seconds: d.seconds,
    ok: d.ok,
    err: d.err,
    streak: s.streak.count,
    weekCount: weekCheckIns(s),
    strongest,
    weakest,
    recommendations,
  };
}

/** 供 UI 显示的统计快照（只读） */
export function statsSnapshot(): StatsData {
  return global;
}
