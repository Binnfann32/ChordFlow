/**
 * 力度与情感表达：把音乐理论的力度记号、乐句轮廓与和声功能
 * 映射到项目已有的 0~1 归一化 velocity 流水线（rhythm.ts → audio.ts gainCurve）。
 *
 * 约束：
 * - 力度只作为独立字段，绝不写入 symbol / roman。roman 含中文注解与副属标记，
 *   调性筛选明确不解析它，塞入力度记号会破坏教学标注。
 * - 最终力度留在 rhythm.ts 的 [0.35, 0.98] 区间，避免采样层路由与增益曲线失配。
 */

/** 记谱力度记号（由弱到强） */
export type DynamicsLevel = 'pp' | 'p' | 'mp' | 'mf' | 'f' | 'ff';

/** 乐句力度轮廓 */
export type DynamicsContour = 'static' | 'crescendo' | 'diminuendo' | 'swell';

/** 情感性格：决定基准力度与乐句轮廓，是「情感表达」的数据入口 */
export type DynamicsMood =
  | 'dreamy'
  | 'tender'
  | 'warm'
  | 'wistful'
  | 'bright'
  | 'solemn'
  | 'yearning'
  | 'driving'
  | 'passionate'
  | 'triumphant';

/** 力度记号 → 归一化力度（贴合 rhythm.ts 既有 [0.35, 0.98] 区间） */
export const DYNAMICS_LEVEL_VALUE: Record<DynamicsLevel, number> = {
  // 弱奏基准上抬：给渐弱 / swell 的负轮廓留空间，避免整条进行撞在 0.35 地板上
  pp: 0.46,
  p: 0.56,
  mp: 0.66,
  mf: 0.76,
  f: 0.88,
  ff: 0.96,
};

export const DYNAMICS_LEVELS: DynamicsLevel[] = ['pp', 'p', 'mp', 'mf', 'f', 'ff'];

export const DYNAMICS_CONTOURS: DynamicsContour[] = ['static', 'crescendo', 'diminuendo', 'swell'];

export const DYNAMICS_MOODS: DynamicsMood[] = [
  'dreamy', 'tender', 'warm', 'wistful', 'bright',
  'solemn', 'yearning', 'driving', 'passionate', 'triumphant',
];

export const DYNAMICS_LEVEL_LABEL: Record<DynamicsLevel, string> = {
  pp: '很弱',
  p: '弱',
  mp: '中弱',
  mf: '中强',
  f: '强',
  ff: '很强',
};

export const DYNAMICS_CONTOUR_LABEL: Record<DynamicsContour, string> = {
  static: '平稳',
  crescendo: '渐强',
  diminuendo: '渐弱',
  swell: '起伏',
};

export const DYNAMICS_MOOD_LABEL: Record<DynamicsMood, string> = {
  dreamy: '梦幻',
  tender: '温柔',
  warm: '温暖',
  wistful: '惆怅',
  bright: '明亮',
  solemn: '庄重',
  yearning: '渴望',
  driving: '律动',
  passionate: '热烈',
  triumphant: '昂扬',
};

/** 情感 →（基准力度，乐句轮廓） */
export const MOOD_DYNAMICS: Record<DynamicsMood, { base: DynamicsLevel; contour: DynamicsContour }> = {
  dreamy: { base: 'pp', contour: 'swell' },
  tender: { base: 'p', contour: 'swell' },
  warm: { base: 'mp', contour: 'swell' },
  wistful: { base: 'mp', contour: 'diminuendo' },
  bright: { base: 'mf', contour: 'static' },
  solemn: { base: 'mf', contour: 'swell' },
  yearning: { base: 'mp', contour: 'crescendo' },
  driving: { base: 'mf', contour: 'crescendo' },
  passionate: { base: 'f', contour: 'crescendo' },
  triumphant: { base: 'f', contour: 'crescendo' },
};

/** 单个和弦的力度标注（独立于 symbol / roman） */
export interface ChordDynamics {
  level?: DynamicsLevel;
  /** 和弦内力度轮廓 */
  contour?: DynamicsContour;
  /** 记谱重音（sforzando 式强调） */
  accent?: boolean;
}

/** 整条进行的力度 / 情感标注 */
export interface ProgressionDynamics {
  mood?: DynamicsMood;
  base?: DynamicsLevel;
  /** 跨整条进行的乐句轮廓 */
  contour?: DynamicsContour;
}

type HarmonyFunction = 'tonic' | 'subdominant' | 'dominant' | 'other';

/**
 * 从罗马数字分析串判断和声功能。忽略中文注解与转位后缀，只取开头的功能标记。
 * 相比旧版「仅看开头字母、带 b/# 一律 other」，本版补上三类真实张力：
 *   - 副属与替代属：V7/vi、V7alt/ii、bII13、bVII13、subV7/V；
 *   - 借用的下属：iv、iv6、N6（那不勒斯六和弦）；
 *   - 大调里带七的副属级：VI7alt、III7alt、I7#9（分别指向 II / VI / IV）。
 * 这些位置都该推力度，不该被埋进 other。
 */
export function harmonyFunction(roman: string): HarmonyFunction {
  const s = roman.trim();
  // 中文注解前的斜杠副属：V7b9/vi、V7alt/ii —— 取斜杠前的目标级判断
  const head = s.split('/')[0].trim().match(/^([b#]?)([ivIV]+)(.*)$/);
  if (!head) return 'other';
  const prefix = head[1];
  const romanPart = head[2].toLowerCase();
  const suffix = head[3]; // 7、7alt、9、6 等；忽略中文注解

  // 副属标记：斜杠后跟罗马级数（V7/vi、subV7/V）才算；
  // V6/5、I4/2 这类斜杠是转位标记，按前面的级数本身判断
  const slashTarget = s.includes('/') ? s.slice(s.indexOf('/') + 1).trim() : '';
  if (/^[ivIV]{1,3}/.test(slashTarget)) return 'dominant';

  // 替代属与后门属：bII、bVII（降号前缀 + 罗马级数）
  if (prefix === 'b' && (romanPart === 'ii' || romanPart === 'vii')) return 'dominant';

  // 那不勒斯六和弦 N6（部分曲库直接写 N6）
  if (/^N\s*6/i.test(s)) return 'subdominant';

  // 借用小调下属 iv / iv6，以及小五级 v9（柔和，不按属功能加力）
  if (prefix === '' && romanPart === 'iv') return 'subdominant';
  if (prefix === '' && romanPart === 'v' && /^9/.test(suffix)) return 'other';

  // 带七的大调副属级：VI7alt / III7alt / I7#9（suffix 以 7 或 9 开头）
  if (prefix === '' && /^7|^9/.test(suffix) && ['i', 'iii', 'vi'].includes(romanPart)) {
    return 'dominant';
  }

  // 变音级（bVI / bIII / #IV 等）保持 other：有色彩但不强推解决
  if (prefix) return 'other';

  if (romanPart === 'vii' || romanPart === 'v') return 'dominant';
  if (romanPart === 'ii') return 'subdominant';
  // i / iii / vi 主功能族（精确匹配，避免 'iii' 被 'ii' 前缀吞掉）
  if (romanPart === 'i' || romanPart === 'iii' || romanPart === 'vi') return 'tonic';
  return 'other';
}

/**
 * 按和声功能推导每个和弦的力度记号（相对强弱）。
 *
 * 只负责「这个和弦在功能上该多重」：属功能张力 +1，下属过渡 -1，主功能保持。
 * 乐句级的渐强 / 渐弱 / 起伏不再在这里重复计算——那由 dynamicsVelocity 的
 * phraseShape 按整条进行进度统一叠加。旧版在这里还按首 / 末位置调级并把
 * crescendo 末和弦锁成 ff，与 dynamicsVelocity 的轮廓形成双重叠加，
 * 导致起句撞 0.35 地板、结尾顶 0.98 天花板，动态被压平。
 */
export function inferChordLevel(
  roman: string,
  _index: number,
  _count: number,
  base: DynamicsLevel,
  _contour: DynamicsContour
): DynamicsLevel {
  const fn = harmonyFunction(roman);
  let idx = DYNAMICS_LEVELS.indexOf(base);
  if (fn === 'dominant') idx += 1;
  else if (fn === 'subdominant') idx -= 1;
  return DYNAMICS_LEVELS[Math.min(DYNAMICS_LEVELS.length - 1, Math.max(0, idx))];
}

function contourShape(contour: DynamicsContour, p: number): number {
  const t = Math.min(1, Math.max(0, p));
  switch (contour) {
    case 'crescendo': return -0.13 + 0.26 * t;
    case 'diminuendo': return 0.13 - 0.26 * t;
    case 'swell': return -0.10 + 0.23 * 4 * t * (1 - t);
    default: return 0;
  }
}

export interface DynamicsContext {
  chord?: ChordDynamics;
  phrase?: ProgressionDynamics;
  index: number;
  count: number;
}

/**
 * 由节奏型基础力度合成最终 velocity。
 * - 力度记号决定主体音量；
 * - 节奏型内部差异（如 short 的第二击更轻）保留为小幅偏移；
 * - 和弦内轮廓与进行级轮廓分别按各自进度叠加；
 * - 结果钳制在 [0.35, 0.98]，与采样层路由一致。
 */
export function dynamicsVelocity(
  base: number,
  ctx: DynamicsContext,
  offsetBeats: number,
  totalBeats: number
): number {
  const level = ctx.chord?.level ?? ctx.phrase?.base ?? 'mf';
  // 节奏型内部的强弱差适度放大（0.35 → 0.7），让短促 / 附点的第二击可闻，
  // 但仍压缩一半，不让它盖过和声功能与乐句轮廓的主体动态
  const rhythmShade = (base - 0.75) * 0.7;
  const p = totalBeats > 0 ? Math.min(1, Math.max(0, offsetBeats / totalBeats)) : 0;
  const chordShape = contourShape(ctx.chord?.contour ?? 'static', p);
  const phraseShape = contourShape(
    ctx.phrase?.contour ?? 'static',
    ctx.count > 0 ? (ctx.index + p) / ctx.count : p
  );
  const accent = ctx.chord?.accent ? 0.09 : 0;
  return Math.min(
    0.98,
    Math.max(0.35, DYNAMICS_LEVEL_VALUE[level] + rhythmShade + chordShape + phraseShape + accent)
  );
}
