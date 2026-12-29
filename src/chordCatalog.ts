/**
 * 统一和弦目录（ChordCatalog）。
 *
 * 把三件事集中到一处声明：
 * 1. 发声事实：quality 对应的右手音程堆叠（与左手根音共同决定实际发音）；
 * 2. 音乐理论分类：色彩族（family），如大三 / 小三 / 属七 / 挂留等；
 * 3. 训练难度档：哪些 quality 属于 beginner / intermediate / expert。
 *
 * voicing（构建）、chordDetect（识别）、editorView（编辑）、app（训练与筛选）
 * 均从本目录读取，避免 quality 列表在多处重复维护、新增类型时漏改。
 *
 * 注意：本目录只描述"是什么"，不涉及"怎么发声"——发声仍由 voicing.ts 的
 * buildChord / genVoicings 完成，和弦符号 root+quality+bass 必须与发音一致，
 * roman 仅是分析说明，不参与分类或筛选。
 */

/** 训练难度档（由本目录统一定义，voicing.ts 再导出以保持兼容） */
export type DifficultyTier = 'beginner' | 'intermediate' | 'expert';

export const DIFFICULTY_ORDER: DifficultyTier[] = ['beginner', 'intermediate', 'expert'];

export const DIFFICULTY_LABEL: Record<DifficultyTier, string> = {
  beginner: '新手',
  intermediate: '中等',
  expert: '专家',
};

/**
 * 色彩族 id；'all' 仅用于筛选UI的"全部"选项，不是真实族。
 *
 * 六族体系（重构后）：
 *   major 大三 / minor 小三 / dominant 属七 / altered 变化·增 /
 *   diminished 减·半减 / sus 挂留·开放
 */
export type ColorFamilyId =
  | 'major'
  | 'minor'
  | 'dominant'
  | 'altered'
  | 'diminished'
  | 'sus';

export type ColorFilterId = ColorFamilyId | 'all';

/** 色彩族描述（labelZh 作为 i18n 源文案 key） */
export interface ChordColorFamily {
  id: ColorFamilyId;
  labelZh: string;
  description: string;
  /** 霓虹主色（HEX）；与 styles.css 的 --fam-<id> 逐项对齐 */
  color: string;
  /** 霓虹外发光（RGBA）；与 styles.css 的 --fam-glow-<id> 逐项对齐 */
  glow: string;
  /** 实心激活态文字色：高明度主色用深炭黑，其余用纯白 */
  onColor: string;
}

/**
 * ============================================================================
 * 和弦色彩族的视觉语义：构建思路
 * ============================================================================
 *
 * 颜色不是随手挑的，而是把「和声的物理特征」翻译成「色彩心理的感知维度」。
 * 映射分三层，逐层收窄，保证同族内所有 quality 共用一套视觉性格：
 *
 * 【第一层：色相 ← 三度性质 / 音程结构】——决定冷暖基调
 *   - 含大三度 → 暖色（金 / 橙）：大三、属七都建在大三度上，听感明亮、有向前推进的张力；
 *     色彩心理学里暖色（红橙黄）关联兴奋、接近、积极，与"大调色彩 + 属张力"同向。
 *   - 含小三度 → 冷色（蓝）：小三以小三度为核心，内敛、忧伤；
 *     冷蓝关联平静、后退、忧郁，是悲伤的标准色相映射。
 *   - 三度被替代 / 悬置 → 绿：三度被二度或四度顶替的挂留、开放五度、四度叠置，
 *     色彩悬而未决；亮绿既非暖也非深冷，正好表达"没有明确大小倾向"的中间态。
 *   - 五度被改动 / 变化音 → 紫与莓红：减五度压缩、增五度扩张、属七的变化音
 *     （降九、升九、降十三）都偏离自然泛音链；紫与莓红在自然界稀有，
 *     天然带紧张、诡异与悬浮感，匹配这些"非常规五度"。
 *
 * 【第二层：饱和度 ← 张力和解决倾向】——决定颜色多"浓"
 *   和弦越不稳定、越需要解决，饱和度越高：
 *   - 属七（要回到主和弦）、变化属、增（对称无解决）、减（强导向）→ 高饱和；
 *   - 大三（稳定落地）中高饱和；小三（内敛）中低饱和；
 *   - 挂留（悬着不解决）与四度 / 五度（中性）→ 低饱和，避免视觉上"喊得太响"。
 *
 * 【第三层：明度 ← 重量感 / 明暗】——决定颜色多"重"
 *   - 大三明亮 → 金（高明度）；小三暗淡 → 深一点的蓝（中低明度）；
 *   - 挂留轻盈 → 亮绿（高明度）；减和弦压抑 → 深紫（低明度）；
 *   - 五度 / 四度结构感强 → 中等明度的灰蓝。
 *
 * 【约束】
 *   - 每个族的所有 quality 都继承同一个族色，只靠器官标签区分，保证"一眼归族"；
 *   - 色值单一真源在 styles.css 的 --fam-*（CSS 原生变量，供胶囊与品质 chip 共用）；
 *     app.ts 的 familyColor() 与它逐项对齐，改动必须两处同步；
 *   - 实心激活态（族色底）的文字色单列 --fam-on-*：高明度的金黄与鲜绿用深炭黑
 *     #18181B 并加粗，其余四族用纯白，避免浅色底配白字导致发虚。
 *
 * 下面是按上述映射得到的六族语义描述（用户可见文案保持结构名 + 听感，不暴露色值）。
 */
export const COLOR_FAMILIES: ChordColorFamily[] = [
  {
    id: 'major',
    labelZh: '大三',
    description: '大三度加纯五度，明亮稳定：暖金、中高饱和，像阳光落在白键上',
    color: '#FFC800',
    glow: 'rgba(255, 200, 0, 0.55)',
    onColor: '#18181B',
  },
  {
    id: 'minor',
    labelZh: '小三',
    description: '小三度压低色彩，暗淡内敛：冷蓝、中低饱和，像阴天的远山',
    color: '#1CB0F6',
    glow: 'rgba(28, 176, 246, 0.55)',
    onColor: '#FFFFFF',
  },
  {
    id: 'dominant',
    labelZh: '属七',
    description: '大三加小七，急着回主和弦：炽橙、高饱和，带未解决的推力',
    color: '#FF7A00',
    glow: 'rgba(255, 122, 0, 0.60)',
    onColor: '#FFFFFF',
  },
  {
    id: 'altered',
    labelZh: '变化 / 增',
    description: '变化音与增五度，紧张而梦幻：赛博莓红，高饱和，悬浮不定',
    color: '#FF2E63',
    glow: 'rgba(255, 46, 99, 0.60)',
    onColor: '#FFFFFF',
  },
  {
    id: 'diminished',
    labelZh: '减 / 半减',
    description: '减五度压缩，紧张且强导向：霓虹电紫，高饱和，像被拉紧的弦',
    color: '#A855F7',
    glow: 'rgba(168, 85, 247, 0.55)',
    onColor: '#FFFFFF',
  },
  {
    id: 'sus',
    labelZh: '挂留 / 开放',
    description: '三度被替代或干脆没有三度：多邻国鲜绿，清爽开放，不急着落地',
    color: '#58CC02',
    glow: 'rgba(88, 204, 2, 0.50)',
    onColor: '#18181B',
  },
];

/** 单个 quality 的目录条目 */
export interface ChordQualityMeta {
  /** 精确 quality 字符串，如 maj7、m7b5、7alt */
  id: string;
  /** 和弦符号后缀（空串表示大三和弦无后缀） */
  label: string;
  /** 右手音程堆叠（相对根音的半音偏移，升序）；允许采用无根音/省五音乐句排列 */
  intervals: number[];
  /**
   * 实时识别使用的完整和弦音级；仅在练习排列省略根音等关键音时声明。
   * 识别会同时接受该完整定义与实际练习排列，不会把省音排列误当成和弦本体。
   */
  detectIntervals?: number[];
  /** 同一符号允许的完整音级组合，例如 C7alt 的变化音组合 */
  detectVariants?: number[][];
  /** 按 intervals 的原始半音值覆盖音程度数，用于减七、四度叠置等特殊拼写 */
  degreeOverrides?: Record<number, string>;
  /** 所属色彩族 */
  familyId: ColorFamilyId;
  /** 出现在哪些训练难度档；空数组表示仅用于曲库、不进训练池 */
  tiers: DifficultyTier[];
}

const B: DifficultyTier = 'beginner';
const I: DifficultyTier = 'intermediate';
const E: DifficultyTier = 'expert';

/** C7alt 允许 b9 / #9 / #11 / b13 的任意非空组合；五音仍可省略 */
const ALT_DOMINANT_VARIANTS = [13, 15, 18, 20]
  .reduce<number[][]>(
    (sets, tone) => [...sets, ...sets.map((set) => [...set, tone])],
    [[]]
  )
  .slice(1)
  .map((tones) => [0, 4, 7, 10, ...tones]);

/**
 * 全量 quality 目录。按色彩族分组排列，族内按由简到繁。
 * 音程表描述实际练习排列；无根音排列另用 detectIntervals 声明完整识别定义。
 * tiers 派生出 DIFFICULTY_TIERS，保证训练池与这里逐项对应。
 */
export const QUALITY_CATALOG: ChordQualityMeta[] = [
  // 大三（Major / #FFC800）：三和弦 → 加音 / 六和弦 → 大七与自然延伸
  { id: 'maj', label: '', intervals: [0, 4, 7], familyId: 'major', tiers: [B, I, E] },
  { id: '6', label: '6', intervals: [0, 4, 7, 9], familyId: 'major', tiers: [I, E] },
  { id: 'add9', label: 'add9', intervals: [0, 4, 7, 14], familyId: 'major', tiers: [I, E] },
  { id: 'add11', label: 'add11', intervals: [0, 4, 7, 17], familyId: 'major', tiers: [I, E] },
  { id: 'maj7', label: 'maj7', intervals: [0, 4, 7, 11], familyId: 'major', tiers: [I, E] },
  { id: 'maj9', label: 'maj9', intervals: [4, 7, 11, 14], detectIntervals: [0, 4, 7, 11, 14], familyId: 'major', tiers: [E] },
  { id: '6/9', label: '6/9', intervals: [0, 4, 7, 9, 14], familyId: 'major', tiers: [E] },
  { id: 'maj13', label: 'maj13', intervals: [4, 11, 14, 21], detectIntervals: [0, 4, 7, 11, 14, 21], familyId: 'major', tiers: [E] },
  { id: 'maj7#11', label: 'maj7(#11)', intervals: [0, 4, 7, 11, 18], familyId: 'major', tiers: [E] },
  // 小三（Minor / #1CB0F6）：六 / 加音保留小三度；m(maj7) 使用大七度而非小七度
  { id: 'm', label: 'm', intervals: [0, 3, 7], familyId: 'minor', tiers: [B, I, E] },
  { id: 'm6', label: 'm6', intervals: [0, 3, 7, 9], familyId: 'minor', tiers: [I, E] },
  { id: 'madd9', label: 'm(add9)', intervals: [0, 3, 7, 14], familyId: 'minor', tiers: [I, E] },
  { id: 'm7', label: 'm7', intervals: [0, 3, 7, 10], familyId: 'minor', tiers: [I, E] },
  { id: 'm9', label: 'm9', intervals: [3, 7, 10, 14], detectIntervals: [0, 3, 7, 10, 14], familyId: 'minor', tiers: [E] },
  { id: 'm11', label: 'm11', intervals: [3, 10, 14, 17], detectIntervals: [0, 3, 7, 10, 14, 17], familyId: 'minor', tiers: [E] },
  {
    id: 'm13',
    label: 'm13',
    intervals: [3, 10, 14, 17, 21],
    detectIntervals: [0, 3, 7, 10, 14, 17, 21],
    familyId: 'minor',
    tiers: [I, E],
  },
  { id: 'mMaj7', label: 'm(maj7)', intervals: [0, 3, 7, 11], familyId: 'minor', tiers: [I, E] },
  { id: 'm7#5', label: 'm7(#5)', intervals: [0, 3, 8, 10], familyId: 'minor', tiers: [E] },
  { id: 'm9b13', label: 'm9(b13)', intervals: [3, 10, 14, 20], detectIntervals: [0, 3, 7, 10, 14, 20], familyId: 'minor', tiers: [E] },
  // 属七（Dominant / #FF7A00）：11 可省略三度；13 默认含 7、9、13，不默认含 11
  { id: '7', label: '7', intervals: [0, 4, 7, 10], familyId: 'dominant', tiers: [I, E] },
  { id: '9', label: '9', intervals: [4, 7, 10, 14], detectIntervals: [0, 4, 7, 10, 14], familyId: 'dominant', tiers: [E] },
  { id: '11', label: '11', intervals: [0, 7, 10, 14, 17], detectIntervals: [0, 4, 7, 10, 14, 17], familyId: 'dominant', tiers: [E] },
  { id: '13', label: '13', intervals: [4, 10, 14, 21], detectIntervals: [0, 4, 7, 10, 14, 21], familyId: 'dominant', tiers: [E] },
  { id: '7#11', label: '7(#11)', intervals: [0, 4, 10, 18], detectIntervals: [0, 4, 7, 10, 18], familyId: 'dominant', tiers: [E] },
  {
    id: '13#11',
    label: '13(#11)',
    intervals: [0, 4, 10, 14, 18, 21],
    detectIntervals: [0, 4, 7, 10, 14, 18, 21],
    familyId: 'dominant',
    tiers: [E],
  },
  // 变化 / 增（Altered / Aug / #FF2E63）：变化属与增和弦同族——
  // 它们共享"偏离自然泛音链"的听觉特质，统一用莓红编码
  { id: '7b9', label: '7(b9)', intervals: [0, 4, 10, 13], detectIntervals: [0, 4, 7, 10, 13], familyId: 'altered', tiers: [E] },
  { id: '7#9', label: '7(#9)', intervals: [0, 4, 10, 15], detectIntervals: [0, 4, 7, 10, 15], familyId: 'altered', tiers: [E] },
  { id: '7b13', label: '7(b13)', intervals: [0, 4, 10, 20], detectIntervals: [0, 4, 7, 10, 20], familyId: 'altered', tiers: [E] },
  {
    id: '13b9',
    label: '13(b9)',
    intervals: [4, 10, 13, 21],
    detectIntervals: [0, 4, 7, 10, 13, 21],
    familyId: 'altered',
    tiers: [E],
  },
  {
    id: '7alt',
    label: '7alt',
    intervals: [4, 10, 13, 20],
    detectIntervals: [0, 4, 10, 13, 20],
    detectVariants: ALT_DOMINANT_VARIANTS,
    familyId: 'altered',
    tiers: [E],
  },
  { id: 'aug', label: 'aug', intervals: [0, 4, 8], familyId: 'altered', tiers: [I, E] },
  { id: 'aug7', label: 'aug7', intervals: [0, 4, 8, 10], familyId: 'altered', tiers: [E] },
  { id: 'augMaj7', label: 'aug(maj7)', intervals: [0, 4, 8, 11], familyId: 'altered', tiers: [E] },
  { id: 'maj9#5', label: 'maj9(#5)', intervals: [0, 4, 8, 11, 14], familyId: 'altered', tiers: [E] },
  // 原 aug11 规范更名为 7#5#11：增五 + 小七 + 九 + 升十一，原名易与"挂四"混淆
  {
    id: '7#5#11',
    label: '7(#5,#11)',
    intervals: [0, 4, 8, 10, 14, 18],
    familyId: 'altered',
    tiers: [E],
  },
  // 减 / 半减（Dim / Half-Dim / #A855F7）：减七和弦的 9 半音是 bb7（C 根音拼作 Bbb），不是大六度 A
  { id: 'dim', label: 'dim', intervals: [0, 3, 6], familyId: 'diminished', tiers: [B, I, E] },
  { id: 'm7b5', label: 'm7(b5)', intervals: [0, 3, 6, 10], familyId: 'diminished', tiers: [I, E] },
  { id: 'dim7', label: 'dim7', intervals: [0, 3, 6, 9], degreeOverrides: { 9: 'bb7' }, familyId: 'diminished', tiers: [I, E] },
  {
    id: 'm11b5',
    label: 'm11(b5)',
    intervals: [3, 10, 17],
    detectIntervals: [0, 3, 6, 10, 17],
    familyId: 'diminished',
    tiers: [E],
  },
  { id: 'dimMaj7', label: 'dim(maj7)', intervals: [0, 3, 6, 11], familyId: 'diminished', tiers: [E] },
  // 挂留 / 开放（Sus / Open / #58CC02）：二度或四度替代三度，add 与 sus 不混用；
  // 四度叠置、So What 与强力和弦同样"没有明确大小倾向"，并入本族
  { id: 'sus2', label: 'sus2', intervals: [0, 2, 7], familyId: 'sus', tiers: [B, I, E] },
  { id: 'sus4', label: 'sus4', intervals: [0, 5, 7], familyId: 'sus', tiers: [B, I, E] },
  { id: '7sus4', label: '7sus4', intervals: [0, 5, 7, 10], familyId: 'sus', tiers: [E] },
  { id: '9sus4', label: '9sus4', intervals: [0, 5, 7, 14], familyId: 'sus', tiers: [I, E] },
  {
    id: '13sus4',
    label: '13sus4',
    intervals: [0, 5, 7, 10, 14, 21],
    detectIntervals: [0, 5, 7, 10, 14, 21],
    familyId: 'sus',
    tiers: [I, E],
  },
  // 非三度叠置：四度结构的 15 半音是 b10；So What 顶部以大三度封顶
  { id: 'quartal', label: 'q', intervals: [0, 5, 10, 15], degreeOverrides: { 15: 'b10' }, familyId: 'sus', tiers: [E] },
  { id: 'soWhat', label: '(So What)', intervals: [0, 5, 10, 15, 19], degreeOverrides: { 15: 'b10' }, familyId: 'sus', tiers: [E] },
  { id: '5', label: '5', intervals: [0, 7], familyId: 'sus', tiers: [I, E] },
];

/** quality → 元数据，O(1) 查询 */
export const CHORD_QUALITIES: Readonly<Record<string, ChordQualityMeta>> =
  Object.freeze(Object.fromEntries(QUALITY_CATALOG.map((q) => [q.id, q])));

/** 全部 quality id（顺序即目录声明顺序） */
export const ALL_QUALITY_IDS: string[] = QUALITY_CATALOG.map((q) => q.id);

/** 音色族 → 该族全部 quality id */
export const QUALITY_IDS_BY_FAMILY: Readonly<Record<ColorFamilyId, string[]>> = Object.freeze(
  COLOR_FAMILIES.reduce((acc, family) => {
    acc[family.id] = QUALITY_CATALOG.filter((q) => q.familyId === family.id).map((q) => q.id);
    return acc;
  }, {} as Record<ColorFamilyId, string[]>)
);

/** 右手音程表（兼容旧 voicing.QUALITY_RH） */
export const QUALITY_RH: Record<string, number[]> = Object.fromEntries(
  QUALITY_CATALOG.map((q) => [q.id, q.intervals])
);

/** 和弦符号后缀表（兼容旧 voicing.QUALITY_LABEL） */
export const QUALITY_LABEL: Record<string, string> = Object.fromEntries(
  QUALITY_CATALOG.map((q) => [q.id, q.label])
);

/** 右手堆叠音数：琶音时值规划按此值兜底，避免高音溢出到下一和弦 */
export const rightHandNoteCount = (quality: string): number =>
  CHORD_QUALITIES[quality]?.intervals.length ?? 0;

/**
 * 和弦音的拼写度数。度数决定字母（例如 #9 用 D#、b13 用 Ab），
 * 半音偏移决定实际音高；二者分开才能正确处理变化音与减七和弦。
 */
const DEFAULT_TONE_DEGREES: Record<number, string> = {
  0: '1', 2: '2', 3: 'b3', 4: '3', 5: '4', 6: 'b5', 7: '5', 8: '#5',
  9: '6', 10: 'b7', 11: '7', 13: 'b9', 14: '9', 15: '#9', 17: '11',
  18: '#11', 19: '12', 20: 'b13', 21: '13',
};

/** 由 quality + 相对根音的音级，查准确度数；非和弦音返回 undefined */
export function chordToneDegree(quality: string, offsetPc: number): string | undefined {
  const meta = CHORD_QUALITIES[quality];
  if (!meta) return undefined;
  const mod = (n: number): number => ((n % 12) + 12) % 12;
  const pc = mod(offsetPc);
  const offsets = [
    ...meta.intervals,
    ...(meta.detectIntervals ?? []),
    ...(meta.detectVariants ?? []).flat(),
  ];
  const offset = offsets.find((o) => mod(o) === pc);
  if (offset === undefined) return undefined;
  return meta.degreeOverrides?.[offset] ?? DEFAULT_TONE_DEGREES[offset];
}

/** 三档训练池（兼容旧 voicing.DIFFICULTY_TIERS，逐项由目录 tiers 派生） */
export const DIFFICULTY_TIERS: Record<DifficultyTier, string[]> = {
  beginner: QUALITY_CATALOG.filter((q) => q.tiers.includes(B)).map((q) => q.id),
  intermediate: QUALITY_CATALOG.filter((q) => q.tiers.includes(I)).map((q) => q.id),
  expert: QUALITY_CATALOG.filter((q) => q.tiers.includes(E)).map((q) => q.id),
};

/**
 * 取 quality 所属的「入门档」：包含它的最低一档。
 * 训练池是层层包含的（maj 同时在 B/I/E），玩家弹了 maj7 就该进「中等」而不是「专家」，
 * 所以取 DIFFICULTY_ORDER 里第一个包含它的档；不在任何训练池（如曲库专用）返回 undefined。
 */
export function tierOfQuality(id: string): DifficultyTier | undefined {
  const meta = CHORD_QUALITIES[id];
  if (!meta) return undefined;
  return DIFFICULTY_ORDER.find((tier) => meta.tiers.includes(tier));
}

/**
 * 自由弹奏点「练习」时的落地档位：在 tierOfQuality 之上加一条教学判断——
 * 挂留不能被当成新手入口。三度被二度 / 四度顶掉，听感上「没有大小倾向」，
 * 得先听过 maj / m 才能分辨它到底悬在哪，所以 sus2 / sus4 这类原本落在新手池的，
 * 一律推到中等；7sus4 这类只在中上一档出现的，仍按它自己的档走。
 * 其余和弦不干预：三和弦 → 新手，七和弦 → 中等，九和弦与变化音 → 专家。
 */
export function entryTierForQuality(id: string): DifficultyTier | undefined {
  const base = tierOfQuality(id);
  if (!base) return undefined;
  const fam = familyOfQuality(id);
  if (fam === 'sus' && base === 'beginner' && DIFFICULTY_TIERS.intermediate.includes(id)) {
    return 'intermediate';
  }
  return base;
}

/** 取 quality 元数据；未知 id 返回 undefined */
export function getQualityMeta(id: string): ChordQualityMeta | undefined {
  return CHORD_QUALITIES[id];
}

/** 取 quality 所属色彩族；未知 quality 返回 undefined */
export function familyOfQuality(id: string): ColorFamilyId | undefined {
  return CHORD_QUALITIES[id]?.familyId;
}

/** 取色彩族描述 */
export function getColorFamily(id: ColorFamilyId): ChordColorFamily | undefined {
  return COLOR_FAMILIES.find((f) => f.id === id);
}

/**
 * 旧版八族 id → 六族 id 的平滑映射（用于本地存储兼容）。
 * 八族时代的 quartal / power 已并入 sus，augmented 已并入 altered；
 * 读到旧缓存时按此表映射，用户筛选意图不丢；无法识别的值由调用方回落为 'all'。
 */
export const LEGACY_FAMILY_MAP: Readonly<Record<string, ColorFamilyId>> = Object.freeze({
  major: 'major',
  minor: 'minor',
  dominant: 'dominant',
  sus: 'sus',
  diminished: 'diminished',
  augmented: 'altered',
  quartal: 'sus',
  power: 'sus',
});

/** 按筛选条件取 quality 列表；族为 'all' 时按难度档过滤全部 */
export function qualitiesForFilter(
  family: ColorFilterId,
  tier: DifficultyTier
): string[] {
  const pool = DIFFICULTY_TIERS[tier];
  if (family === 'all') return [...pool];
  const familySet = new Set(QUALITY_IDS_BY_FAMILY[family]);
  return pool.filter((id) => familySet.has(id));
}

/** 按多个色彩族取 quality 并集；沿用目录顺序（族内由简到繁），供多选族练习使用 */
export function qualitiesForFamilies(
  families: ColorFilterId[],
  tier: DifficultyTier
): string[] {
  if (families.length === 0 || families.includes('all')) return [...DIFFICULTY_TIERS[tier]];
  const wanted = new Set(families as ColorFamilyId[]);
  return DIFFICULTY_TIERS[tier].filter((id) => {
    const fam = familyOfQuality(id);
    return fam !== undefined && wanted.has(fam);
  });
}
