/**
 * 和弦 Voicing 引擎：
 * 1. 根据根音 + 性质生成左手支撑声部（C2–G3）与右手色彩声部（G3–E5）音程堆叠；
 * 2. 平滑声部连接（Smooth Voice Leading）：在与上一和弦右手平均音高距离最短的转位中做选择。
 */
import { intervalLabel, midiToName, mod12, nameToPc, spellChordTone } from './theory';
import type { Meter, RhythmPattern } from './rhythm';
import { chordToneDegree, CHORD_QUALITIES, QUALITY_RH } from './chordCatalog';
import type { ChordDynamics } from './dynamics';

// quality 音程、符号后缀、色彩族与难度档统一由 chordCatalog.ts 声明。
// 此处再导出保持 voicing.ts 既有公共 API 不变，避免下游引用改动。
export {
  QUALITY_RH,
  QUALITY_LABEL,
  DIFFICULTY_ORDER,
  DIFFICULTY_LABEL,
  DIFFICULTY_TIERS,
  QUALITY_CATALOG,
  CHORD_QUALITIES,
  COLOR_FAMILIES,
  ALL_QUALITY_IDS,
  QUALITY_IDS_BY_FAMILY,
  getQualityMeta,
  familyOfQuality,
  getColorFamily,
  qualitiesForFilter,
} from './chordCatalog';
export type {
  DifficultyTier,
  ColorFamilyId,
  ColorFilterId,
  ChordQualityMeta,
  ChordColorFamily,
} from './chordCatalog';

// 九/十一/十三和弦采用爵士无根音色彩排列：左手已承担根音（及五音），
// 右手省去重复根音，避免与左手支撑声部撞音；各 quality 的具体音程见 chordCatalog.ts。
// 例外：斜杠和弦的低音不是根音时，左手不再提供根音，右手必须补回根音，
// 否则实际音响会落到斜杠低音上，听起来变成另一个和弦。

/**
 * 钢琴教学指法（按物理音高升序分配，转位安全）：
 * - 右手统一由 planRightHand 规划：先按"单手五指 / 八度把位"切分把位，
 *   再在每个把位内按三原则（力量优先 / 拇指避黑键 / 跨度可达）枚举代价最低的指号；
 *   任何音数都走同一条路径，不再按 n 套模板，也不会在同一把位里重复指号；
 * - 左手以低音 5 指支撑；有上方五音时用 1 指，纯/减/增五度由和弦品质决定；
 * - hintKey 指向解释每条指法理由的词条键，新手看到跳号也能理解，不必猜是不是系统漏标。
 */
export interface Fingering {
  lh: number[]; // 与 ResolvedChord.lh 一一对应（5=小指低音，1=拇指上方五音）
  rh: number[]; // 与 ResolvedChord.rh 一一对应（同一把位内严格递增，绝不重复）
  /** 右手把位序号（与 rh 一一对应，0 起）；相邻两音序号不同即表示此处换把 */
  rhPositions: number[];
  hintKey?: string; // 新手向的选指理由 / 换把提示的符号键（可选）
}

interface FingerPlan {
  rh: number[];
  positions: number[];
  hintKey: string;
}

/** 单手可同时按住的音数上限（五指） */
export const RH_MAX_NOTES = 5;
/** 单把位可覆盖的跨度上限（八度） */
export const RH_MAX_SPAN = 12;

const BLACK_PCS = new Set([1, 3, 6, 8, 10]);

/**
 * 同一把位内相邻两指可跨越的半音数：[舒适下限, 舒适上限, 极限上限]。
 * 低于下限 = 手指张得过开（该换更近的指）；高于上限 = 在硬撑（该换指或换把）。
 */
const FINGER_REACH: Record<string, [number, number, number]> = {
  '1-2': [1, 2, 5],
  '1-3': [3, 5, 8],
  '1-4': [5, 10, 11],
  '1-5': [7, 12, 12],
  '2-3': [1, 3, 4],
  '2-4': [3, 6, 7],
  '2-5': [5, 9, 10],
  '3-4': [1, 3, 4],
  '3-5': [3, 7, 8],
  '4-5': [1, 3, 4],
};

/** 代价权重：超出极限 > 跨度硬撑 > 手指过开 > 4 指上场 > 拇指压黑键（后者近乎硬约束） */
const OVER_LIMIT_COST = 100;
const STRETCH_COST = 2;
const WASTE_COST = 1;
const FOURTH_FINGER_COST = 3;
const THUMB_ON_BLACK_COST = 50;
/** 并列时的偏好：少跳指、总指号更小（手型更松弛） */
const SKIP_TIEBREAK = 0.05;
const SUM_TIEBREAK = 0.01;

const COMBO_CACHE = new Map<number, number[][]>();

/** 从 1~5 中取 n 个严格递增指号的所有组合：同一把位内指号必然不重复 */
function fingerCombos(n: number): number[][] {
  const cached = COMBO_CACHE.get(n);
  if (cached) return cached;
  const out: number[][] = [];
  const cur: number[] = [];
  const walk = (start: number): void => {
    if (cur.length === n) {
      out.push([...cur]);
      return;
    }
    for (let finger = start; finger <= 5; finger++) {
      cur.push(finger);
      walk(finger + 1);
      cur.pop();
    }
  };
  walk(1);
  COMBO_CACHE.set(n, out);
  return out;
}

/**
 * 单个把位内的指号：在所有严格递增的指号组合里挑代价最低的一个。
 * 三原则全部落在代价函数里，而不是散落的 if 分支——任何音数都走同一条路径：
 *
 * 1) 力量优先：4 指（无名指）独立发力最弱，能被 3 指或 5 指替代时主动跳过——
 *    所以三度链的 1-3-5、紧凑七和弦的 1-2-3-5 都是标准指法，不是"漏了 4 指"；
 * 2) 拇指落白键：拇指不主动压黑键（黑键上滑易滑脱且音色发闷），
 *    最低音为黑键时优先用 2 指起手并把 1 指留给后面的白键；
 * 3) 跨度可达：相邻两指按 FINGER_REACH 判定舒适 / 硬撑 / 不可达，
 *    超出极限的组合被重罚但不否决——极端排列仍能给出唯一的最优解。
 */
function fingersForPosition(notes: number[]): number[] {
  const n = notes.length;
  if (n <= 1) return [1];
  const lowestBlack = BLACK_PCS.has(mod12(notes[0]));
  let best: number[] = fingerCombos(n)[0];
  let bestCost = Infinity;
  for (const fingers of fingerCombos(n)) {
    let cost = 0;
    for (let i = 1; i < n; i++) {
      const [min, max, limit] = FINGER_REACH[`${fingers[i - 1]}-${fingers[i]}`];
      const gap = notes[i] - notes[i - 1];
      if (gap > limit) cost += (gap - limit) * OVER_LIMIT_COST;
      else if (gap > max) cost += (gap - max) * STRETCH_COST;
      else if (gap < min) cost += (min - gap) * WASTE_COST;
    }
    if (fingers.includes(4)) cost += FOURTH_FINGER_COST;
    if (lowestBlack && fingers[0] === 1) cost += THUMB_ON_BLACK_COST;
    for (let i = 1; i < n; i++) cost += (fingers[i] - fingers[i - 1] - 1) * SKIP_TIEBREAK;
    cost += fingers.reduce((sum, finger) => sum + finger, 0) * SUM_TIEBREAK;
    if (cost < bestCost) {
      bestCost = cost;
      best = fingers;
    }
  }
  return best;
}

/**
 * 把位切分：超过五指或超过八度时在最大音程处换把（两侧各自更紧凑，手移动最短），
 * 递归到每个把位都落在单手可按范围内为止。
 */
function splitPositions(notes: number[]): number[][] {
  const n = notes.length;
  if (n <= RH_MAX_NOTES && notes[n - 1] - notes[0] <= RH_MAX_SPAN) return [notes];
  let split = 1;
  let widest = -1;
  for (let i = 1; i < n; i++) {
    const gap = notes[i] - notes[i - 1];
    if (gap > widest) {
      widest = gap;
      split = i;
    }
  }
  return [...splitPositions(notes.slice(0, split)), ...splitPositions(notes.slice(split))];
}

/** 选指理由：与指号结果一一对应，避免"看到跳号就以为系统漏标" */
function hintFor(notes: number[], groups: number[][], rh: number[]): string {
  if (notes.length === 1) return 'app.note-whatever-finger';
  if (groups.length > 1) {
    return 'app.beyond-one-hand-play';
  }
  if (BLACK_PCS.has(mod12(notes[0])) && rh[0] === 2) {
    return 'app.lowest-note-is-black';
  }
  if (rh.includes(4)) return 'app.span-needs-finger';
  return 'app.natural-hand-shape-finger';
}

/** 右手指法规划：把位切分 + 把位内选指，输出指号、把位序号与选指理由 */
function planRightHand(notes: number[]): FingerPlan {
  if (notes.length === 0) return { rh: [], positions: [], hintKey: '' };
  // 排序只用于规划；结果必须按原始下标回填，保证指号与 ResolvedChord.rh 一一对应
  const order = notes.map((_, i) => i).sort((a, b) => notes[a] - notes[b]);
  const sorted = order.map((i) => notes[i]);
  const groups = splitPositions(sorted);
  const rh = new Array<number>(notes.length);
  const positions = new Array<number>(notes.length);
  const sortedFingers: number[] = [];
  let cursor = 0;
  groups.forEach((group, index) => {
    const fingers = fingersForPosition(group);
    sortedFingers.push(...fingers);
    fingers.forEach((finger) => {
      rh[order[cursor]] = finger;
      positions[order[cursor]] = index;
      cursor++;
    });
  });
  return { rh, positions, hintKey: hintFor(sorted, groups, sortedFingers) };
}

/** 左手：小指托住低音，拇指负责上方的五音（根音在下方时同理） */
function leftHandFingers(lh: number[]): number[] {
  return lh.map((_, i) => (i === 0 ? 5 : 1));
}

/** 由已解析和弦计算指法（右手把位与左手支撑共用同一条规划路径） */
export function fingeringFor(ch: ResolvedChord): Fingering {
  const plan = planRightHand(ch.rh);
  return {
    lh: leftHandFingers(ch.lh),
    rh: plan.rh,
    rhPositions: plan.positions,
    hintKey: plan.hintKey,
  };
}

/**
 * 指型标签的形状片段（左手 / 右手指号串，换把处用 ↷ 断开）。
 * 教学指型标签与指法行都从这里取形状，不再各自拼字符串或各自判断换把。
 */
export function fingeringShape(f: Fingering): { lh: string; rh: string } {
  const rh = f.rh
    .map((finger, i) =>
      i > 0 && f.rhPositions[i] !== f.rhPositions[i - 1] ? `↷${finger}` : String(finger)
    )
    .join('');
  return { lh: f.lh.join(''), rh };
}

/**
 * 任意音集合的左右手规划（供 MIDI 跟弹使用）。
 *
 * 内置和弦走 fingeringFor()（按和弦库的声部规则拆分左右手）；
 * 跟弹的是用户自己的编曲，左右手由实际音高决定，所以这里只接收两组音高，
 * 不做和弦假设。右手复用 planRightHand；左手按音高镜像后再取指，
 * 使「低音 5 指、高音 1 指」与右手同一套代价函数，而不是写死的模板。
 */
export interface NoteFingering {
  /** 与传入 lh 一一对应 */
  lh: number[];
  /** 与传入 rh 一一对应 */
  rh: number[];
  rhPositions: number[];
  hintKey: string;
}

/** 左手：把音高取镜像（-midi）后倒序成升序，复用右手规划器；
 *  镜像后「最小音」正好是真实音高里的最高音，于是指号顺序自然变成 5→1 */
function planLeftHand(notes: number[]): { lh: number[]; hintKey: string } {
  if (notes.length === 0) return { lh: [], hintKey: '' };
  const mirrored = notes.map((m) => -m).reverse();
  const plan = planRightHand(mirrored);
  return { lh: plan.rh.slice().reverse(), hintKey: plan.hintKey };
}

/** 由两组实际音高计算指法；空手时返回空数组 */
export function planFingering(lhNotes: number[], rhNotes: number[]): NoteFingering {
  const rhPlan = planRightHand(rhNotes);
  const lhPlan = planLeftHand(lhNotes);
  return {
    lh: lhPlan.lh,
    rh: rhPlan.rh,
    rhPositions: rhPlan.positions,
    hintKey: rhPlan.hintKey || lhPlan.hintKey,
  };
}

export const RH_LOW = 55; // G3
export const RH_HIGH = 76; // E5
const LH_LOW = 36; // C2
const LH_HIGH = 55; // G3

/**
 * 声部生成区间：61 键（C2–C7）为基准，其余规格按各自键盘物理音域收窄。
 * 指法算法本身不区分键盘尺寸，只读这里的边界参数。
 */
export interface VoicingRange {
  lhLow: number;
  lhHigh: number;
  /** 右手可用下界；缺省 = RH_LOW（61 键基准） */
  rhLow?: number;
  /** 右手可用上界；缺省 = RH_HIGH（61 键基准） */
  rhHigh?: number;
  /** 窄键盘可关闭左手五音，把整个八度让给右手 */
  lhFifth?: boolean;
  /** 25 键专用：右手改用三音骨架，避免延伸排列越出键盘 */
  compact?: boolean;
  /** 左右手最低音的最小间距；25 键单音低音可收紧到全音 */
  handGap?: number;
}

/** 61 键基准（C2–C7）：左手 C2–G3，右手 G3–E5；88 键同样沿用 */
export const RANGE_61: VoicingRange = {
  lhLow: LH_LOW,
  lhHigh: LH_HIGH,
  rhLow: RH_LOW,
  rhHigh: RH_HIGH,
};
/** 49 键（C2–C6）：完整覆盖基准音域，无需压缩 */
export const RANGE_49: VoicingRange = RANGE_61;
export const DEFAULT_RANGE: VoicingRange = RANGE_61;

/** 37 键（C3–C6）：左手整体上移八度；实际高音上限由 buildLh 再收一道，给右手留把位 */
export const RANGE_37: VoicingRange = { lhLow: 48, lhHigh: 66, rhLow: RH_LOW, rhHigh: RH_HIGH };

/** 25 键（C3–C5）：只留左手根音，右手窗口收到 C5，避免高音落到键区之外 */
export const RANGE_25: VoicingRange = {
  lhLow: 48,
  lhHigh: 59,
  rhLow: 56,
  rhHigh: 72,
  lhFifth: false,
  compact: true,
  handGap: 2,
};

const rhLowOf = (range: VoicingRange): number => range.rhLow ?? RH_LOW;
const rhHighOf = (range: VoicingRange): number => range.rhHigh ?? RH_HIGH;
const handGapOf = (range: VoicingRange): number => range.handGap ?? 3;

export interface BuiltChord {
  rootPc: number;
  quality: string;
  lh: number[]; // 左手 MIDI（根音或根音 + 五音）
  rhOffsets: number[]; // 右手音程堆叠（相对根音半音）
  /** 斜杠低音音级；仅显式指定转位低音时存在，用于右手避撞 */
  bassPc?: number;
}

/** 左手五音必须服从品质：减五 / 增五不可再叠自然五音；四度与 alt 核心排列不叠五音 */
function leftHandFifth(quality: string): number | null {
  const meta = CHORD_QUALITIES[quality];
  const source = meta.detectIntervals ?? meta.intervals;
  const fifth = source.find((o) => o === 6 || o === 7 || o === 8);
  if (fifth !== undefined) return fifth;
  // 四度叠置与 So What 没有自然五音可叠（判断按 quality 精确匹配：
  // 族已重构为六族，四度与开放类并入 sus，不能再按族 id 判断）
  if (quality === 'quartal' || quality === 'soWhat') return null;
  // 声明了完整识别音级的品质：其练习排列已按该定义发声，不额外叠左手五音
  if (meta.detectIntervals) return null;
  // 变化延伸常把自然五音省略在右手之外；未明确变化五音时仍可作左手开放支撑。
  return 7;
}

/**
 * 左手支撑声部：原位使用低音 + 品质对应的五音（音域不足则单音）；
 * 斜杠低音只弹单音，避免在低音上方机械叠纯五度而引入和弦外音。
 */
function buildLh(
  rootPc: number,
  bassPc: number | undefined,
  range: VoicingRange,
  fifthOffset: number | null
): number[] {
  const bass = bassPc ?? rootPc;
  // 左手上限必须给右手留出一个完整把位：右手最低音要高于左手最高音小三度，
  // 且右手把位跨度不超过八度；但至少容纳一个八度的 12 个根音，
  // 否则窄视图里的高位根音会被折到键盘下界之外。
  const roomForRh = rhHighOf(range) - RH_MAX_SPAN - handGapOf(range);
  const lhHigh = Math.max(range.lhLow + 11, Math.min(range.lhHigh, roomForRh));
  // 左手根音锚定在 range.lhLow 起的固定八度内，保证低音线随根音级进单调连续。
  // 旧版在 l < 44 时额外抬八度：44 是 Ab2 而非 E2（40），使 C~G 整段上移、
  // Ab 以上不动，跨 G/Ab 的下行会突然跳高 11 个半音，低音线倒挂并顶高右手防撞线。
  let l = range.lhLow + mod12(bass - range.lhLow);
  if (l > lhHigh) l -= 12;
  const slashBass = bassPc !== undefined && bassPc !== rootPc;
  // 25 键只弹根音：五音放进右手窗口会顶掉高音，窄键盘优先让右手成形
  if (range.lhFifth === false || slashBass || fifthOffset === null) return [l];
  // 五音优先放在根音上方；超出左手上限时改为下方四度，
  // 既保持伴奏厚度不忽单忽双，也不把右手防撞线顶高
  if (l + fifthOffset <= lhHigh) return [l, l + fifthOffset];
  const below = l - (12 - fifthOffset);
  return below >= range.lhLow ? [below, l] : [l];
}

/**
 * 右手可弹性收敛：单手最多同时按住 RH_MAX_NOTES 个音（判定要求所有目标音同时在场）。
 * 超出时按优先级去掉左手已经承担的音——根音 → 五音 → 其它左手音——和声不变；
 * 仍超出再去掉最靠中间的内音，保留低音与最高音的轮廓。
 * buildChord 与 resolveVariant 共用这一条规则，新增品质不必再逐个手工裁剪。
 */
function fitRightHand(
  offsets: number[],
  lh: number[],
  rootPc: number,
  fifthOffset: number | null
): number[] {
  const sorted = [...offsets].sort((a, b) => a - b);
  if (sorted.length <= RH_MAX_NOTES) return sorted;
  const lhPcs = new Set(lh.map(mod12));
  const covered = (o: number): boolean => lhPcs.has(mod12(rootPc + o));
  const droppable: Array<(o: number) => boolean> = [
    (o) => covered(o) && mod12(o) === 0,
    (o) => covered(o) && fifthOffset !== null && mod12(o) === mod12(fifthOffset),
    (o) => covered(o),
  ];
  let out = sorted;
  // 逐个剔除：每删一个都重新检查，保证既不超过五指，也不会把和弦削成空壳
  for (const isDroppable of droppable) {
    while (out.length > RH_MAX_NOTES) {
      const index = out.findIndex(isDroppable);
      if (index < 0) break;
      out = out.filter((_, i) => i !== index);
    }
  }
  while (out.length > RH_MAX_NOTES) {
    const mid = Math.floor((out.length - 1) / 2);
    out = out.filter((_, i) => i !== mid);
  }
  return out;
}

/**
 * 25 键专用紧凑骨架：左手根音已定色彩与低音，右手只留三音/七音/九音（无七音时三音 + 五音）。
 * 与手型变换训练里的「骨架」同源，避免在小键盘上硬塞完整延伸排列而越出 C5。
 */
function compactOffsets(quality: string, baseOffsets: number[]): number[] {
  const meta = CHORD_QUALITIES[quality];
  if (!meta) return baseOffsets;
  const third = meta.intervals.find((o) => o === 3 || o === 4 || o === 5);
  const seventh = meta.intervals.find((o) => o === 10 || o === 11);
  const ninth = meta.intervals.find((o) => o === 13 || o === 14 || o === 15);
  const fifth = meta.intervals.find((o) => o === 7);
  const shell = seventh
    ? [third, seventh, ninth].filter((o) => o !== undefined)
    : [third, fifth].filter((o) => o !== undefined);
  return shell.length >= 2 ? shell : baseOffsets;
}

/** 构建一个和弦的基础把位（右手尚未做声部连接） */
export function buildChord(
  rootPc: number,
  quality: string,
  bassPc?: number,
  range: VoicingRange = DEFAULT_RANGE
): BuiltChord {
  const baseOffsets = QUALITY_RH[quality];
  if (!baseOffsets) throw new Error(`未知和弦性质：${quality}`);
  const fifth = leftHandFifth(quality);
  const lh = buildLh(rootPc, bassPc, range, fifth);
  const needsRoot =
    bassPc !== undefined && bassPc !== rootPc && !baseOffsets.includes(0);
  // 紧凑规格先换成骨架，再加回斜杠和弦必需的根音；完整规格沿用品质定义
  const shaped = range.compact ? compactOffsets(quality, baseOffsets) : baseOffsets;
  const declared = needsRoot ? [0, ...shaped] : shaped;
  const rhOffsets = fitRightHand(declared, lh, rootPc, fifth);
  return { rootPc, quality, lh, rhOffsets, ...(bassPc !== undefined ? { bassPc } : {}) };
}

function avg(a: number[]): number {
  return a.reduce((s, v) => s + v, 0) / a.length;
}

/** 排序后逐位配对的最小绝对距离和 */
function matchCost(notes: number[], prev: number[]): number {
  const a = [...notes].sort((x, y) => x - y);
  const b = [...prev].sort((x, y) => x - y);
  const n = Math.min(a.length, b.length);
  let cost = Math.abs(a.length - b.length) * 6;
  for (let i = 0; i < n; i++) cost += Math.abs(a[i] - b[i]);
  return cost;
}

/**
 * 平滑声部连接：枚举所有转位旋转 × 合法八度位置，
 * 选择与上一和弦右手距离（音程移动总量）最小的排列。
 * 单手可弹优先：跨度落在 RH_MAX_SPAN 内的排列才算候选，
 * 实在没有才退而求其次取跨度最小者（绝不为了顺滑而给出按不住的把位）。
 * 右手窗口由键盘规格档案给出：61 键基准，25 键收到 C5。
 */
export function voiceLead(
  chord: BuiltChord,
  prevRh: number[] | null,
  range: VoicingRange = DEFAULT_RANGE
): number[] {
  const sorted = [...chord.rhOffsets].sort((a, b) => a - b);
  const rhLow = rhLowOf(range);
  const rhHigh = rhHighOf(range);
  const handGap = handGapOf(range);
  const lhHigh = Math.max(...chord.lh);
  // 低音保护：右手最低音至少高于左手最高音一个小三度；
  // 有斜杠低音时再排除与其构成小二度/大二度（含八度等价）的撞音。
  const clashesWithBass = (note: number): boolean => {
    if (chord.bassPc === undefined) return false;
    const d = mod12(note - chord.bassPc);
    return d === 1 || d === 2 || d === 10 || d === 11;
  };
  const safe = (notes: number[]): boolean =>
    notes[0] >= lhHigh + handGap && !clashesWithBass(notes[0]);
  let best: number[] | null = null;
  let bestCost = Infinity;
  let widest: number[] | null = null;
  let widestSpan = Infinity;
  let widestCost = Infinity;
  for (let r = 0; r < sorted.length; r++) {
    const rot = sorted
      .map((v) => mod12(v - sorted[r]))
      .sort((a, b) => a - b);
    const span = rot[rot.length - 1];
    // 转位后最低音音级 = 根音 + 原始堆叠中作为新低音的音程（保证音级集合不变）
    const lowPc = mod12(chord.rootPc + sorted[r]);
    let low = rhLow + mod12(lowPc - rhLow);
    for (; low + span <= rhHigh; low += 12) {
      const notes = rot.map((o) => low + o);
      if (!safe(notes)) continue;
      const cost = prevRh ? matchCost(notes, prevRh) : Math.abs(avg(notes) - 63);
      if (span <= RH_MAX_SPAN) {
        if (cost < bestCost) {
          bestCost = cost;
          best = notes;
        }
      } else if (span < widestSpan || (span === widestSpan && cost < widestCost)) {
        widestSpan = span;
        widestCost = cost;
        widest = notes;
      }
    }
  }
  if (!best) best = widest;
  if (best) {
    // 任何候选（含"跨度最小"的退化候选）都不得越出键盘上界
    for (let i = 0; i < 8 && best[best.length - 1] > rhHigh; i++) best = best.map((n) => n - 12);
  }
  if (!best) {
    // 兜底：极端音域下仍需守住低音保护，宁可略超右手舒适上界也不与左手叠手
    const base = rhLow + mod12(chord.rootPc - rhLow);
    let low = base;
    // 撞音判定只看音级：斜杠低音与根音相差半音/全音时任何八度都会撞。
    // 这里必须限次，否则极端组合会在兜底分支死循环（曾卡住 npm run dist）。
    for (let i = 0; i < 8 && (low < lhHigh + handGap || clashesWithBass(low)); i++) low += 12;
    // 兜底也必须落在键盘窗口内：撞音无解时宁可压低八度，也不能落到视图之外
    const highest = low + sorted[sorted.length - 1];
    if (highest > rhHigh) low -= Math.ceil((highest - rhHigh) / 12) * 12;
    best = sorted.map((o) => low + o);
  }
  if (best && range.compact) {
    // 25 键极端斜杠和弦：撞音无解才会走到这里，再删最靠中间的内音把跨度压回把位内
    while (best.length >= 2 && best[best.length - 1] - best[0] > RH_MAX_SPAN) {
      if (best.length > 2) {
        const mid = Math.floor((best.length - 1) / 2);
        best = best.filter((_, i) => i !== mid);
      } else if (best[0] + 12 <= rhHigh) {
        best = [best[0] + 12, best[1]]; // 两音跨度过宽：低音升八度，音级不变
      } else break;
    }
  }
  return best;
}

export interface ResolvedChord {
  spec: ChordSpec;
  lh: number[];
  rh: number[];
  all: number[];
  noteNames: string[];
  intervals: string[];
}

export interface ChordSpec {
  symbol: string;
  roman: string;
  root: string;
  quality: string;
  /** 每个和弦独立拍号，支持同一进行内换拍 */
  meter: Meter;
  /** 当前和弦持续拍数（按拍号分母计） */
  beats: number;
  /** 当前和弦的节奏型 */
  rhythm: RhythmPattern;
  bass?: string;
  /** 记谱力度标注；独立于 symbol / roman，不参与判定 */
  dynamics?: ChordDynamics;
}

/** 发声事实 → 音名与度数：变化音、减七与延伸音均按 quality 的语义拼写 */
function resolvedLabels(
  lh: number[],
  rh: number[],
  spec: ChordSpec
): Pick<ResolvedChord, 'noteNames' | 'intervals'> {
  const rootPc = nameToPc(spec.root);
  const bassRoot = spec.bass ?? spec.root;
  const fifth = leftHandFifth(spec.quality);
  const fifthDegree = fifth === 6 ? 'b5' : fifth === 8 ? '#5' : '5';
  const lhDegrees = lh.map((_, i) => (i === 0 ? '1' : spec.bass ? '5' : fifthDegree));
  const lhNames = lh.map((m, i) => spellChordTone(m, bassRoot, lhDegrees[i]));
  const lhIntervals = spec.bass
    ? lh.map((m) => intervalLabel(mod12(m - rootPc)))
    : lhDegrees;
  const rhDegrees = rh.map(
    (m) => chordToneDegree(spec.quality, mod12(m - rootPc)) ?? intervalLabel(mod12(m - rootPc))
  );
  const rhNames = rh.map((m, i) => {
    const degree = chordToneDegree(spec.quality, mod12(m - rootPc));
    // 键位标注透传品质：小调和弦的 Bb / Eb 不会被 preferSharpRoot 误拼成 A# / D#
    return degree ? spellChordTone(m, spec.root, degree) : midiToName(m, spec.root, spec.quality);
  });
  return {
    noteNames: [...lhNames, ...rhNames],
    intervals: [...lhIntervals, ...rhDegrees],
  };
}

/** 由和弦说明（可含转位低音）解析出一个已解析和弦（右手默认排列） */
export function resolveChord(
  spec: ChordSpec,
  prevRh: number[] | null,
  range: VoicingRange = DEFAULT_RANGE
): ResolvedChord {
  const rootPc = nameToPc(spec.root);
  const bassPc = spec.bass ? nameToPc(spec.bass) : undefined;
  const chord = buildChord(rootPc, spec.quality, bassPc, range);
  const rh = voiceLead(chord, prevRh, range);
  const all = [...chord.lh, ...rh];
  return {
    spec,
    lh: chord.lh,
    rh,
    all,
    ...resolvedLabels(chord.lh, rh, spec),
  };
}

// ---------- 手型变换训练（同一和弦 · 多排列扫描） ----------

/** 一种 voicing 排列变体（右手音级堆叠，相对根音半音，升序） */
export interface VoicingVariant {
  id: string;
  /** 手型名的符号键（见 i18n/keys.ts VOICING_VARIANT_KEY） */
  labelKey: string;
  rhOffsets: number[];
}

/**
 * 枚举同一和弦的多种手型排列（去重后 ≤5 种，顺序 = 训练扫描顺序）：
 * - 密集：全部音八度折返压进一个八度内；
 * - 开放：密集排列第二高音降八度（drop-2，爵士/R&B 标准伴奏手型）；
 * - 骨架：右手三音 + 七音（+ 九音），左手只留根音，形成 1–3–7 壳和弦；
 *   无七音的三和弦/挂留退化为 三音(或四音) + 五音；
 * - 无根：密集排列去掉根音（仅四音以上和弦，低于此与骨架重复）；
 * - 转位1：密集排列最低音升八度（建立"同和弦换低音"的对比）。
 */
export function genVoicings(quality: string): VoicingVariant[] {
  const base = QUALITY_RH[quality];
  if (!base) return [];
  const out: VoicingVariant[] = [];
  const rejected: VoicingVariant[] = [];
  const push = (id: string, labelKey: string, offs: number[]) => {
    const o = [...offs].sort((a, b) => a - b);
    if (o.length < 2) return;
    const key = o.join(',');
    // 音级集相同视为同一手型
    if (out.some((v) => v.rhOffsets.join(',') === key)) return;
    if (rejected.some((v) => v.rhOffsets.join(',') === key)) return;
    // 单手可弹：跨度不超过八度（按不住的手型不进入训练扫描）；
    // 音数由 resolveVariant 按左手已发声的音收敛到五指以内，这里不重复裁剪
    const playable = o[o.length - 1] - o[0] <= RH_MAX_SPAN;
    (playable ? out : rejected).push({ id, labelKey, rhOffsets: o });
  };
  // 密集：八度折返（offsets mod 12 去重排序，13 和弦等超宽堆叠也能压进一个八度）
  const foldSorted = [...new Set(base.map((o) => mod12(o)))].sort((a, b) => a - b);
  push('close', 'app.close', foldSorted);
  // 开放 drop-2：密集第二高音降八度
  if (foldSorted.length >= 3) {
    const d2 = [
      ...foldSorted.slice(0, -2),
      foldSorted[foldSorted.length - 2] - 12,
      foldSorted[foldSorted.length - 1],
    ];
    push('drop2', 'app.drop', d2);
  }
  // 骨架 shell：3/4 音 + 7 音（+9 音）；无七音时 3/4 音 + 5 音
  {
    const third = base.find((o) => o === 3 || o === 4 || o === 5); // 三音或挂留四音
    const seventh = base.find((o) => o === 10 || o === 11);
    const ninth = base.find((o) => o === 13 || o === 14 || o === 15);
    const fifth = base.find((o) => o === 7);
    const shell = seventh
      ? [third, seventh, ninth].filter((x) => x !== undefined)
      : [third, fifth].filter((x) => x !== undefined);
    push('shell', 'app.shell', shell);
  }
  // 无根：去掉根音（四音以上才与骨架不重复）
  if (base.length >= 4) {
    push('rootless', 'app.rootless', base.filter((o) => o !== 0));
  }
  // 转位1：密集最低音升八度（其余音不动，rhOffsets 保持相对根音语义）
  if (foldSorted.length >= 3) {
    push('inv1', 'app.inversion', [...foldSorted.slice(1), foldSorted[0] + 12]);
  }
  if (out.length === 0 && rejected.length > 0) {
    // 兜底：至少给出一个手型（resolveVariant 会再按左手已发声的音收敛音数）
    const spanOf = (v: VoicingVariant): number =>
      v.rhOffsets[v.rhOffsets.length - 1] - v.rhOffsets[0];
    rejected.sort((a, b) => spanOf(a) - spanOf(b) || a.rhOffsets.length - b.rhOffsets.length);
    out.push(rejected[0]);
  }
  return out;
}

/**
 * 按指定手型解析和弦：与 resolveChord 不同——不做转位旋转搜索，
 * 保持变体定义的形状（音级集合与相对间距），仅在右手音域内选择
 * 与上一排列移动量最小的八度位置。
 */
export function resolveVariant(
  spec: ChordSpec,
  variant: VoicingVariant,
  prevRh: number[] | null,
  range: VoicingRange = DEFAULT_RANGE
): ResolvedChord {
  const rootPc = nameToPc(spec.root);
  const bassPc = spec.bass ? nameToPc(spec.bass) : undefined;
  const fifth = variant.id === 'shell' ? null : leftHandFifth(spec.quality);
  const lh = buildLh(rootPc, bassPc, range, fifth);
  // 右手：保持形状，选八度位置；音数仍按单手可弹规则收敛（与 buildChord 共用）
  const offs = fitRightHand(variant.rhOffsets, lh, rootPc, fifth);
  const span = offs[offs.length - 1];
  const rhLow = rhLowOf(range);
  const rhHigh = rhHighOf(range);
  const lowPc = mod12(rootPc + offs[0]);
  let low = rhLow + mod12(lowPc - rhLow);
  let best: number[] | null = null;
  let bestCost = Infinity;
  for (; low + (span - offs[0]) <= rhHigh; low += 12) {
    const notes = offs.map((o) => low + o - offs[0]);
    const cost = prevRh ? matchCost(notes, prevRh) : Math.abs(avg(notes) - 63);
    if (cost < bestCost) {
      bestCost = cost;
      best = notes;
    }
  }
  if (!best) {
    const base = rhLow + mod12(lowPc - rhLow);
    best = offs.map((o) => base + o - offs[0]);
  }
  // 窄键盘手型：先去掉旋转/八度折叠造成的重音，再整体夹回右手窗口
  let rh = [...new Set(best)].sort((a, b) => a - b);
  for (let guard = 0; guard < 12; guard++) {
    if (rh[rh.length - 1] <= rhHigh && rh[0] >= rhLow) break;
    if (rh[rh.length - 1] > rhHigh) {
      // 先整体降八度；若降后底部越界，说明形状比窗口还宽，只为窄键盘删最高音
      if (rh[0] - 12 >= rhLow) rh = rh.map((n) => n - 12);
      else if (rh.length > 2) rh = rh.slice(0, -1);
      else break;
    } else if (rh[0] < rhLow) {
      if (rh[rh.length - 1] + 12 <= rhHigh) rh = rh.map((n) => n + 12);
      else break;
    }
  }
  const all = [...lh, ...rh];
  return {
    spec,
    lh,
    rh,
    all,
    ...resolvedLabels(lh, rh, spec),
  };
}
