/** 全局配置与 localStorage 持久化（键名遵循 PRD 2.3） */
import type { Progression } from './data/progressions';
import type { DifficultyTier } from './voicing';
import { COLOR_FAMILIES, LEGACY_FAMILY_MAP, type ColorFilterId } from './chordCatalog';
import { isMetronomeStyle, type MetronomeStyle } from './metronome';
import { clampBeats, isValidMeter, isValidRhythm, normalizeRhythm } from './rhythm';
import { BPM_LIMIT, clampBpm } from './constants';
import type { Locale } from './i18n';

export type { DifficultyTier };

export type Timbre = 'rhodes' | 'brass' | 'sine' | 'dx7ep' | 'moogep';

/** 全局界面缩放档位：80% / 100% / 115% / 130%（与系统显示缩放叠加） */
export type UiScale = 0.8 | 1 | 1.15 | 1.3;

/** 音频缓冲策略：low = 低延迟（interactive）；stable = 更大缓冲（请求约 50ms，外接声卡偶发爆音时用） */
export type AudioBufferMode = 'low' | 'stable';

/** 存档里认得的缩放档位（旧档 150% / 200% 会在读档时折算到 130%，不再提供） */
export const UI_SCALES: readonly UiScale[] = [0.8, 1, 1.15, 1.3];

/** 单和弦练习策略：同根音换色彩 / 同色彩换根音 / 固定手型换色彩 / 同一和弦扫手型 */
export type IsoSubmode = 'sameRoot' | 'fixedQuality' | 'fixedShape' | 'variantScan';

/** 单和弦换根音时的扫描顺序：顺序 / 随机 / 四度圈 */
export type IsoCycle = 'seq' | 'random' | 'circle4';

/** 判定模式三档：宽松（可按八度）/ 严格（绝对音高一致）/ 变态（同严格，错键的音整体向下滑音） */
export type JudgeMode = 'lenient' | 'strict' | 'brutal';
/** 经过音加花宽容（P1）：off=只保留达标后收尾宽容；passing=额外宽容 120ms 内的轻触过渡音 */
export type OrnamentTolerance = 'off' | 'passing';

export const STORAGE_KEY = 'rnb_chord_trainer_v2_state';
const LEGACY_STORAGE_KEY = 'rnb_chord_trainer_v1_state';

/** 数据格式版本：结构变化时递增，通过 MIGRATIONS 做字段级升级 */
export const STATE_VERSION = 3;

/** 缩放档位读档迁移：只接受 UI_SCALES 内的值；旧的 150% / 200% 折算到 130%，其它非法值回落到 100% */
function migrateUiScale(raw: unknown): UiScale {
  const n = Number(raw);
  if (UI_SCALES.includes(n as UiScale)) return n as UiScale;
  if (n > 1.15) return 1.3;
  return 1;
}

/** 判定模式读档迁移：认新字段 judgeMode；旧存档只有 strictInversion 布尔（true → 严格，false → 宽松） */
function parseJudgeMode(parsed: Record<string, unknown>): JudgeMode {
  const raw = parsed.judgeMode;
  if (raw === 'lenient' || raw === 'strict' || raw === 'brutal') return raw;
  return parsed.strictInversion ? 'strict' : 'lenient';
}

/** 检测到旧版本本地数据并已自动迁移时为 true，供界面提示用户 */
export let legacyStateFound = false;

export interface AppState {
  /** 数据格式版本；由 loadState 写入、saveState 持久化 */
  version: number;
  theme: 'light' | 'dark';
  /** 新手引导是否已看过：仅首次自动弹出，配置页可手动重开 */
  onboardingDone: boolean;
  uiScale: UiScale; // 全局界面缩放档位（与系统显示缩放叠加）
  /** 顶部控制舱固定显示：开启后主卡区域随之下移，关闭则恢复悬停展开 */
  podPinned: boolean;
  /** 计时器在屏幕上的停靠位置（视口像素），null = 默认左上角 */
  timerPosition: { x: number; y: number } | null;
  /** 今日 30 分钟倒计时进度：日期（本地 YYYY-MM-DD）+ 剩余秒数；跨日自动重置 */
  timerDay: string;
  timerRemaining: number;
  timerRunning: boolean;
  timerAutoPaused: boolean;
  locale: Locale; // 界面语言
  timbre: Timbre; // 演示与演奏音色
  keyboardSize: 25 | 37 | 49 | 61 | 88;
  octaveShift: number; // 键盘显示八度 -2 ~ +2
  previewOctaveShift: number; // 示范音/进行演示播放八度 -2 ~ +2
  transposeSemitones: number; // -6 ~ +6
  /** BPM 硬性区间由 constants.ts 的 BPM_LIMIT 冻结，禁止运行时放宽 */
  bpm: number; // BPM_LIMIT.MIN ~ BPM_LIMIT.MAX
  metronomeEnabled: boolean;
  metronomeStyle: MetronomeStyle; // 节拍类型：关 / 经典滴答 / Neo-Soul 摇摆 / 标准四四拍 / Trap 律动鼓组 / UKG 2-Step 鼓组
  drumLevelDb: number; // 鼓组总线电平（dB）：-20 ~ -0.8，默认 -8，仅影响鼓组档
  instrumentLevelDb: number; // 乐器总线电平（dB）：-20 ~ 0，默认 -1.5，涵盖键盘、示范音与启动音乐
  audioOutputId: string; // 音频输出设备 id；'' = 系统默认，由浏览器 setSinkId 应用
  audioBufferMode: AudioBufferMode; // 音频缓冲：低延迟 / 稳定（下次启动创建 AudioContext 时生效）
  autoRampBpm: boolean;
  blindEarMode: boolean;
  /** 判定模式三档（旧存档的 strictInversion 布尔会在读档时迁移过来） */
  judgeMode: JudgeMode;
  /** 经过音宽容档位：off / passing；新手档运行时强制不生效 */
  ornamentTolerance: OrnamentTolerance;
  rootFallback: boolean; // 有限音域根音兜底（默认开；关闭后退回强制宽松）
  showFingering: boolean; // 琴键指法参考徽章（新手可关）
  showFamilyTag: boolean; // 答对后短暂提示品质所属色彩族（默认关）
  /**
   * 跨环节智能引导「猜」总开关（默认开）：
   * 自由弹奏猜分解和弦 → 引导进单和弦；单和弦超量巩固 → 引导进和弦进行。
   * 一个开关统管两处，用户不必分别设置。
   */
  guessEnabled: boolean;
  /** 识谱练习 L2 节奏读谱：默认开，用户可在配置页关闭并持久化 */
  scoreTimingEnabled: boolean;
  /** 识谱训练模式小节重复：本小节弹对 N 遍再前进（0 = 关闭，逐音前进；1-8 = 每小节重复 N 遍） */
  scoreMeasureRepeatTarget: number;
  /** 识谱小节重复·容错模式：默认关；开启后弹错只需该音弹对即可逐音前进，不必整节零错误重来 */
  scoreMeasureLenient: boolean;
  /** 首次交互的启动欢迎曲：默认开，用户可在配置页关闭并持久化 */
  startupJingleEnabled: boolean;
  velocityCurve: 'soft' | 'linear' | 'hard'; // MIDI 力度曲线适配
  difficultyTier: DifficultyTier; // 单和弦训练难度档（默认中等）
  /** 单和弦弹对后的巩固次数：连对 N 次自动切换下一题（0 = 弹对即切，0-8） */
  isoStreakTarget: number;
  /** 同色彩换根音模式自选的色彩族（可多选 2 个以上）；含 all = 不限制，由难度池游标决定 */
  isoColorFamilies: ColorFilterId[];
  /** 单和弦练习策略：记忆上次选择，启动即恢复（此前每次启动都退回「同根音」） */
  isoSubmode: IsoSubmode;
  /** 单和弦换根音扫描顺序：与策略一起记忆，属于同一套练习配置 */
  isoCycle: IsoCycle;
  /** 进行模式调性筛选：-1 = 全部主音；mode = all/major/minor */
  progKeyTonic: number;
  progKeyMode: 'all' | 'major' | 'minor';
  customProgressions: Progression[];
  /** 启动时恢复上次停留的训练模式；节拍器运行态不在此列（每次启动从「关」开始） */
  lastMode: 'free' | 'isolated' | 'progression' | 'score' | 'follow';
  /** 上次选择的和弦进行 id（恢复进行模式界面时同步恢复选曲） */
  lastProgressionId: string;
  /** 首次进入和弦进行时是否已提示过开启节拍器（只提示一次，绝不替用户起拍） */
  progressionMetronomeHintSeen: boolean;
  /** 每套进行记忆的 BPM（换曲自动恢复上次速度；键 = progression.id） */
  bpmMemory: Record<string, number>;
  /** Neo-Soul 究极包解锁标记（解锁真源 = stats 打卡日期 ≥3 天，此处仅缓存） */
  neoSoulUnlocked: boolean;
  /** 「You got the flow」彩蛋是否已出现过（整轮完成 / 首次解开惩罚，只弹一次） */
  flowEasterEggSeen: boolean;
}

export const DEFAULT_STATE: AppState = {
  version: STATE_VERSION,
  theme: 'dark', // 默认暗模式；用户切换后由本地存储记忆
  onboardingDone: false,
  uiScale: 1,
  podPinned: true,
  timerPosition: null,
  timerDay: '',
  timerRemaining: 1800,
  timerRunning: false,
  timerAutoPaused: false,
  locale: 'chs',
  timbre: 'rhodes',
  keyboardSize: 61,
  octaveShift: 0,
  previewOctaveShift: 0,
  transposeSemitones: 0,
  bpm: 65,
  metronomeEnabled: false,
  metronomeStyle: 'off',
  drumLevelDb: -8,
  instrumentLevelDb: -1.5,
  audioOutputId: '',
  audioBufferMode: 'low',
  autoRampBpm: false,
  blindEarMode: false,
  judgeMode: 'lenient',
  ornamentTolerance: 'off',
  rootFallback: true,
  showFingering: true,
  showFamilyTag: false,
  guessEnabled: true,
  scoreTimingEnabled: true,
  scoreMeasureRepeatTarget: 0,
  scoreMeasureLenient: false,
  startupJingleEnabled: true,
  velocityCurve: 'linear',
  difficultyTier: 'beginner',
  isoStreakTarget: 5,
  isoColorFamilies: ['all'],
  isoSubmode: 'sameRoot',
  isoCycle: 'seq',
  progKeyTonic: -1,
  progKeyMode: 'all',
  customProgressions: [],
  lastMode: 'isolated',
  lastProgressionId: '',
  progressionMetronomeHintSeen: false,
  bpmMemory: {},
  neoSoulUnlocked: false,
  flowEasterEggSeen: false,
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * 色彩族筛选值兜底：非法值回落为 all。
 * 旧版八族的 id 走 LEGACY_FAMILY_MAP 平滑映射到六族
 * （quartal / power → sus，augmented → altered），避免旧缓存直接失效。
 */
function isColorFilter(v: unknown): ColorFilterId {
  if (v === 'all') return 'all';
  if (typeof v !== 'string') return 'all';
  const mapped = LEGACY_FAMILY_MAP[v];
  if (mapped) return mapped;
  return COLOR_FAMILIES.some((f) => f.id === v) ? (v as ColorFilterId) : 'all';
}

/**
 * 多选色彩族兜底：接受新数组与旧单值；逐项白名单校验，空结果回落 ['all']。
 * 'all' 与其它族并存时收敛为 ['all']，避免出现「全部 + 属七」的含混状态。
 */
function parseColorFilters(raw: unknown): ColorFilterId[] {
  const values = Array.isArray(raw) ? raw : [raw];
  const cleaned = values.map(isColorFilter).filter((v, i, arr) => arr.indexOf(v) === i);
  if (cleaned.length === 0) return ['all'];
  if (cleaned.includes('all')) return ['all'];
  return cleaned;
}

/** 根音筛选值兜底：-1 表示全部，0~11 为音级 */
function rootOrAll(v: unknown): number {
  if (v === -1 || v === undefined || v === null || v === 'all') return -1;
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 0 && n <= 11 ? n : -1;
}

/** 音量电平兜底：非法值回落各自默认值，按给定步长取整并钳制范围 */
function levelDbOr(v: unknown, fallback: number, max: number, step: number): number {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return clamp(Math.round(n / step) * step, -20, max);
}

function roundDb(n: number): number {
  return Math.round(n * 10) / 10;
}

/** 鼓组电平兜底：-20 ~ -0.8dB（步长 0.2），非法值回落默认 -8 */
function drumLevelOr(v: unknown): number {
  return roundDb(levelDbOr(v, -8, -0.8, 0.2));
}

/** 乐器电平兜底：-20 ~ 0dB（步长 0.1），非法值回落默认 -1.5 */
function instrumentLevelOr(v: unknown): number {
  return roundDb(levelDbOr(v, -1.5, 0, 0.1));
}

function validChord(c: unknown): boolean {
  if (!c || typeof c !== 'object') return false;
  const s = c as Record<string, unknown>;
  return (
    typeof s.symbol === 'string' &&
    typeof s.roman === 'string' &&
    typeof s.root === 'string' &&
    typeof s.quality === 'string' &&
    isValidMeter(s.meter) &&
    isValidRhythm(s.rhythm) &&
    clampBeats(Number(s.beats)) === Number(s.beats)
  );
}

/** 读档前把自定义进行里旧版节奏型键名迁移到当前键名；其它字段保持原样交由 validChord 校验 */
function normalizeCustomProgression(p: unknown): unknown {
  if (!p || typeof p !== 'object') return p;
  const rec = p as Record<string, unknown>;
  if (!Array.isArray(rec.chords)) return p;
  return {
    ...rec,
    chords: rec.chords.map((ch) => {
      if (!ch || typeof ch !== 'object') return ch;
      const c = ch as Record<string, unknown>;
      const rhythm = normalizeRhythm(c.rhythm);
      return rhythm ? { ...c, rhythm } : ch;
    }),
  };
}

/** 字段级迁移表：键为来源版本，只处理结构性变化；字段值兜底统一交给 parseState */
const MIGRATIONS: Record<number, (s: Record<string, unknown>) => Record<string, unknown>> = {
  // v1 → v2：字段名保持一致；历史音色 id（dx7 / fm / organ）由 parseState 统一映射
  1: (s) => ({ ...s }),
  // v2 → v3：乐器音量默认值从 -0.8dB 调整为 -1.5dB；旧存档里停在旧默认值的记录迁到新默认
  2: (s) => (s.instrumentLevelDb === -0.8 ? { ...s, instrumentLevelDb: -1.5 } : s),
};

function safeParseObject(raw: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** 逐字段校验 / 兜底：任何非法或缺失字段回退默认值，未知字段直接丢弃 */
function parseState(raw: Record<string, unknown>): AppState {
  const parsed = raw as Partial<AppState>;
  // 旧版节奏型键名（strumUp / strumDown）在读档时按实际方向迁移到 rollDown / rollUp，
  // 迁移后再做白名单校验，避免旧自定义进行整条被过滤掉
  const rawCustom: unknown[] = Array.isArray(parsed.customProgressions)
    ? (parsed.customProgressions as unknown[])
    : [];
  const custom: Progression[] = rawCustom
    .map(normalizeCustomProgression)
    .filter((p): p is Progression => {
      if (!p || typeof p !== 'object') return false;
      const rec = p as Record<string, unknown>;
      return (
        typeof rec.id === 'string' &&
        Array.isArray(rec.chords) &&
        (rec.chords as unknown[]).every(validChord)
      );
    });
    const rawTimbre = String(parsed.timbre ?? '');
    return {
      version: STATE_VERSION,
      theme: parsed.theme === 'light' ? 'light' : 'dark',
      onboardingDone: !!parsed.onboardingDone,
      // 老存档里的 150% / 200% 会把整个布局撑到变形，统一回落到当前最高档 130%
      uiScale: migrateUiScale(parsed.uiScale),
      podPinned: parsed.podPinned === undefined ? true : !!parsed.podPinned,
      timerPosition:
        parsed.timerPosition && Number.isFinite(parsed.timerPosition.x) && Number.isFinite(parsed.timerPosition.y)
          ? { x: parsed.timerPosition.x, y: parsed.timerPosition.y }
          : null,
      timerDay: typeof parsed.timerDay === 'string' ? parsed.timerDay : '',
      timerRemaining: (() => {
        const n = Number(parsed.timerRemaining);
        return Number.isFinite(n) ? clamp(Math.round(n), 0, 1800) : 1800;
      })(),
      timerRunning: parsed.timerRunning === true,
      timerAutoPaused: parsed.timerAutoPaused === true,
      // 旧版语言码迁移：zh-CN → chs、en-US → en（与 i18n.normalizeLocaleCode 保持一致）
      locale:
        typeof parsed.locale === 'string' && parsed.locale
          ? parsed.locale === 'zh-CN' || parsed.locale === 'en-US'
            ? parsed.locale === 'zh-CN'
              ? 'chs'
              : 'en'
            : parsed.locale
          : 'chs',
      timbre:
        // 历史音色 id 迁移：dx7 / fm（旧 FM 钢琴）→ dx7ep（采样版 E.Piano）；
        // organ（FM 风琴）已由同位置的减法铜管 brass 取代
        rawTimbre === 'dx7' || rawTimbre === 'fm'
          ? 'dx7ep'
          : rawTimbre === 'organ'
            ? 'brass'
            : parsed.timbre === 'brass' ||
                parsed.timbre === 'sine' ||
                parsed.timbre === 'dx7ep' ||
                parsed.timbre === 'moogep'
              ? parsed.timbre
              : 'rhodes',
      keyboardSize:
        parsed.keyboardSize === 25 ||
        parsed.keyboardSize === 37 ||
        parsed.keyboardSize === 49 ||
        parsed.keyboardSize === 61 ||
        parsed.keyboardSize === 88
          ? parsed.keyboardSize
          : 61,
      octaveShift: clamp(Number(parsed.octaveShift ?? 0) | 0, -2, 2),
      previewOctaveShift: clamp(Number(parsed.previewOctaveShift ?? 0) | 0, -2, 2),
      transposeSemitones: clamp(Number(parsed.transposeSemitones ?? 0) | 0, -6, 6),
      bpm: clampBpm(Number(parsed.bpm ?? DEFAULT_STATE.bpm) || 65),
      // 节拍器运行态不持久化：每次启动都从「关」开始，仅由 ▶ 手动起拍
      metronomeEnabled: false,
      metronomeStyle: isMetronomeStyle(parsed.metronomeStyle) ? parsed.metronomeStyle : 'off',
      drumLevelDb: drumLevelOr(parsed.drumLevelDb),
      instrumentLevelDb: instrumentLevelOr(parsed.instrumentLevelDb),
      audioOutputId: typeof parsed.audioOutputId === 'string' ? parsed.audioOutputId : '',
      audioBufferMode: parsed.audioBufferMode === 'stable' ? 'stable' : 'low',
      autoRampBpm: !!parsed.autoRampBpm,
      blindEarMode: !!parsed.blindEarMode,
      judgeMode: parseJudgeMode(raw),
      // 变态判定与经过音宽容互斥：旧存档若两者同时为真，保留变态并关闭经过音
      ornamentTolerance:
        parseJudgeMode(raw) !== 'brutal' && parsed.ornamentTolerance === 'passing' ? 'passing' : 'off',
      rootFallback: parsed.rootFallback === undefined ? true : !!parsed.rootFallback,
      showFingering: parsed.showFingering === undefined ? true : !!parsed.showFingering,
      showFamilyTag: !!parsed.showFamilyTag,
      // 旧字段 arpeggioGuessEnabled 迁移到统一的 guessEnabled：只有显式 false 才视为关闭
      guessEnabled:
        parsed.guessEnabled !== undefined
          ? !!parsed.guessEnabled
          : (parsed as Record<string, unknown>).arpeggioGuessEnabled !== false,
      scoreTimingEnabled:
        parsed.scoreTimingEnabled === undefined ? true : !!parsed.scoreTimingEnabled,
      scoreMeasureRepeatTarget: clamp(
        Math.round(Number(parsed.scoreMeasureRepeatTarget ?? 0)) || 0,
        0,
        8
      ),
      scoreMeasureLenient: !!parsed.scoreMeasureLenient,
      startupJingleEnabled:
        parsed.startupJingleEnabled === undefined ? true : !!parsed.startupJingleEnabled,
      velocityCurve:
        parsed.velocityCurve === 'soft' || parsed.velocityCurve === 'hard'
          ? parsed.velocityCurve
          : 'linear',
      difficultyTier:
        parsed.difficultyTier === 'beginner' || parsed.difficultyTier === 'expert'
          ? parsed.difficultyTier
          : 'intermediate',
      isoStreakTarget: clamp(Math.round(Number(parsed.isoStreakTarget ?? 5)) || 5, 0, 8),
      isoSubmode:
        parsed.isoSubmode === 'fixedQuality' ||
        parsed.isoSubmode === 'fixedShape' ||
        parsed.isoSubmode === 'variantScan'
          ? parsed.isoSubmode
          : 'sameRoot',
      isoCycle:
        parsed.isoCycle === 'random' || parsed.isoCycle === 'circle4' ? parsed.isoCycle : 'seq',
      isoColorFamilies: parseColorFilters(
        (parsed as Record<string, unknown>).isoColorFamilies ??
          (parsed as Record<string, unknown>).isoColorFamily
      ),
      progKeyTonic: rootOrAll(parsed.progKeyTonic),
      progKeyMode:
        parsed.progKeyMode === 'major' || parsed.progKeyMode === 'minor'
          ? parsed.progKeyMode
          : 'all',
      neoSoulUnlocked: !!parsed.neoSoulUnlocked,
      flowEasterEggSeen: !!parsed.flowEasterEggSeen,
      lastMode:
        parsed.lastMode === 'free' ||
        parsed.lastMode === 'progression' ||
        parsed.lastMode === 'isolated' ||
        parsed.lastMode === 'score' ||
        parsed.lastMode === 'follow'
          ? parsed.lastMode
          : 'isolated',
      lastProgressionId: typeof parsed.lastProgressionId === 'string' ? parsed.lastProgressionId : '',
      progressionMetronomeHintSeen: !!parsed.progressionMetronomeHintSeen,
      customProgressions: custom,
      bpmMemory:
        parsed.bpmMemory && typeof parsed.bpmMemory === 'object' && !Array.isArray(parsed.bpmMemory)
          ? Object.fromEntries(
              Object.entries(parsed.bpmMemory).flatMap(([k, v]) => {
                const n = Math.round(Number(v));
                return n >= BPM_LIMIT.MIN && n <= BPM_LIMIT.MAX ? [[k, n]] : [];
              })
            )
          : {},
    };
}

/**
 * 读取状态：旧版本数据按版本链做字段级迁移，不再整包丢弃；
 * 任何解析异常或缺失数据都回退默认值。
 */
export function loadState(): AppState {
  try {
    const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (legacyRaw) legacyStateFound = true;
    const raw = legacyRaw ?? localStorage.getItem(STORAGE_KEY);
    const obj = raw ? safeParseObject(raw) : null;
    if (!obj) return { ...DEFAULT_STATE };

    const declared = Number(obj.version);
    const fromVersion = legacyRaw
      ? 1
      : Number.isFinite(declared) && declared >= 1
        ? Math.min(STATE_VERSION, Math.floor(declared))
        : STATE_VERSION;
    let migrated = obj;
    for (let v = fromVersion; v < STATE_VERSION; v++) {
      migrated = MIGRATIONS[v]?.(migrated) ?? migrated;
    }
    if (legacyRaw) localStorage.removeItem(LEGACY_STORAGE_KEY);
    return parseState(migrated);
  } catch {
    return { ...DEFAULT_STATE };
  }
}

export function saveState(state: AppState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* 存储不可用时静默降级，仅影响持久化 */
  }
}
