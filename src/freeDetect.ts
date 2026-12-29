/**
 * 自由弹奏和弦识别引擎（P0~P3）
 *
 * 旧实现是「最近 16 次触键 + 3 秒不弹才清空」的滚动队列：阈值按触键次数（5 次），
 * 连弹进行时上一个和弦的音会留在队列里，被当成下一个和弦的一部分去挑「覆盖最多」的和弦。
 *
 * 新引擎按「和声段」工作：
 *   1. onset 分组：45ms 内的落键算同一次 attack（柱式 / 扫弦的一把）；
 *   2. 和声分段：用 DP 在最近的 onset 组上求「分段方式」，使各段的和弦拟合分之和最大
 *      （每切一段要付 CUT_COST，所以同一个和弦的分解/重复不会被乱切，换了和弦才会切）；
 *   3. 段内证据：每个音按「力度 × 时值」加权，短促经过音被过滤，不再是等权集合；
 *   4. 打分与多解：交给 chordDetect.analyzeEvidence（模板必需音 + 置信度 + 备选读法）；
 *   5. 型态分类：柱式 / 扫弦 / 分解（上、下、往复）/ riff / 旋律 / 旋律+伴奏；
 *   6. 上下文：段间先用「上一段主和弦」做声部连贯与 V→I 先验，并累计音级直方图估计调性，
 *      决定黑键拼写（升号还是降号）与调内先验。
 *
 * 引擎是纯逻辑（时间由调用方传入 now，单位 ms），不依赖 DOM；app.ts 负责喂事件与渲染，
 * scripts/check-free-detect 用同一套引擎回放脚本化演奏。
 */
import {
  CHORD_HINT_CONFIDENCE,
  CHORD_MIN_TOTAL,
  analyzeEvidence,
  scoreEvidence,
  spellPc,
  type AnalyzeResult,
  type Articulation,
  type Detection,
  type EvidenceContext,
  type EvidencePc,
  type ScoreResult,
} from './chordDetect';
import { mod12 } from './theory';
import { t } from './i18n';

/** 全部可调阈值集中在这里（调参只改这一处；回归脚本会检查下列行为不退化） */
export const FREE_DETECT = {
  /** 同一次 attack 的基础窗口：起音后 45ms 内的落键无条件算「一把」（柱式） */
  SAME_ATTACK_MS: 45,
  /** 扫弦延续：若落键保持单调上升/下降且与前一个音间隔 ≤ 该值、总跨度 ≤ STRUM_MAX_MS，仍算同一次 attack */
  STRUM_STEP_MS: 90,
  STRUM_MAX_MS: 400,
  /** 最后一次落键后多久没有新音 → 当前段算「稳定」，可以出猜和弦提示 */
  STABLE_HINT_MS: 280,
  /** 没有任何键在响且超过该时长 → 乐句结束，当前段定稿 */
  SILENCE_MS: 520,
  /** 一直按着不放也不出新音时的强制定稿时长 */
  CLOSE_IDLE_MS: 12000,
  /** 一次分段最多看多少个 onset 组（超过就把最旧的段结算掉） */
  MAX_GROUPS: 32,
  /** 分段 DP：每多切一段的代价（拟合分单位） */
  CUT_COST: 0.6,
  /** 同一和弦内禁止切分的高代价：慢速分解常被拆成「低音 + 上部和弦」两段 */
  SAME_CHORD_CUT_COST: 2.2,
  /** 柱式判定：一次 attack 内最大跨度 ≤ 该值 */
  BLOCK_SPAN_MS: 35,
  /** 一个音的最短「有效时值」上限：再长也按 350ms 封顶计入权重 */
  DUR_CAP_MS: 350,
  /** 包络：时值权重 = 0.3 + 0.7 × min(1, dur / DUR_CAP_MS) */
  DUR_FLOOR: 0.3,
  /** 力度权重 = 0.3 + 0.7 × vel / 127 */
  VEL_FLOOR: 0.3,
  /** 调性直方图在每段结束时的衰减系数 */
  KEY_DECAY: 0.985,
  /** 调性上下文所需的最少不同音级数 */
  KEY_MIN_PCS: 4,
  /** 兜底：最多回看最近多少个 attack（限制旧和弦污染） */
  FALLBACK_MAX_ATTACKS: 12,
  /** 兜底：回看时间窗、按时间衰减常数（ms），以及清空 trail 的真静音阈值 */
  FALLBACK_WINDOW_MS: 6000,
  FALLBACK_DECAY_MS: 4000,
  FALLBACK_RESET_MS: 1200,
  /** 兜底：置信度上限，低于正常段的确定结果 */
  FALLBACK_CONFIDENCE_CAP: 0.55,
} as const;

/** 节奏宽容窗口：只管「前后两音允许隔多久」和「停手多久才出猜和弦提示」 */
export interface DetectWindow {
  stableHintMs: number;
  silenceMs: number;
  /** 出「猜」提示前至少要有几个不同音级，避免两三个音就急着猜半截和弦 */
  minHintPcs: number;
}

/**
 * 新手档的宽容节奏窗口：让「边想边一个键一个键慢慢铺开」的和弦不被提前拆散。
 * 只放宽「稳定提示」与「静音定稿 / 分段硬边界」；起音聚合、扫弦窗口与时值权重封顶均不动。
 */
export const WINDOW_PROFILES = {
  /** 中等 / 专家：沿用 FREE_DETECT 的默认窗口（280 / 520ms） */
  standard: {
    stableHintMs: FREE_DETECT.STABLE_HINT_MS,
    silenceMs: FREE_DETECT.SILENCE_MS,
    minHintPcs: 3,
  },
  /** 新手：前后两音最多隔 900ms、停手 900ms 才出提示与定稿 */
  beginner: {
    stableHintMs: 900,
    silenceMs: 900,
    minHintPcs: 3,
  },
} as const satisfies Record<string, DetectWindow>;

export type WindowProfile = keyof typeof WINDOW_PROFILES;

export interface FreeAnalysis extends Detection {
  segmentId: number;
  articulation: Articulation;
  closed: boolean;
  /** 本次结果剔除了一个孤立误触的错音（内部用：稳定提示等场合可据此更保守） */
  trimmed?: boolean;
}

export interface FreeDetectorHooks {
  /** 当前段（含已定稿后保持显示的那一段）的实时分析 */
  onLive?: (a: FreeAnalysis | null) => void;
  /** 一段「已经稳定、可以猜了」：可能是按住时的暂定结果，也可能是落定后的最终结果 */
  onStable?: (a: FreeAnalysis, history: FreeAnalysis[]) => void;
  /** 一段已完成（被下一段顶掉 / 乐句收尾），a.closed = true */
  onClosed?: (a: FreeAnalysis, history: FreeAnalysis[]) => void;
  /** 静音之后重新开口弹 */
  onPhraseStart?: () => void;
}

interface FNote {
  midi: number;
  vel: number;
  /** 落键时刻 */
  t: number;
  /** 声音结束时刻；0 = 仍在响（按住或踏板延音） */
  off: number;
  held: boolean;
}

interface FGroup {
  /** 该次 attack 第一个音的时刻 */
  t: number;
  /** 一次 attack 内的时间跨度（最大落键时刻 − t） */
  spanMs: number;
  notes: FNote[];
}

interface KeyContext {
  tonic: number;
  mode: 'maj' | 'min';
  preferSharp: boolean;
  pcs: Set<number>;
}

const KS_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KS_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const MAJOR_STEPS = [0, 2, 4, 5, 7, 9, 11];
const MINOR_STEPS = [0, 2, 3, 5, 7, 8, 10];
/** 调号带升号的相对大调主音：G D A E B F# C# */
const SHARP_MAJOR_TONICS = new Set([7, 2, 9, 4, 11, 6, 1]);

function pearson(a: number[], b: number[]): number {
  const n = a.length;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma;
    const y = b[i] - mb;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  if (da === 0 || db === 0) return 0;
  return num / Math.sqrt(da * db);
}

/** 用 Krumhansl-Schmuckler 相关度在 24 个大小调里找最贴近的调 */
function estimateKey(hist: Float64Array): KeyContext | null {
  let total = 0;
  let distinct = 0;
  for (let i = 0; i < 12; i++) {
    total += hist[i];
    if (hist[i] > total * 0.02) distinct++;
  }
  if (total <= 0) return null;
  if (distinct < FREE_DETECT.KEY_MIN_PCS) return null;
  const h = Array.from(hist);
  let best: { tonic: number; mode: 'maj' | 'min'; r: number } | null = null;
  for (let tonic = 0; tonic < 12; tonic++) {
    const maj = Array.from({ length: 12 }, (_, i) => h[mod12(i + tonic)]);
    const rMaj = pearson(maj, KS_MAJOR);
    if (!best || rMaj > best.r) best = { tonic, mode: 'maj', r: rMaj };
    const rMin = pearson(maj, KS_MINOR);
    if (rMin > best.r) best = { tonic, mode: 'min', r: rMin };
  }
  if (!best) return null;
  const relMajor = best.mode === 'maj' ? best.tonic : mod12(best.tonic + 3);
  const steps = best.mode === 'maj' ? MAJOR_STEPS : MINOR_STEPS;
  return {
    tonic: best.tonic,
    mode: best.mode,
    preferSharp: SHARP_MAJOR_TONICS.has(relMajor),
    pcs: new Set(steps.map((s) => mod12(best.tonic + s))),
  };
}

/** 一个音在当前段内的证据权重：力度 × 时值（时长按 DUR_CAP_MS 封顶） */
function noteWeight(n: FNote, now: number): number {
  const end = n.off > 0 ? n.off : now;
  const dur = Math.max(0, end - n.t);
  const velF = FREE_DETECT.VEL_FLOOR + (1 - FREE_DETECT.VEL_FLOOR) * (Math.min(127, Math.max(1, n.vel)) / 127);
  const durF = FREE_DETECT.DUR_FLOOR + (1 - FREE_DETECT.DUR_FLOOR) * Math.min(1, dur / FREE_DETECT.DUR_CAP_MS);
  return velF * durF;
}

function groupSig(g: FGroup): string {
  return [...new Set(g.notes.map((n) => mod12(n.midi)))]
    .sort((a, b) => a - b)
    .join(',');
}

function groupIsMono(g: FGroup): boolean {
  return new Set(g.notes.map((n) => mod12(n.midi))).size === 1;
}

function groupLowest(g: FGroup): number {
  return Math.min(...g.notes.map((n) => n.midi));
}

/** 组内在 now 之前的最后发声时刻（off=0 表示仍在响或踏板延音中，按 now 计） */
function groupSoundedUntil(g: FGroup, now: number): number {
  let end = g.t;
  for (const n of g.notes) {
    const e = n.off > 0 ? n.off : now;
    if (e > end) end = e;
  }
  return end;
}

function groupMean(g: FGroup): number {
  return g.notes.reduce((s, n) => s + n.midi, 0) / g.notes.length;
}

/**
 * 单声部逐级走动的音列：每个 onset 组只有一个音级、至少 3 个组，
 * 相邻组平均音高之差绝大多是 1~2 个半音（级进）。
 * 这类音列是音阶 / 旋律，不是和弦分解（分解和弦的相邻音以三度、四度、八度为主）。
 */
export function isStepwiseLine(groups: FGroup[]): boolean {
  if (groups.length < 3) return false;
  if (!groups.every(groupIsMono)) return false;
  let steps = 0;
  let total = 0;
  for (let i = 1; i < groups.length; i++) {
    const d = Math.abs(groupMean(groups[i]) - groupMean(groups[i - 1]));
    total++;
    if (d >= 1 && d <= 2) steps++;
  }
  return total > 0 && steps / total >= 0.5;
}

function isGuessable(a: FreeAnalysis): boolean {
  if (a.kind !== 'chord' || a.unclear || !a.quality) return false;
  if ((a.confidence ?? 0) < CHORD_HINT_CONFIDENCE) return false;
  if (a.articulation === 'melody') return false;
  return true;
}

/** 扫弦方向：同一次 attack 内首音到尾音的高低，或多次同和弦扫弦的总体方向 */
function strumDirection(groups: FGroup[]): Articulation {
  let asc = 0;
  let desc = 0;
  for (const g of groups) {
    if (g.notes.length < 2) continue;
    const byT = [...g.notes].sort((a, b) => a.t - b.t);
    const first = byT[0].midi;
    const last = byT[byT.length - 1].midi;
    if (last > first) asc++;
    else if (last < first) desc++;
  }
  if (asc === 0 && desc === 0) return 'block';
  if (asc >= desc * 2 && asc > 0) return 'strum-asc';
  if (desc >= asc * 2 && desc > 0) return 'strum-desc';
  return 'arpeggio';
}

function arpeggioDirection(groups: FGroup[]): Articulation {
  let up = 0;
  let down = 0;
  for (let i = 1; i < groups.length; i++) {
    const d = groupMean(groups[i]) - groupMean(groups[i - 1]);
    if (d > 0) up++;
    else if (d < 0) down++;
  }
  const total = up + down;
  if (total === 0) return 'arpeggio';
  if (up / total >= 0.65) return 'arpeggio-up';
  if (down / total >= 0.65) return 'arpeggio-down';
  return 'arpeggio';
}

/** 在重复出现的 onset 组里找最短重复动机（周期 2~4），用于 riff 判定 */
function riffPeriod(sigs: string[]): number {
  const n = sigs.length;
  for (let p = 2; p <= 4; p++) {
    if (n < 2 * p) continue;
    // 动机本身不能只有一种音集（那是重复和弦，不是 riff）
    if (sigs.slice(0, p).every((s) => s === sigs[0])) continue;
    let ok = 0;
    let checked = 0;
    for (let k = p; k < n; k++) {
      checked++;
      if (sigs[k] === sigs[k - p]) ok++;
    }
    if (checked > 0 && ok / checked >= 0.75) return p;
  }
  return 0;
}

/**
 * 弹奏型态分类：只用 onset 组结构与识别结果，不看用户设置。
 * 优先级：单次 attack（单音/柱式/扫弦）→ 重复同一和弦 → riff 动机 → 单音序列（分解 vs 旋律）→ 混合
 */
export function classifyArticulation(groups: FGroup[], det: Detection | null): Articulation {
  const n = groups.length;
  const notes = groups.flatMap((g) => g.notes);
  if (notes.length === 0) return 'single';
  if (n === 1) {
    if (notes.length === 1) return 'single';
    const g = groups[0];
    if (g.spanMs <= FREE_DETECT.BLOCK_SPAN_MS) return 'block';
    return strumDirection([g]);
  }
  const sigs = groups.map(groupSig);
  const spanMax = Math.max(...groups.map((g) => g.spanMs));
  const allSame = sigs.every((s) => s === sigs[0]);
  if (allSame) {
    // 同一个和弦敲 / 扫了好几下
    return spanMax <= FREE_DETECT.BLOCK_SPAN_MS ? 'block' : strumDirection(groups);
  }
  const period = riffPeriod(sigs);
  if (period > 0) return 'riff';
  const maxNotes = Math.max(...groups.map((g) => g.notes.length));
  const monoGroups = groups.filter(groupIsMono).length;
  if (monoGroups === n) {
    // 单音序列：音集像和弦 → 分解；不像（unclear / 低置信度 / 非和弦）→ 旋律
    const chordLike = !!det && det.kind === 'chord' && !det.unclear && (det.confidence ?? 0) >= CHORD_HINT_CONFIDENCE;
    return chordLike ? arpeggioDirection(groups) : 'melody';
  }
  if (maxNotes === 1) return 'melody';
  const chordLike = !!det && det.kind === 'chord' && !det.unclear && (det.confidence ?? 0) >= CHORD_HINT_CONFIDENCE;
  if (!chordLike) return 'melody';
  // 低音厚、上面有单音走动：旋律 + 伴奏（混合）
  return 'mixed';
}

export class FreeDetector {
  private hooks: FreeDetectorHooks = {};
  /** 未定稿的 onset 组（始终属于「当前段」；分段时前缀段会被结算并出队） */
  private buffer: FGroup[] = [];
  /** 正在拼的同一次 attack（柱式：45ms 内；扫弦：单调且每步 ≤ STRUM_STEP_MS，总跨度 ≤ STRUM_MAX_MS） */
  private group: { t: number; lastNoteAt: number; strumDir: 0 | 1 | -1; notes: FNote[] } | null = null;
  private phys = new Map<number, FNote>();
  private sustained = new Map<number, FNote>();
  private pedal = false;
  private lastOnsetAt = 0;
  private lastEventAt = 0;
  private activeId = 0;
  private nextId = 1;
  private fitCache = new Map<string, number>();
  private history: FreeAnalysis[] = [];
  private live: FreeAnalysis | null = null;
  private liveSig = '';
  private emittedLiveSig = '';
  private stableDoneSig = '';
  private stableEmittedSig = '';
  private pcHist = new Float64Array(12);
  private key: KeyContext | null = null;
  /** 当前节奏窗口（跟随训练难度档位；新手档前后两音间隔放宽到 900ms） */
  private timing: DetectWindow = WINDOW_PROFILES.standard;
  /** 最近几次 attack 的 trail，仅用于置信不足时的低置信度兜底（不入分段与定稿） */
  private recentAttacks: FNote[] = [];
  /** 本轮探索是否已给过兜底提示，避免停手期间反复刷 */
  private fallbackHintEmitted = false;
  /** 本轮是否已出过可靠的正常段提示；有则不再叠兜底提示 */
  private fallbackEligible = true;

  constructor(hooks: FreeDetectorHooks = {}) {
    this.hooks = hooks;
  }

  setHooks(hooks: FreeDetectorHooks): void {
    this.hooks = hooks;
  }

  /** 切换节奏窗口；在演奏间隙调用，避免把正在进行的段按新窗口重切 */
  setWindow(profile: WindowProfile): void {
    this.timing = WINDOW_PROFILES[profile];
  }

  /** 上一次定稿的几段（最多 8 段），供 riff → 存成进行使用 */
  getHistory(): FreeAnalysis[] {
    return this.history;
  }

  getKey(): { tonic: number; mode: 'maj' | 'min'; preferSharp: boolean } | null {
    return this.key ? { tonic: this.key.tonic, mode: this.key.mode, preferSharp: this.key.preferSharp } : null;
  }

  /** 下一次需要 tick 的时刻（ms），没有待处理任务时返回 null */
  nextDeadline(): number | null {
    const cands: number[] = [];
    if (this.group) cands.push(this.group.lastNoteAt + FREE_DETECT.STRUM_STEP_MS);
    if (this.buffer.length > 0) {
      if (this.soundingCount() === 0) cands.push(this.lastEventAt + this.timing.silenceMs);
      cands.push(this.lastOnsetAt + FREE_DETECT.CLOSE_IDLE_MS);
      if (this.stableDoneSig !== this.liveSig) cands.push(this.lastOnsetAt + this.timing.stableHintMs);
    }
    // 断奏逐音探索：真停手后才给一次低置信度兜底提示
    if (this.buffer.length === 0 && this.fallbackEligible && !this.fallbackHintEmitted &&
        this.recentAttacks.length >= 3) {
      cands.push(this.lastEventAt + FREE_DETECT.FALLBACK_RESET_MS);
    }
    return cands.length > 0 ? Math.min(...cands) : null;
  }

  private soundingCount(): number {
    return this.phys.size + this.sustained.size;
  }

  noteOn(midi: number, velocity: number, now: number): void {
    this.lastEventAt = now;
    if (this.group) {
      const g = this.group;
      const sinceStart = now - g.t;
      const sinceLast = now - g.lastNoteAt;
      let join = sinceStart <= FREE_DETECT.SAME_ATTACK_MS;
      if (!join && sinceLast <= FREE_DETECT.STRUM_STEP_MS && sinceStart <= FREE_DETECT.STRUM_MAX_MS) {
        // 扫弦延续：音高严格越过组内已有的最高/最低音，且方向不来回
        const pitches = g.notes.map((n) => n.midi);
        const lo = Math.min(...pitches);
        const hi = Math.max(...pitches);
        if (midi > hi && g.strumDir >= 0) {
          g.strumDir = 1;
          join = true;
        } else if (midi < lo && g.strumDir <= 0) {
          g.strumDir = -1;
          join = true;
        }
      }
      if (!join) this.flushGroup(now);
    }
    if (!this.group) {
      // 静音之后的第一次落键：乐句重开（若定时器还没收尾，这里补上）
      // 静音之后的第一次落键才收旧乐句；旧音仍在响（含踏板延音）时靠 sustain 桥接保留同段
      if (this.buffer.length > 0 && now - this.lastOnsetAt >= this.timing.silenceMs &&
          this.soundingCount() === 0) {
        this.closePhrase(now);
      }
      const newPhrase = this.buffer.length === 0;
      this.group = { t: now, lastNoteAt: now, strumDir: 0, notes: [] };
      this.lastOnsetAt = now;
      // 同音级复击：踏板延音的旧音被新音止住（制音器落回）
      const oldSus = this.sustained.get(midi);
      if (oldSus) {
        oldSus.off = now;
        this.sustained.delete(midi);
      }
      const note: FNote = { midi, vel: velocity, t: now, off: 0, held: true };
      this.group.notes.push(note);
      this.phys.set(midi, note);
      this.recordAttack(note);
      if (newPhrase) this.hooks.onPhraseStart?.();
      return;
    }
    const old = this.sustained.get(midi);
    if (old) {
      old.off = now;
      this.sustained.delete(midi);
    }
    const note: FNote = { midi, vel: velocity, t: now, off: 0, held: true };
    this.group.notes.push(note);
    this.group.lastNoteAt = now;
    this.phys.set(midi, note);
    this.lastOnsetAt = now;
    this.recordAttack(note);
  }

  /** 记录最近 attack；静音或低音回落视为换和弦，立即清空 trail 防止旧和弦污染 */
  private recordAttack(note: FNote): void {
    const last = this.recentAttacks[this.recentAttacks.length - 1];
    const silence = !!last && note.t - last.t >= Math.max(this.timing.silenceMs, FREE_DETECT.FALLBACK_RESET_MS);
    const bassDrop = !!last && note.midi < Math.min(...this.recentAttacks.map((x) => x.midi));
    if (silence || bassDrop) {
      this.recentAttacks = [];
      this.fallbackHintEmitted = false;
      this.fallbackEligible = true;
    }
    this.recentAttacks.push(note);
    const cutoff = note.t - FREE_DETECT.FALLBACK_WINDOW_MS;
    while (this.recentAttacks.length > 0 &&
           (this.recentAttacks.length > FREE_DETECT.FALLBACK_MAX_ATTACKS ||
            this.recentAttacks[0].t < cutoff)) {
      this.recentAttacks.shift();
    }
  }

  /** 置信不足时的低置信度兜底：按时间衰减回看最近有限次 attack，仅用于「猜」提示 */
  private fallbackGuess(now: number): FreeAnalysis | null {
    // 以最后一次落键为时间基准，避免停手越久权重越飘到最后一个音上
    const ref = this.lastOnsetAt > 0 ? this.lastOnsetAt : now;
    const trail = this.recentAttacks.filter((n) => ref - n.t <= FREE_DETECT.FALLBACK_WINDOW_MS);
    if (trail.length < 3) return null;
    const byPc = new Map<number, EvidencePc>();
    for (const n of trail) {
      const pc = mod12(n.midi);
      const dur = Math.max(0, (n.off > 0 ? n.off : ref) - n.t);
      const w = noteWeight(n, ref) * Math.exp(-Math.max(0, ref - n.t) / FREE_DETECT.FALLBACK_DECAY_MS);
      const rec = byPc.get(pc);
      if (rec) {
        rec.weight += w;
        rec.maxDurMs = Math.max(rec.maxDurMs ?? 0, dur);
        if (n.midi < rec.lowestMidi) rec.lowestMidi = n.midi;
      } else {
        byPc.set(pc, { pc, weight: w, lowestMidi: n.midi, maxDurMs: dur });
      }
    }
    if (byPc.size < 3) return null;
    // 兜底池如果是逐级走动的音阶/旋律，就不该硬凑成和弦
    const ordered = [...trail].sort((a, b) => a.t - b.t);
    const groups: FGroup[] = [];
    for (const n of ordered) {
      let g = groups[groups.length - 1];
      if (!g || n.t - g.t > FREE_DETECT.SAME_ATTACK_MS) {
        g = { t: n.t, spanMs: 0, notes: [] };
        groups.push(g);
      }
      g.notes.push(n);
      g.spanMs = Math.max(g.spanMs, n.t - g.t);
    }
    if (isStepwiseLine(groups)) return null;
    const midis = [...new Set(trail.map((n) => n.midi))].sort((a, b) => a - b);
    const res = analyzeEvidence([...byPc.values()], { ...this.evidenceContext(), midis });
    const det = res.detection;
    if (!det || det.kind !== 'chord' || det.unclear || !det.quality) return null;
    if ((det.confidence ?? 0) < CHORD_HINT_CONFIDENCE) return null;
    const id = this.activeId > 0 ? this.activeId : this.nextId++;
    return {
      ...det,
      confidence: Math.min(det.confidence ?? 0, FREE_DETECT.FALLBACK_CONFIDENCE_CAP),
      articulation: 'arpeggio',
      segmentId: id,
      closed: false,
    };
  }

  noteOff(midi: number, now: number): void {
    this.lastEventAt = now;
    const note = this.phys.get(midi);
    if (!note) return;
    this.phys.delete(midi);
    note.held = false;
    if (this.pedal) {
      // 踏板踩着：声音继续，等松踏板时再结束
      this.sustained.set(midi, note);
    } else {
      note.off = Math.max(now, note.t + 1);
    }
  }

  pedalChange(down: boolean, now: number): void {
    this.lastEventAt = now;
    if (down === this.pedal) return;
    this.pedal = down;
    if (!down) {
      // 松踏板：所有靠踏板延音的旧音一起止住（不改变「当前和声」的归属）
      for (const note of this.sustained.values()) note.off = Math.max(now, note.t + 1);
      this.sustained.clear();
    }
  }

  /** 失焦 / 断开连接 / 清空：把所有还按着的音松掉（不改乐句，只结束发声） */
  releaseAll(now: number): void {
    if (this.group && now - this.group.lastNoteAt > FREE_DETECT.STRUM_STEP_MS) this.flushGroup(now);
    for (const note of this.phys.values()) note.off = Math.max(now, note.t + 1);
    for (const note of this.sustained.values()) note.off = Math.max(now, note.t + 1);
    this.phys.clear();
    this.sustained.clear();
    this.pedal = false;
    this.lastEventAt = now;
  }

  /** 定时驱动：结算 attack 组、收乐句、检查稳定并发出回调 */
  tick(now: number): void {
    if (this.group && now - this.group.lastNoteAt >= FREE_DETECT.STRUM_STEP_MS) {
      this.flushGroup(now);
    }
    if (this.buffer.length > 0 && !this.group) {
      if (this.soundingCount() === 0 && now - this.lastEventAt >= this.timing.silenceMs) {
        this.closePhrase(now);
      } else if (now - this.lastOnsetAt >= FREE_DETECT.CLOSE_IDLE_MS) {
        this.closePhrase(now);
      }
    }
    this.pump(now);
    if (this.buffer.length === 0 && this.fallbackEligible && !this.fallbackHintEmitted &&
        this.recentAttacks.length >= 3 && now - this.lastEventAt >= FREE_DETECT.FALLBACK_RESET_MS) {
      this.emitFallbackHint(now);
    }
  }

  /** 模式切换 / 换曲时彻底重置（不发 onLive(null)，由 app 自己清显示） */
  reset(now = 0): void {
    this.buffer = [];
    this.group = null;
    this.phys.clear();
    this.sustained.clear();
    this.pedal = false;
    this.fitCache.clear();
    this.sigCache.clear();
    this.activeId = 0;
    this.live = null;
    this.liveSig = '';
    this.emittedLiveSig = '';
    this.stableDoneSig = '';
    this.stableEmittedSig = '';
    this.lastOnsetAt = now;
    this.lastEventAt = now;
    this.history = [];
    this.recentAttacks = [];
    this.fallbackHintEmitted = false;
    this.fallbackEligible = true;
    this.pcHist = new Float64Array(12);
    this.key = null;
  }

  /* ------------------------------ 内部分段 ------------------------------ */

  private flushGroup(now: number): void {
    const g = this.group;
    if (!g) return;
    this.group = null;
    const maxT = g.notes.reduce((m, n) => Math.max(m, n.t), g.t);
    this.buffer.push({ t: g.t, spanMs: Math.max(0, maxT - g.t), notes: g.notes });
    this.replan(now);
  }

  /** 在新组到来后重算分段：前缀段结算出队，剩最后一段作为当前段 */
  private replan(now: number): void {
    if (this.buffer.length === 0) return;
    // 极端兜底：一整段一直不出切点（超长旋律 / 死循环重复）时，把前半截强制结算
    while (this.buffer.length > FREE_DETECT.MAX_GROUPS) {
      const cut = Math.floor(FREE_DETECT.MAX_GROUPS / 2);
      const id = this.activeId > 0 ? this.activeId : this.nextId++;
      const done = this.evaluate(0, cut - 1, now, true, id);
      const notes = this.lastEvaluatedNotes ?? [];
      this.buffer = this.buffer.slice(cut);
      this.fitCache.clear();
      this.sigCache.clear();
      this.activeId = 0;
      this.finalize(done, notes);
    }
    const ranges = this.solve(now);
    const last = ranges[ranges.length - 1];
    if (last.start > 0) {
      // 前缀段依次结算（第一段沿用当前段 id，若被拆成多段则后续段拿新 id）
      const finalized: { a: FreeAnalysis; notes: FNote[] }[] = [];
      for (let k = 0; k < ranges.length - 1; k++) {
        const r = ranges[k];
        const id = k === 0 && this.activeId > 0 ? this.activeId : this.nextId++;
        const done = this.evaluate(r.start, r.end, now, true, id);
        finalized.push({ a: done, notes: this.lastEvaluatedNotes ?? [] });
      }
      this.buffer = this.buffer.slice(last.start);
      this.fitCache.clear();
      this.sigCache.clear();
      this.activeId = 0; // 当前段换成新的一段
      for (const f of finalized) this.finalize(f.a, f.notes);
    }
    if (this.activeId === 0) {
      // 新的一段开始：稳定判定重新计时
      this.activeId = this.nextId++;
      this.stableDoneSig = '';
      this.stableEmittedSig = '';
    }
    this.pump(now);
  }

  private closePhrase(now: number): void {
    if (this.group) this.flushGroup(now);
    if (this.buffer.length === 0) return;
    const id = this.activeId > 0 ? this.activeId : this.nextId++;
    const done = this.evaluate(0, this.buffer.length - 1, now, true, id);
    // 先给一次 live（closed 版本），再结算
    this.finalize(done, this.lastEvaluatedNotes ?? []);
    this.buffer = [];
    this.fitCache.clear();
    this.sigCache.clear();
    this.activeId = 0;
    this.liveSig = '';
    this.stableDoneSig = '';
    this.stableEmittedSig = '';
  }

  private emitFallbackHint(now: number): void {
    if (!this.fallbackEligible) return;
    const g = this.fallbackGuess(now);
    if (!g) return;
    this.fallbackHintEmitted = true;
    this.hooks.onStable?.(g, this.getHistory());
  }

  private finalize(a: FreeAnalysis, notes: FNote[]): void {
    this.history.push(a);
    if (this.history.length > 8) this.history.shift();
    // 更新调性直方图（每段逐步衰减，老段落影响变淡）
    for (let i = 0; i < 12; i++) this.pcHist[i] *= FREE_DETECT.KEY_DECAY;
    for (const n of notes) {
      this.pcHist[mod12(n.midi)] += noteWeight(n, n.off > 0 ? n.off : n.t + FREE_DETECT.DUR_CAP_MS);
    }
    this.key = estimateKey(this.pcHist);
    this.hooks.onLive?.(a);
    this.hooks.onClosed?.(a, this.getHistory());
  }

  private lastEvaluatedNotes: FNote[] | null = null;

  /**
   * 分段 DP：把 buffer 的 onset 组切成若干连续段，最大化 Σ 拟合分 − CUT_COST × 段数。
   * 段与段之间若相邻组间隔超过当前窗口的 silenceMs 不允许合并（静音就是硬边界）。
   */
  private solve(now: number): { start: number; end: number }[] {
    const n = this.buffer.length;
    const best = new Array<number>(n + 1).fill(-Infinity);
    const prev = new Array<number>(n + 1).fill(0);
    best[0] = 0;
    this.cutCache.clear();
    for (let j = 0; j < n; j++) {
      for (let i = j; i >= 0; i--) {
        if (i < j) {
          // 检查 i..j 内是否有静音断点：间隔超窗口且没有 sustain 重叠才硬切断
          if (this.buffer[i + 1].t - this.buffer[i].t >= this.timing.silenceMs &&
              !this.hasSustainBridge(i, now)) break;
        }
        const fit = this.rangeFit(i, j, now);
        const val = best[i] + fit - (i > 0 ? this.cutCost(i, now) : 0);
        if (val > best[j + 1]) {
          best[j + 1] = val;
          prev[j + 1] = i;
        }
      }
    }
    const ranges: { start: number; end: number }[] = [];
    let end = n;
    while (end > 0) {
      const start = prev[end];
      ranges.push({ start, end: end - 1 });
      end = start;
    }
    ranges.reverse();
    // 错音回正桥接：一段末尾（或下一段开头）是孤立的单音，去掉它后两侧其实是同一个和弦，
    // 说明这个单音是换和弦前误触、随后重弹对时留下的错音；并回一段交给鲁棒打分剔除
    for (let k = 0; k < ranges.length - 1; ) {
      const a = ranges[k];
      const b = ranges[k + 1];
      const gapped = this.buffer[b.start].t - this.buffer[a.end].t >= this.timing.silenceMs;
      let bridge = false;
      if (!gapped && a.end > a.start && this.buffer[a.end].notes.length === 1) {
        const head = this.rangeChordSig(a.start, a.end - 1, now);
        const next = this.rangeChordSig(b.start, b.end, now);
        bridge = head !== '' && head === next;
      }
      if (!bridge && !gapped && b.end > b.start && this.buffer[b.start].notes.length === 1) {
        const tail = this.rangeChordSig(b.start + 1, b.end, now);
        const prev = this.rangeChordSig(a.start, a.end, now);
        bridge = tail !== '' && tail === prev;
      }
      if (bridge) ranges.splice(k, 2, { start: a.start, end: b.end });
      else k++;
    }
    // 相邻两段若识别为同一个和弦（同根音同性质，如 C 与 C/E，或同一和弦反复分解），
    // 且中间没有静音，则并回一段——它们是一次和声事件
    for (let k = 0; k < ranges.length - 1; ) {
      const a = ranges[k];
      const b = ranges[k + 1];
      const gapped = this.buffer[b.start].t - this.buffer[a.end].t >= this.timing.silenceMs;
      if (!gapped && this.rangeChordSig(a.start, a.end, now) !== '' &&
          this.rangeChordSig(a.start, a.end, now) === this.rangeChordSig(b.start, b.end, now)) {
        ranges.splice(k, 2, { start: a.start, end: b.end });
      } else {
        k++;
      }
    }
    return ranges;
  }

  /** 相邻两组是否有发声重叠（含踏板延音），是同一个和声的硬证据 */
  private hasSustainBridge(i: number, now: number): boolean {
    return i >= 0 && i + 1 < this.buffer.length &&
      groupSoundedUntil(this.buffer[i], now) > this.buffer[i + 1].t;
  }

  /** 该段的主和弦签名（rootPc|quality）；不像和弦时返回 '' */
  private rangeChordSig(i: number, j: number, now: number): string {
    const key = `sig:${i}:${j}`;
    let sig = this.sigCache.get(key);
    if (sig === undefined) {
      const groups = this.buffer.slice(i, j + 1);
      const res = scoreEvidence(this.buildEvidence(groups, now), this.evidenceContext());
      sig = res.kind === 'chord' && res.candidates[0] ? `${res.candidates[0].rootPc}|${res.candidates[0].quality}` : '';
      this.sigCache.set(key, sig);
    }
    return sig;
  }

  private sigCache = new Map<string, string>();
  private cutCache = new Map<number, number>();

  /**
   * 切分代价：只有真正的换和弦信号才给常规代价。
   * 低音回落（新起手低于前一组最低音）是换和弦的典型起手；
   * 否则若前缀还在起手（不足 3 个音级）或整体仍拟合成一个和弦，说明是同一和弦在慢慢铺音，
   * 用高代价拦住「低音 + 上部和弦」的假切分（例如 Fmaj9 被拆成 F5 + Am7）。
   */
  private cutCost(i: number, now: number): number {
    const cached = this.cutCache.get(i);
    if (cached !== undefined) return cached;
    let cost: number = FREE_DETECT.CUT_COST;
    // 前后两组发声区间重叠（含踏板延音）→ 物理上同处一个和声；仅低音回落才允许按换和弦切开
    if (groupLowest(this.buffer[i]) >= groupLowest(this.buffer[i - 1]) &&
        this.hasSustainBridge(i - 1, now)) {
      cost = FREE_DETECT.SAME_CHORD_CUT_COST;
    } else if (groupLowest(this.buffer[i]) >= groupLowest(this.buffer[i - 1])) {
      const prefix = this.buffer.slice(0, i + 1);
      const pcs = new Set(prefix.flatMap((g) => g.notes.map((n) => mod12(n.midi))));
      if (pcs.size < 3) {
        cost = FREE_DETECT.SAME_CHORD_CUT_COST;
      } else {
        const res = scoreEvidence(this.buildEvidence(prefix, now), this.evidenceContext());
        if (res.kind === 'chord' && res.candidates[0] && res.candidates[0].total >= CHORD_MIN_TOTAL) {
          cost = FREE_DETECT.SAME_CHORD_CUT_COST;
        }
      }
    }
    this.cutCache.set(i, cost);
    return cost;
  }

  private rangeFit(i: number, j: number, now: number): number {
    const key = `${i}:${j}`;
    const cached = this.fitCache.get(key);
    if (cached !== undefined) return cached;
    const groups = this.buffer.slice(i, j + 1);
    const ev = this.buildEvidence(groups, now);
    const res = scoreEvidence(ev, this.evidenceContext());
    this.fitCache.set(key, res.fit);
    return res.fit;
  }

  private evidenceContext(): EvidenceContext {
    let prev: EvidenceContext['prev'] = null;
    for (let k = this.history.length - 1; k >= 0; k--) {
      const h = this.history[k];
      if (h.kind === 'chord' && !h.unclear && h.rootPc !== undefined && h.quality) {
        // 用该段已识别的音级集合作为「上一和弦」
        const res = this.historyPcs.get(h.segmentId);
        if (res) prev = { rootPc: h.rootPc, pcs: res };
        break;
      }
    }
    return {
      preferSharp: this.key?.preferSharp ?? false,
      keyPcs: this.key?.pcs ?? null,
      prev,
    };
  }

  /** 已完成段被识别时的音级集合（用于下一段的上下文先验） */
  private historyPcs = new Map<number, Set<number>>();

  private buildEvidence(groups: FGroup[], now: number): EvidencePc[] {
    const byPc = new Map<number, EvidencePc>();
    for (const g of groups) {
      const groupPcs = new Set<number>();
      let lastT = g.t;
      for (const n of g.notes) {
        const pc = mod12(n.midi);
        lastT = Math.max(lastT, n.t);
        groupPcs.add(pc);
        const w = noteWeight(n, now);
        const dur = Math.max(0, (n.off > 0 ? n.off : now) - n.t);
        const rec = byPc.get(pc);
        if (rec) {
          rec.weight += w;
          rec.maxDurMs = Math.max(rec.maxDurMs ?? 0, dur);
          if (n.midi < rec.lowestMidi) rec.lowestMidi = n.midi;
        } else {
          byPc.set(pc, { pc, weight: w, lowestMidi: n.midi, maxDurMs: dur });
        }
      }
      // 支撑度按起音组计数：同一组里重复的八度不重复累计；多音同击组说明是刻意按下的和弦音
      for (const pc of groupPcs) {
        const rec = byPc.get(pc)!;
        rec.hits = (rec.hits ?? 0) + 1;
        rec.chordHits = (rec.chordHits ?? 0) + (groupPcs.size >= 2 ? 1 : 0);
        rec.lastAt = Math.max(rec.lastAt ?? -Infinity, lastT);
      }
    }
    return [...byPc.values()];
  }

  private evaluate(i: number, j: number, now: number, closed: boolean, segmentId: number): FreeAnalysis {
    const rawGroups = this.buffer.slice(i, j + 1);
    const rawNotes = rawGroups.flatMap((g) => g.notes);
    const ev = this.buildEvidence(rawGroups, now);
    const ctx = this.evidenceContext();
    let res: AnalyzeResult = analyzeEvidence(ev, {
      ...ctx,
      midis: [...new Set(rawNotes.map((n) => n.midi))].sort((a, b) => a - b),
    });
    // 鲁棒打分识别出独立误触的错音后，把它从型态判定、展示音名与调性统计里排除；
    // 需要重新生成识别文本，否则 notes / subtitle 仍会列出那个错音
    const groups = res.outlierPc === undefined
      ? rawGroups
      : rawGroups.filter((g) => !g.notes.every((n) => mod12(n.midi) === res.outlierPc));
    const notes = groups.flatMap((g) => g.notes);
    if (res.outlierPc !== undefined) {
      res = analyzeEvidence(ev, {
        ...ctx,
        midis: [...new Set(notes.map((n) => n.midi))].sort((a, b) => a - b),
      });
    }
    this.lastEvaluatedNotes = notes;
    const midis = [...new Set(notes.map((n) => n.midi))].sort((a, b) => a - b);
    let det = res.detection!;
    // 单声部逐级走动的音列（音阶 / 旋律）：即使音集碰巧构成某个和弦也不认作和弦
    if (det.kind === 'chord' && !det.unclear && isStepwiseLine(groups)) {
      det = {
        ...det,
        unclear: true,
        title: det.notes.join(' '),
        subtitle: t('catalog.common-chord-matched-pitch', res.pcs.map((pc) => spellPc(pc, !!ctx.preferSharp)).join(' ')),
      };
    }
    const articulation = classifyArticulation(groups, det);
    const a: FreeAnalysis = {
      ...det,
      articulation,
      segmentId,
      closed,
      ...(res.outlierPc !== undefined ? { trimmed: true } : {}),
    };
    // 记录本段的音级集合，供下一段做上下文先验
    if (det.kind === 'chord' && !det.unclear) {
      const pcs = new Set<number>();
      for (const m of midis) pcs.add(mod12(m));
      this.historyPcs.set(segmentId, new Set(res.pcs));
      if (this.historyPcs.size > 16) {
        const firstKey = this.historyPcs.keys().next().value;
        if (firstKey !== undefined) this.historyPcs.delete(firstKey);
      }
      void pcs;
    }
    return a;
  }

  /** 发出 live / stable / closed 回调 */
  private pump(now: number): void {
    if (this.buffer.length === 0) return;
    const id = this.activeId > 0 ? this.activeId : (this.activeId = this.nextId++);
    const direct = this.evaluate(0, this.buffer.length - 1, now, false, id);
    let live = direct;
    const confident = direct.kind === 'chord' && !direct.unclear &&
      (direct.confidence ?? 0) >= CHORD_HINT_CONFIDENCE && direct.articulation !== 'melody';
    // 当前段还凑不出可靠和弦、且不是旋律/音阶时，才用最近几次 attack 做低置信度兜底
    const melodic = direct.articulation === 'melody' || isStepwiseLine(this.buffer);
    if (!confident && !melodic) {
      live = this.fallbackGuess(now) ?? direct;
    }
    this.live = live;
    const sig = this.signature(live);
    this.liveSig = sig;
    if (sig !== this.emittedLiveSig) {
      this.emittedLiveSig = sig;
      this.hooks.onLive?.(live);
    }
    const pcs = new Set(this.buffer.flatMap((g) => g.notes.map((n) => mod12(n.midi))));
    // 无论够不够音级都要推进稳定计时，避免定时 deadline 卡在同一个时刻；
    // 兜底提示只在乐句真正静音收尾时给一次，避免弹一个音就刷一次「猜」
    if (now - this.lastOnsetAt >= this.timing.stableHintMs && this.stableDoneSig !== sig) {
      this.stableDoneSig = sig;
      // 剔除过错音的结果不抢稳定提示，等乐句静音收尾（onClosed）再正式给出，避免旋律前缀或短暂误触抢答
      if (!live.trimmed && pcs.size >= this.timing.minHintPcs && isGuessable(live) && this.stableEmittedSig !== sig) {
        this.stableEmittedSig = sig;
        this.fallbackEligible = false;
        this.hooks.onStable?.(live, this.getHistory());
      }
    }
  }

  private signature(a: FreeAnalysis): string {
    return `${a.segmentId}|${a.closed ? 1 : 0}|${a.kind}|${a.title}|${a.unclear ? 1 : 0}|${a.articulation}|${a.notes.length}`;
  }
}