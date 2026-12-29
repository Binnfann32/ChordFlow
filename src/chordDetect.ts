/**
 * 和弦识别 v2：证据打分 + 多解 + 置信度。
 *
 * 相较旧版「音级集合子集反查」的三处变化：
 * 1. 证据带权重：每个音级按「力度 × 时值」累计，短促的经过音会被过滤，不再与按住的和弦音等权；
 * 2. 模板化音角色：每个 quality 声明必需音（ess）与色彩音（char），缺必需音要扣分、
 *    带色彩音会加分，而不是「集合包含就算」；
 * 3. 输出多解：候选经 softmax 得到置信度，同时保留备选读法（如 C6 与 Am7/C、Em7♭5 与 C9 省根音），
 *    低置信度或和弦外音过多时如实标记 unclear，不再硬选一个。
 *
 * 对外保留：detectPlayed(notes, scope?)、isWithinScope()、Detection、DetectScope。
 * 新增：scoreEvidence() / analyzeEvidence() 供自由弹奏引擎（freeDetect.ts）直接调用。
 */
import { intervalLabel, midiToName, mod12, pcName, spellChordTone } from './theory';
import {
  QUALITY_CATALOG,
  QUALITY_IDS_BY_FAMILY,
  QUALITY_LABEL,
  chordToneDegree,
  familyOfQuality,
  type ColorFilterId,
} from './chordCatalog';
import { t } from './i18n';
import { INTERVAL_KEY, TRIAD_KEY } from './i18n/keys';

/** 自由模式练习范围：只用于收窄识别候选，不改变识别算法本身 */
export interface DetectScope {
  family: ColorFilterId;
  quality: string; // 'all' 或具体 quality id
  root: number; // -1 = 全部根音，0~11 为音级
  inversions: boolean; // 是否接受转位（false 时只匹配根音位置）
}

/** 弹奏型态（自由弹奏引擎按 onset 结构分类） */
export type Articulation =
  | 'single'
  | 'block'
  | 'strum-asc'
  | 'strum-desc'
  | 'arpeggio-up'
  | 'arpeggio-down'
  | 'arpeggio'
  | 'riff'
  | 'melody'
  | 'mixed';

export interface Detection {
  kind: 'note' | 'interval' | 'chord';
  /** 大字主结果：C4 / Cmaj7/E / 大三度 / C5 */
  title: string;
  /** 小字说明：弹奏音名列表 / 根音与性质 */
  subtitle: string;
  notes: string[];
  /** 与 notes 一一对应的 MIDI 音高（升序），供钢琴卷帘定位与标注 */
  midis: number[];
  root?: string;
  /** 根音音级（0~11），仅匹配到和弦时有 */
  rootPc?: number;
  quality?: string;
  bass?: string;
  /** 主答案置信度 0~1（note / interval 恒为 1） */
  confidence?: number;
  /** 备选读法（主答案之外最接近的解读，最多 2 条） */
  alternates?: { title: string; confidence: number }[];
  /** 主答案省略了根音（如无根音 C9 排列） */
  rootless?: boolean;
  /** 听起来更像旋律 / 和弦外音过多 / 置信度不足，不应当作确定和弦 */
  unclear?: boolean;
  /** 弹奏型态（自由弹奏引擎填写） */
  articulation?: Articulation;
  /** 所属和声段编号（自由弹奏引擎填写） */
  segmentId?: number;
}

/* ============================================================================
 * 一、模板：quality → 音角色（必需 / 色彩）
 * ========================================================================== */

interface ToneSpec {
  /** 允许省根音（右手无根音排列的 9 / 11 / 13 系） */
  rootOptional: boolean;
  /** 必需音（相对根音的半音偏移，mod12）；缺了要扣分 */
  ess: number[];
  /** 色彩音；在场加分、缺席轻扣。省略时自动取「非必需、非根音、非五音」的音 */
  char?: number[];
}

/**
 * 每个 quality 的必需音 / 色彩音。
 * 必需音 = 定义这个和弦身份的骨架（根音、三度、七度…）；五音一律可省。
 * 色彩音 = 决定「是不是这个和弦的加料版本」的音（6、9、11、13、变化音…）。
 * 新增 quality 时必须在这里补一行（scripts/check-free-detect 会检查覆盖完整）。
 */
const TONE_SPEC: Record<string, ToneSpec> = {
  // 大三
  maj: { rootOptional: false, ess: [0, 4] },
  '6': { rootOptional: false, ess: [0, 4], char: [9] },
  add9: { rootOptional: false, ess: [0, 4], char: [2] },
  add11: { rootOptional: false, ess: [0, 4], char: [5] },
  maj7: { rootOptional: false, ess: [0, 4, 11] },
  maj9: { rootOptional: true, ess: [4, 11], char: [2] },
  '6/9': { rootOptional: false, ess: [0, 4], char: [9, 2] },
  maj13: { rootOptional: true, ess: [4, 11], char: [2, 9] },
  'maj7#11': { rootOptional: false, ess: [0, 4, 11], char: [6] },
  // 小三
  m: { rootOptional: false, ess: [0, 3] },
  m6: { rootOptional: false, ess: [0, 3], char: [9] },
  madd9: { rootOptional: false, ess: [0, 3], char: [2] },
  m7: { rootOptional: false, ess: [0, 3, 10] },
  m9: { rootOptional: true, ess: [3, 10], char: [2] },
  m11: { rootOptional: true, ess: [3, 10], char: [2, 5] },
  m13: { rootOptional: true, ess: [3, 10], char: [2, 5, 9] },
  mMaj7: { rootOptional: false, ess: [0, 3, 11] },
  'm7#5': { rootOptional: false, ess: [0, 3, 10], char: [8] },
  m9b13: { rootOptional: true, ess: [3, 10], char: [2, 8] },
  // 属七
  '7': { rootOptional: false, ess: [0, 4, 10] },
  '9': { rootOptional: true, ess: [4, 10], char: [2] },
  '11': { rootOptional: true, ess: [0, 10], char: [4, 2, 5] },
  '13': { rootOptional: true, ess: [4, 10], char: [2, 9] },
  '7#11': { rootOptional: false, ess: [0, 4, 10], char: [6] },
  '13#11': { rootOptional: true, ess: [4, 10], char: [2, 6, 9] },
  // 变化 / 增
  '7b9': { rootOptional: false, ess: [0, 4, 10], char: [1] },
  '7#9': { rootOptional: false, ess: [0, 4, 10], char: [3] },
  '7b13': { rootOptional: false, ess: [0, 4, 10], char: [8] },
  '13b9': { rootOptional: true, ess: [4, 10], char: [1, 9] },
  '7alt': { rootOptional: true, ess: [4, 10] },
  aug: { rootOptional: false, ess: [0, 4], char: [8] },
  aug7: { rootOptional: false, ess: [0, 4, 10], char: [8] },
  augMaj7: { rootOptional: false, ess: [0, 4, 11], char: [8] },
  'maj9#5': { rootOptional: false, ess: [0, 4, 11], char: [8, 2] },
  '7#5#11': { rootOptional: false, ess: [0, 4, 10], char: [8, 2, 6] },
  // 减 / 半减
  dim: { rootOptional: false, ess: [0, 3], char: [6] },
  m7b5: { rootOptional: false, ess: [0, 3, 10], char: [6] },
  dim7: { rootOptional: false, ess: [0, 3], char: [6, 9] },
  m11b5: { rootOptional: true, ess: [3, 10], char: [6, 5] },
  dimMaj7: { rootOptional: false, ess: [0, 3, 11], char: [6] },
  // 挂留 / 开放
  sus2: { rootOptional: false, ess: [0, 2] },
  sus4: { rootOptional: false, ess: [0, 5] },
  '7sus4': { rootOptional: false, ess: [0, 5, 10] },
  '9sus4': { rootOptional: false, ess: [0, 5], char: [2] },
  '13sus4': { rootOptional: false, ess: [0, 5, 10], char: [2, 9] },
  quartal: { rootOptional: false, ess: [0, 5, 10], char: [3] },
  soWhat: { rootOptional: false, ess: [0, 5, 10], char: [3, 7] },
  '5': { rootOptional: false, ess: [0, 7] },
};

/** 少数「什么音都能塞进来」的宽泛品质额外加难度分，避免 alt / 13 系到处抢答 */
const EXTRA_COMPLEXITY: Record<string, number> = {
  '7alt': 0.08,
  soWhat: 0.05,
  quartal: 0.05,
  '13#11': 0.04,
  '13b9': 0.04,
  '7#5#11': 0.04,
  m11b5: 0.04,
  '13sus4': 0.03,
  m13: 0.03,
  m11: 0.02,
  maj13: 0.02,
  '13': 0.02,
};

export interface ChordShape {
  /** 该形态包含的音级（相对根音，0~11 升序） */
  pcs: number[];
  /** 必需音 */
  ess: number[];
  /** 色彩音 */
  char: number[];
}

export interface ChordTemplate {
  quality: string;
  rootOptional: boolean;
  /** 越复杂的和弦在分数接近时越靠后（0 ~ 0.1 量级） */
  complexity: number;
  shapes: ChordShape[];
}

function buildTemplates(): ChordTemplate[] {
  const out: ChordTemplate[] = [];
  for (const meta of QUALITY_CATALOG) {
    const spec = TONE_SPEC[meta.id];
    if (!spec) continue;
    const rawList: number[][] = [];
    rawList.push([...meta.intervals, ...(meta.detectIntervals ?? [])]);
    if (meta.detectVariants) rawList.push(...meta.detectVariants);
    const seen = new Set<string>();
    const shapes: ChordShape[] = [];
    for (const raw of rawList) {
      const pcs = [...new Set(raw.map((o) => mod12(o)))].sort((a, b) => a - b);
      const key = pcs.join(',');
      if (seen.has(key)) continue;
      seen.add(key);
      const ess = spec.ess.filter((o) => pcs.includes(o));
      const charBase = spec.char ?? pcs.filter((o) => !ess.includes(o) && o !== 0 && o !== 7);
      const char = charBase.filter((o) => pcs.includes(o) && !ess.includes(o));
      shapes.push({ pcs, ess, char });
    }
    if (shapes.length === 0) continue;
    const maxPcs = Math.max(...shapes.map((s) => s.pcs.length));
    out.push({
      quality: meta.id,
      rootOptional: spec.rootOptional,
      complexity: 0.018 * Math.max(0, maxPcs - 2) + (EXTRA_COMPLEXITY[meta.id] ?? 0),
      shapes,
    });
  }
  return out;
}

/** 全部 quality 的识别模板（与 QUALITY_CATALOG 同序） */
export const CHORD_TEMPLATES: ChordTemplate[] = buildTemplates();

/* ============================================================================
 * 二、打分
 * ========================================================================== */

export interface EvidencePc {
  pc: number;
  /** 未归一化的证据权重（力度 × 时值） */
  weight: number;
  /** 该音级在段内出现过的最低 MIDI（用于判定低音） */
  lowestMidi: number;
  /** 该音级单次发声的最长时值（ms）；用于区分刻意短按与极短经过音 */
  maxDurMs?: number;
  /** 自由弹奏：该音级出现在多少个起音组里（重复 / 持续支撑度） */
  hits?: number;
  /** 自由弹奏：其中有多少次是与其他音同时按下的多音组（0 = 全是单音独立起音） */
  chordHits?: number;
  /** 自由弹奏：该音级最后一次起音的时刻（ms），用于判断错音之后是否还有后续和弦音 */
  lastAt?: number;
}

export interface EvidenceContext {
  scope?: DetectScope;
  /** 黑键拼写偏好：true = 升号（调性上下文给的），缺省按项目默认的降号偏好 */
  preferSharp?: boolean;
  /** 当前调性音阶的 12 音级集合（给调内和弦一点先验） */
  keyPcs?: ReadonlySet<number> | null;
  /** 上一和声段的主和弦（声部连贯 + 属→主先验） */
  prev?: { rootPc: number; pcs: ReadonlySet<number> } | null;
}

export interface ChordCandidate {
  rootPc: number;
  quality: string;
  /** 低音音级；省略表示低音就是根音 */
  bassPc?: number;
  root: string;
  symbol: string;
  /** 未归一化的原始分 */
  total: number;
  /** 归一化后的后验概率 0~1 */
  confidence: number;
  /** 该候选和弦的音级（绝对音级） */
  pcs: ReadonlySet<number>;
  rootless: boolean;
  /** 内部：必需音覆盖率 / 色彩音覆盖率 / 难度分（筛选备选读法时用） */
  essScore: number;
  charScore: number;
  complexity: number;
}

export interface ScoreResult {
  kind: 'empty' | 'note' | 'interval' | 'chord' | 'unclear';
  /** 和声段拟合分（供分段 DP 使用） */
  fit: number;
  candidates: ChordCandidate[];
  kept: { pc: number; share: number; lowestMidi: number }[];
  bassPc: number;
  bassMidi: number;
  pcs: number[];
  /** 鲁棒打分时被当作错音剔除的音级 PC（0–11）；未剔除则为 undefined */
  outlierPc?: number;
}

/** 一个音级在段里的占比达到该值即视为「在场」 */
const TONE_PRESENT = 0.10;
/** 占比低于该值的音级默认视为经过音，不进入证据 */
export const PASSING_RATIO = 0.12;
/** 占比低但单次发声达到该时值（ms）的音级是刻意短按，保留为弱证据而非抹除 */
export const DELIBERATE_MIN_MS = 80;
/** 和弦外音占比超过该值 → 不像一个和弦（跑音阶 / 带旋律），标记 unclear */
export const EXTRA_MAX_RATIO = 0.18;

const W_ESS = 1.2;
/** 必需音平均覆盖率 < 1 时的指数：缺一个必需音要比线性扣得更狠，避免「缺根音的四音和弦」压过完整三和弦 */
const ESS_POWER = 1.5;
const W_CHAR_MISS = 0.2;
const W_EXTRA = 1.6;

const W_BASS_ROOT = 0.22;
const W_BASS_FOREIGN = 0.4;
const W_ROOTLESS = 0.04;
const SOFTMAX_T = 0.08;

/** 拟合分常量：供分段 DP 比较「成一个和弦」与「拆成单音 / 音程」 */
export const FIT_NOTE = 0.35;
export const FIT_INTERVAL = 0.45;
export const FIT_UNCLEAR = 0.4;
/** 低于该原始分不认作和弦 */
export const CHORD_MIN_TOTAL = 0.62;
/** 置信度达到该值才值得主动「猜」给用户 */
export const CHORD_HINT_CONFIDENCE = 0.5;

/** 按音级拼写根音 / 低音名 */
export function spellPc(pc: number, preferSharp = false): string {
  return preferSharp ? pcName(pc, false) : pcName(pc, true);
}

function intervalBetween(a: number, b: number): number {
  return mod12(b - a);
}

/* ----------------------------------------------------------------------------
 * 打分内核的扁平候选表
 *
 * 旧写法每调一次 scoreEvidence，就给 48 品质 × 63 形状 × 12 根音 = 756 个候选
 * 各建一个 Set、拼一次去重键；自由弹奏每个 tick 都要调，分配和字符串是大头。
 * 这里把「形状 × 根音」在模块加载时压成 12 位音级掩码的并列 TypedArray，
 * 热点循环只做位运算与数组查表；根音/符号字符串和音级 Set 推迟到真正被读到
 *（通常是前几名候选）时才生成。
 * -------------------------------------------------------------------------- */
const TPL_QUALITY = CHORD_TEMPLATES.map((t) => t.quality);
const TPL_COMPLEXITY = Float64Array.from(CHORD_TEMPLATES, (t) => t.complexity);
const TPL_ROOT_OPTIONAL = Uint8Array.from(CHORD_TEMPLATES, (t) => (t.rootOptional ? 1 : 0));
const QUALITIES_COUNT = CHORD_TEMPLATES.length;

const FLAT = (() => {
  let count = 0;
  for (const t of CHORD_TEMPLATES) count += t.shapes.length * 12;
  const tplOf = new Uint16Array(count);
  const rootOf = new Uint8Array(count);
  const absMask = new Uint16Array(count);
  const essMask = new Uint16Array(count);
  const charMask = new Uint16Array(count);
  const essCount = new Uint8Array(count);
  const charCount = new Uint8Array(count);
  let i = 0;
  CHORD_TEMPLATES.forEach((tpl, ti) => {
    for (const shape of tpl.shapes) {
      for (let rootPc = 0; rootPc < 12; rootPc++) {
        let abs = 0;
        let ess = 0;
        let ch = 0;
        for (const o of shape.pcs) abs |= 1 << mod12(rootPc + o);
        for (const o of shape.ess) ess |= 1 << mod12(rootPc + o);
        for (const o of shape.char) ch |= 1 << mod12(rootPc + o);
        tplOf[i] = ti;
        rootOf[i] = rootPc;
        absMask[i] = abs;
        essMask[i] = ess;
        charMask[i] = ch;
        essCount[i] = shape.ess.length;
        charCount[i] = shape.char.length;
        i++;
      }
    }
  });
  return { count, tplOf, rootOf, absMask, essMask, charMask, essCount, charCount };
})();

/** 12 位掩码的 popcount 查表（共同音计数用） */
const POPCOUNT = (() => {
  const t = new Uint8Array(1 << 12);
  for (let i = 1; i < t.length; i++) t[i] = t[i >> 1] + (i & 1);
  return t;
})();

// 每次调用的临时区：scoreEvidence 是同步纯函数，复用不串场
const SLOTS = QUALITIES_COUNT * 12;
const scratchBestIdx = new Int32Array(SLOTS);
const scratchBestTotal = new Float64Array(SLOTS);
const scratchEss = new Float64Array(SLOTS);
const scratchChar = new Float64Array(SLOTS);
const scratchRootless = new Uint8Array(SLOTS);
const scratchShare = new Float64Array(12);

/** 候选和弦：字符串与音级 Set 按需生成；热点循环里只分配这个轻量对象 */
class ScoredCandidate implements ChordCandidate {
  readonly rootPc: number;
  readonly total: number;
  readonly rootless: boolean;
  readonly essScore: number;
  readonly charScore: number;
  readonly complexity: number;
  confidence = 0;
  private readonly _tpl: number;
  private readonly _bass: number;
  private readonly _mask: number;
  private readonly _sharp: boolean;
  private _pcs: ReadonlySet<number> | null = null;
  private _root: string | null = null;
  private _symbol: string | null = null;
  constructor(
    rootPc: number,
    tpl: number,
    bass: number,
    total: number,
    rootless: boolean,
    essScore: number,
    charScore: number,
    complexity: number,
    mask: number,
    sharp: boolean
  ) {
    this.rootPc = rootPc;
    this._tpl = tpl;
    this._bass = bass;
    this.total = total;
    this.rootless = rootless;
    this.essScore = essScore;
    this.charScore = charScore;
    this.complexity = complexity;
    this._mask = mask;
    this._sharp = sharp;
  }
  get quality(): string {
    return TPL_QUALITY[this._tpl];
  }
  get bassPc(): number | undefined {
    return this._bass < 0 ? undefined : this._bass;
  }
  get root(): string {
    return (this._root ??= spellPc(this.rootPc, this._sharp));
  }
  get symbol(): string {
    if (this._symbol === null) {
      const label = QUALITY_LABEL[this.quality] ?? this.quality;
      const bassPart = this._bass < 0 ? '' : `/${spellPc(this._bass, this._sharp)}`;
      this._symbol = `${this.root}${label}${bassPart}`;
    }
    return this._symbol;
  }
  get pcs(): ReadonlySet<number> {
    if (this._pcs === null) {
      const set = new Set<number>();
      for (let pc = 0; pc < 12; pc++) if ((this._mask >> pc) & 1) set.add(pc);
      this._pcs = set;
    }
    return this._pcs;
  }
}

/** 纯打分（不构造字符串）：自由弹奏引擎的 DP 与 analyzeEvidence 共用 */
function scoreEvidenceOnce(raw: EvidencePc[], ctx: EvidenceContext = {}): ScoreResult {
  const totalW = raw.reduce((s, e) => s + e.weight, 0);
  if (totalW <= 0 || raw.length === 0) {
    return { kind: 'empty', fit: 0, candidates: [], kept: [], bassPc: 0, bassMidi: 0, pcs: [] };
  }
  let filtered = raw
    .map((e) => ({ ...e, share: e.weight / totalW }))
    .filter((e) => e.share >= PASSING_RATIO || (e.maxDurMs ?? 0) >= DELIBERATE_MIN_MS);
  if (filtered.length === 0) {
    const top = raw.reduce((a, b) => (b.weight > a.weight ? b : a));
    filtered = [{ ...top, share: top.weight / totalW }];
  }
  const sumW = filtered.reduce((s, e) => s + e.weight, 0);
  const kept = filtered
    .map((e) => ({ pc: mod12(e.pc), share: e.weight / sumW, lowestMidi: e.lowestMidi }))
    .sort((a, b) => a.pc - b.pc);
  // 打分所需的两张查表：按音级取占比、按位取 popcount 用的掩码
  scratchShare.fill(0);
  for (const k of kept) scratchShare[k.pc] = k.share;
  const keptLen = kept.length;
  const bass = kept.reduce((a, b) => (b.lowestMidi < a.lowestMidi ? b : a));
  const bassPc = bass.pc;
  const bassMidi = bass.lowestMidi;
  const pcs = kept.map((k) => k.pc);

  if (pcs.length === 1) {
    return { kind: 'note', fit: FIT_NOTE, candidates: [], kept, bassPc, bassMidi, pcs };
  }

  const scope = ctx.scope;
  let allowedTemplates: Uint8Array | null = null;
  if (scope && (scope.family !== 'all' || scope.quality !== 'all')) {
    const familySet = scope.family === 'all' ? null : new Set(QUALITY_IDS_BY_FAMILY[scope.family]);
    allowedTemplates = new Uint8Array(QUALITIES_COUNT);
    for (let ti = 0; ti < QUALITIES_COUNT; ti++) {
      const q = TPL_QUALITY[ti];
      if ((scope.quality === 'all' || scope.quality === q) && (!familySet || familySet.has(q))) allowedTemplates[ti] = 1;
    }
  }
  const allowedRoot = scope && scope.root >= 0 ? scope.root : -1;
  const rootOnly = scope ? !scope.inversions : false;
  const preferSharp = !!ctx.preferSharp;

  let keyMask = -1;
  if (ctx.keyPcs) {
    keyMask = 0;
    for (const pc of ctx.keyPcs) keyMask |= 1 << pc;
  }
  let prevMask = 0;
  let prevNextRoot = -1;
  if (ctx.prev) {
    for (const pc of ctx.prev.pcs) prevMask |= 1 << pc;
    prevNextRoot = mod12(ctx.prev.rootPc + 5);
  }

  scratchBestIdx.fill(-1);
  for (let i = 0; i < FLAT.count; i++) {
    const ti = FLAT.tplOf[i];
    if (allowedTemplates !== null && allowedTemplates[ti] === 0) continue;
    const rootPc = FLAT.rootOf[i];
    if (allowedRoot !== -1 && rootPc !== allowedRoot) continue;
    if (rootOnly && bassPc !== rootPc) continue;
    const absMask = FLAT.absMask[i];

    // 必需音覆盖
    let essScore = 0;
    let m = FLAT.essMask[i];
    while (m !== 0) {
      const bit = m & -m;
      const share = scratchShare[31 - Math.clz32(bit)];
      essScore += share >= TONE_PRESENT ? 1 : share / TONE_PRESENT;
      m ^= bit;
    }
    essScore /= Math.max(1, FLAT.essCount[i]);

    // 色彩音
    const charCount = FLAT.charCount[i];
    let charScore = 0;
    if (charCount !== 0) {
      let mc = FLAT.charMask[i];
      while (mc !== 0) {
        const bit = mc & -mc;
        const share = scratchShare[31 - Math.clz32(bit)];
        charScore += share >= TONE_PRESENT ? 1 : share / TONE_PRESENT;
        mc ^= bit;
      }
      charScore /= charCount;
    }

    // 和弦外音
    let extra = 0;
    for (let k = 0; k < keptLen; k++) {
      if (((absMask >> kept[k].pc) & 1) === 0) extra += kept[k].share;
    }

    // 必需音不全时按指数放大缺口；色彩音只做「缺席轻扣」，在场不加分（否则省根音的高叠和弦会到处抢答）
    let total = W_ESS * Math.pow(essScore, ESS_POWER);
    if (charCount !== 0) total -= W_CHAR_MISS * (1 - charScore);
    total -= W_EXTRA * extra;
    const rootless = scratchShare[rootPc] < TONE_PRESENT;
    if (bassPc === rootPc) total += W_BASS_ROOT;
    else if (((absMask >> bassPc) & 1) === 0) total -= W_BASS_FOREIGN;
    if (TPL_ROOT_OPTIONAL[ti] && rootless) total -= W_ROOTLESS;
    total -= TPL_COMPLEXITY[ti];
    // 调性先验：全在和声段内的调内和弦 +0.03
    if (keyMask !== -1 && (absMask & ~keyMask) === 0) total += 0.03;
    // 上下文先验：共同音多 + 上一和弦是上方五度（V→I）
    if (prevNextRoot !== -1) {
      const common = POPCOUNT[absMask & prevMask];
      if (common >= 2) total += 0.03;
      if (common >= 3) total += 0.02;
      if (rootPc === prevNextRoot) total += 0.05;
    }

    // 同一「品质 × 根音」只留分最高的形状（并列取先出现的那个），槽位顺序即旧的 Map 插入顺序
    const slot = ti * 12 + rootPc;
    if (scratchBestIdx[slot] !== -1 && scratchBestTotal[slot] >= total) continue;
    scratchBestIdx[slot] = i;
    scratchBestTotal[slot] = total;
    scratchEss[slot] = essScore;
    scratchChar[slot] = charCount !== 0 ? charScore : 1;
    scratchRootless[slot] = rootless ? 1 : 0;
  }

  const winners: number[] = [];
  for (let slot = 0; slot < SLOTS; slot++) if (scratchBestIdx[slot] !== -1) winners.push(slot);
  // 稳定排序：同分时保持「品质升序 → 根音升序」，与旧 Map 插入顺序一致
  winners.sort((a, b) => scratchBestTotal[b] - scratchBestTotal[a]);
  const candidates: ChordCandidate[] = new Array(winners.length);
  for (let w = 0; w < winners.length; w++) {
    const slot = winners[w];
    const ti = (slot / 12) | 0;
    const rootPc = slot - ti * 12;
    candidates[w] = new ScoredCandidate(
      rootPc,
      ti,
      bassPc === rootPc ? -1 : bassPc,
      scratchBestTotal[slot],
      scratchRootless[slot] === 1,
      scratchEss[slot],
      scratchChar[slot],
      TPL_COMPLEXITY[ti],
      FLAT.absMask[scratchBestIdx[slot]],
      preferSharp
    );
  }
  if (candidates.length === 0) {
    return { kind: 'unclear', fit: FIT_UNCLEAR, candidates: [], kept, bassPc, bassMidi, pcs };
  }
  // softmax 置信度
  const top = candidates[0].total;
  let z = 0;
  for (const c of candidates) z += Math.exp((c.total - top) / SOFTMAX_T);
  for (const c of candidates) c.confidence = Math.exp((c.total - top) / SOFTMAX_T) / z;

  // 两音：纯五度（或纯四度转位）声部 → 强力和弦 / 音程
  if (pcs.length === 2) {
    const semis = intervalBetween(bassPc, pcs[0] === bassPc ? pcs[1] : pcs[0]);
    const power = candidates.find((c) => c.quality === '5' && c.total >= CHORD_MIN_TOTAL);
    if (power && (semis === 7 || semis === 5)) {
      // 纯五度（根音+五音）或纯四度（五音在低音）都归到强力和弦读法
      const chosen =
        semis === 7
          ? power
          : candidates.find((c) => c.quality === '5' && c.rootPc === rootOfFourth(pcs, bassPc));
      if (chosen) {
        return { kind: 'chord', fit: chosen.total, candidates: reorder(candidates, chosen), kept, bassPc, bassMidi, pcs };
      }
    }
    return { kind: 'interval', fit: FIT_INTERVAL, candidates, kept, bassPc, bassMidi, pcs };
  }

  const best = candidates[0];
  // 和弦外音占比过高 → 不像和弦（跑音阶 / 旋律）
  let extraRatio = 0;
  for (const k of kept) if (!best.pcs.has(k.pc)) extraRatio += k.share;
  const unclear = best.total < CHORD_MIN_TOTAL || extraRatio > EXTRA_MAX_RATIO;
  if (unclear) {
    return { kind: 'unclear', fit: FIT_UNCLEAR, candidates, kept, bassPc, bassMidi, pcs };
  }
  return { kind: 'chord', fit: best.total, candidates, kept, bassPc, bassMidi, pcs };
}

/** 两音纯四度（如 C + 下方 G）：强力和弦根音是上方那个音 */
function rootOfFourth(pcs: number[], bassPc: number): number {
  const other = pcs.find((p) => p !== bassPc) ?? bassPc;
  return mod12(bassPc + 5) === other ? bassPc : other;
}

function reorder(cands: ChordCandidate[], chosen: ChordCandidate): ChordCandidate[] {
  return [chosen, ...cands.filter((c) => c !== chosen)];
}

/* ============================================================================
 * 三、构造 Detection（字符串层）
 * ========================================================================== */

export interface AnalyzeOptions extends EvidenceContext {
  /** 展示用的全部音高（升序去重） */
  midis: number[];
}

export interface AnalyzeResult {
  detection: Detection | null;
  fit: number;
  best?: ChordCandidate;
  candidates: ChordCandidate[];
  pcs: number[];
  /** 证据里被鲁棒剔除的错音音级；自由弹奏用它把该音从型态 / 进行判定中排除 */
  outlierPc?: number;
}

function buildChordDetection(
  sorted: number[],
  result: ScoreResult,
  preferSharp: boolean
): Detection {
  const names = sorted.map((m) => midiToName(m));
  const best = result.candidates[0];
  const root = best.root;
  const matchedNames = sorted.map((m, i) => {
    const degree = chordToneDegree(best.quality, mod12(m - best.rootPc));
    if (degree) return spellChordTone(m, root, degree);
    if (i === 0 && best.bassPc !== undefined) {
      return spellChordTone(m, spellPc(best.bassPc, preferSharp), '1');
    }
    return names[i];
  });
  const triadName = TRIAD_NAMES[best.quality];
  let subtitle = triadName
    ? t('catalog.root-2', matchedNames.join('  '), t(TRIAD_KEY[best.quality]), root)
    : t('catalog.root', matchedNames.join('  '), root);
  // 备选读法：只留「像另一种叫法」的候选
  // - 原始分与主答案相差 ≤0.45，且自身的必需音齐全；
  // - 省根音的读法必须把它的色彩音也弹出来了（否则只是「少弹了音的别的和弦」）；
  // - 同根音、音集互为子集（C 与 C6 / Cadd9）只是同一个和弦少弹了色彩音，不算另一种读法；
  // - 非省根音候选若只是主答案音集的超集（Csus4 之外的 G7sus4/C）也不算。
  const alts = result.candidates
    .slice(1)
    .filter((c) => {
      if (c.total < best.total - 0.45 || c.total < CHORD_MIN_TOTAL) return false;
      if (c.essScore < 0.999) return false;
      if (c.rootless && c.charScore < 0.5) return false;
      const cInBest = [...c.pcs].every((p) => best.pcs.has(p));
      const bestInC = [...best.pcs].every((p) => c.pcs.has(p));
      if (c.rootPc === best.rootPc && (cInBest || bestInC)) return false;
      if (!c.rootless && cInBest && !bestInC) return false;
      return true;
    })
    .slice(0, 2);
  if (alts.length > 0) {
    subtitle += ' · ' + t('catalog.also-could-be', alts.map((a) => a.symbol).join(' / '));
  }
  const bassName = best.bassPc === undefined ? undefined : spellPc(best.bassPc, preferSharp);
  return {
    kind: 'chord',
    title: best.symbol,
    subtitle,
    notes: matchedNames,
    midis: sorted,
    root,
    rootPc: best.rootPc,
    quality: best.quality,
    ...(bassName ? { bass: bassName } : {}),
    confidence: best.confidence,
    alternates: alts.map((a) => ({ title: a.symbol, confidence: a.confidence })),
    ...(best.rootless ? { rootless: true } : {}),
  };
}

function buildIntervalDetection(sorted: number[], result: ScoreResult): Detection {
  const names = sorted.map((m) => midiToName(m));
  // 按实际音高排序取最低的两个不同音级（不是按 pc 排序，否则方向会反）
  const lows = result.kept.map((k) => k.lowestMidi).sort((x, y) => x - y);
  const a = lows[0];
  const b = lows[1] ?? lows[0];
  const semis = mod12(b - a);
  const an = midiToName(a);
  const bn = midiToName(b);
  return {
    kind: 'interval',
    title: INTERVAL_KEY[semis] ? t(INTERVAL_KEY[semis]) : t('catalog.interval', intervalLabel(semis)),
    subtitle: `${an} → ${bn} · ${intervalLabel(semis)}`,
    notes: names,
    midis: sorted,
    confidence: 1,
  };
}

/** 证据 → Detection（自由弹奏引擎与 detectPlayed 共用同一条路径） */
/**
 * 带错音容忍的打分：先按完整证据打分；若有「只独立弹过一次、且后面还有后续和弦音」的弱支撑音级，
 * 再尝试把它当作错音剔除重打一次。只有剔除后得到更确定、分数不下降的清晰和弦才采用，
 * 避免把认真弹出的延伸音（特别是柱式同时按下的多音组）当成错音。
 */
export function scoreEvidence(raw: EvidencePc[], ctx: EvidenceContext = {}): ScoreResult {
  const full = scoreEvidenceOnce(raw, ctx);
  if (full.kind !== 'chord' && full.kind !== 'unclear') return full;
  if (full.kept.length < 4) return full;
  const trimmed = tryTrimOutlier(raw, ctx, full);
  return trimmed ?? full;
}

const SIMPLE_TRIADS = new Set(['maj', 'm', 'dim', 'aug', 'sus2', 'sus4', '5']);

function tryTrimOutlier(raw: EvidencePc[], ctx: EvidenceContext, full: ScoreResult): ScoreResult | null {
  const metaByPc = new Map<number, EvidencePc>();
  for (const e of raw) metaByPc.set(mod12(e.pc), e);
  // 没有自由弹奏的时序元数据（例如 MIDI 文件整体转换）就不猜错音
  for (const k of full.kept) {
    const m = metaByPc.get(k.pc);
    if (!m || m.hits === undefined || m.chordHits === undefined || m.lastAt === undefined) return null;
  }
  const kept = full.kept;
  const sortedShares = kept.map((k) => k.share).sort((a, b) => a - b);
  const medianShare = sortedShares[Math.floor(sortedShares.length / 2)] ?? 0;
  const maxLast = Math.max(...kept.map((k) => metaByPc.get(k.pc)!.lastAt!));
  const top = full.candidates[0];
  const topConf = top?.confidence ?? 0;
  const fullWeak = full.kind === 'unclear' || !top || top.total < CHORD_MIN_TOTAL || topConf < 0.55;

  let bestTrim: ScoreResult | null = null;
  for (const k of kept) {
    const m = metaByPc.get(k.pc)!;
    // 只剔除：只独立起音一次、从未和其他音同时按下、不是最后一个音、占比较低的音级
    if (m.hits !== 1 || m.chordHits !== 0) continue;
    if (k.share > 0.32) continue;
    if (!(m.lastAt! < maxLast - 1e-6)) continue;
    const coreRepeated = kept.some((o) => o.pc !== k.pc && (metaByPc.get(o.pc)!.hits ?? 1) > 1);
    const clearlyWeaker = k.share <= medianShare * 0.6;
    const spec = top ? TONE_SPEC[top.quality] : undefined;
    const relPc = top ? mod12(k.pc - top.rootPc) : -1;
    const isColorTone = !!top && !!spec && (spec.char ?? []).includes(relPc);
    const coveredByTop = !!top?.pcs.has(k.pc);
    // 当前最佳和弦已经覆盖的非色彩音（根音 / 三度 / 七度 / 五音等）一律不剔除：
    // 例如不能把 Fmaj9 的根音 F 或七音 E 当成错音
    if (coveredByTop && !isColorTone) continue;
    // 支撑度明显弱于核心音、当前结果不确定，或整段只靠一个孤立起音把三和弦撑成加料和弦时才尝试纠错
    if (!fullWeak && !coreRepeated && !clearlyWeaker && !isColorTone) continue;
    const rawTrim = raw.filter((e) => mod12(e.pc) !== k.pc);
    if (rawTrim.length < 3) continue;
    const tr = scoreEvidenceOnce(rawTrim, ctx);
    const trTop = tr.candidates[0];
    if (tr.kind !== 'chord' || !trTop || trTop.total < CHORD_MIN_TOTAL) continue;
    // 剔除后分数必须不降，防止为了凑三和弦而牺牲本来很匹配的和弦
    if (top && trTop.total + 0.015 < top.total) continue;
    // 原始结果本身清晰时，只接受同根音、更简单的三和弦（如 Cadd11 还原回 C）；
    // 不把 Fmaj9 降成 Fmaj7，也不把和弦翻成别的根音
    if (!fullWeak && top) {
      if (trTop.rootPc !== top.rootPc || trTop.pcs.size >= top.pcs.size || !SIMPLE_TRIADS.has(trTop.quality)) continue;
    }
    if (!bestTrim || trTop.total > bestTrim.candidates[0].total) {
      bestTrim = { ...tr, outlierPc: k.pc };
    }
  }
  return bestTrim;
}

export function analyzeEvidence(raw: EvidencePc[], opts: AnalyzeOptions): AnalyzeResult {
  const result = scoreEvidence(raw, opts);
  const sorted = [...new Set(opts.midis)].sort((a, b) => a - b);
  const outlierPc = result.outlierPc;
  const withOutlier = <T extends object>(o: T): T & { outlierPc?: number } =>
    outlierPc !== undefined ? { ...o, outlierPc } : o;
  if (result.kind === 'empty') return { detection: null, fit: 0, candidates: [], pcs: [] };
  const preferSharp = !!opts.preferSharp;
  const primaryPc = (m: number) => spellPc(mod12(m), preferSharp) + (Math.floor(m / 12) - 1);

  if (result.kind === 'note') {
    const names = sorted.map((m) => midiToName(m));
    const low = sorted[0];
    const title = names.length === 1 ? names[0] : primaryPc(low);
    const detection: Detection = {
      kind: 'note',
      title,
      subtitle: t('catalog.note-pitch-class', pcName(mod12(low), !preferSharp)),
      notes: names,
      midis: sorted,
      confidence: 1,
    };
    return withOutlier({ detection, fit: result.fit, candidates: [], pcs: result.pcs });
  }

  if (result.kind === 'interval') {
    return withOutlier({
      detection: buildIntervalDetection(sorted, result),
      fit: result.fit,
      candidates: result.candidates,
      pcs: result.pcs,
    });
  }

  if (result.kind === 'chord') {
    const best = result.candidates[0];
    return withOutlier({
      detection: buildChordDetection(sorted, result, preferSharp),
      fit: result.fit,
      best,
      candidates: result.candidates,
      pcs: result.pcs,
    });
  }

  // unclear：音名照实列出，不硬选一个和弦
  const names = sorted.map((m) => midiToName(m));
  const detection: Detection = {
    kind: 'chord',
    title: names.join(' '),
    subtitle: t('catalog.common-chord-matched-pitch', result.pcs.map((pc) => pcName(pc, !preferSharp)).join(' ')),
    notes: names,
    midis: sorted,
    unclear: true,
    confidence: result.candidates[0]?.confidence ?? 0,
  };
  return withOutlier({ detection, fit: result.fit, candidates: result.candidates, pcs: result.pcs });
}

const TRIAD_NAMES: Record<string, string> = {
  maj: '大三和弦',
  m: '小三和弦',
  sus2: '挂二和弦',
  sus4: '挂四和弦',
  dim: '减三和弦',
  aug: '增三和弦',
};

/* ============================================================================
 * 四、对外兼容 API（跟弹 / MIDI 转进行 / 范围判断）
 * ========================================================================== */

/** 判断识别结果是否落在指定练习范围内（用于 UI 弱标记，不改变识别文本） */
export function isWithinScope(detection: Detection | null, scope: DetectScope): boolean {
  if (!detection || detection.kind !== 'chord' || !detection.quality || !detection.root) return false;
  if (scope.quality !== 'all' && scope.quality !== detection.quality) return false;
  if (scope.family !== 'all' && familyOfQuality(detection.quality) !== scope.family) return false;
  if (detection.rootPc === undefined) return false;
  if (scope.root >= 0 && scope.root !== detection.rootPc) return false;
  if (!scope.inversions && detection.bass) return false;
  return true;
}

/** 识别当前发声的音符集合（已含移调后的 MIDI 音高） */
export function detectPlayed(notes: number[], scope?: DetectScope): Detection | null {
  if (notes.length === 0) return null;
  const sorted = [...new Set(notes)].sort((a, b) => a - b);
  const byPc = new Map<number, EvidencePc>();
  for (const m of sorted) {
    const pc = mod12(m);
    const rec = byPc.get(pc);
    if (rec) rec.weight += 1;
    else byPc.set(pc, { pc, weight: 1, lowestMidi: m });
  }
  if (byPc.size === 1) {
    const names = sorted.map((m) => midiToName(m));
    return {
      kind: 'note',
      title: names[0],
      subtitle: t('catalog.note-pitch-class', pcName(mod12(sorted[0]))),
      notes: names,
      midis: sorted,
      confidence: 1,
    };
  }
  const res = analyzeEvidence([...byPc.values()], {
    midis: sorted,
    ...(scope ? { scope } : {}),
  });
  return res.detection;
}