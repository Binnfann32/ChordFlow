/**
 * 节拍类型与律动型（纯数据模块，无 Tone.js 运行时依赖）。
 *
 * 节拍器类型（含关闭档）：
 * - off       关：节拍器停止，不占用任何节拍 / 鼓组资源；
 * - tick      经典滴答：传统正弦短脉冲，零额外 CPU 开销；
 * - neoSoul   Neo-Soul 摇摆鼓组：Kick / 军鼓 / 闭镲数字合成，偶数拍踩镲延后 22ms；
 * - fourFloor 标准四四拍鼓组：四拍底鼓稳定推进，第三拍叠加军鼓；
 * - trap      现代 R&B Trap：808 长衰减底鼓 + 16/32 分密集踩镲 + 第 3 拍 clap，
 *             镲片与 clap 整体 layback 18ms，营造慵懒拖拍语汇；
 * - ukg       UK Garage 2-Step（PinkPantheress 式轻巧跳拍）：底鼓落在第 1 拍与第 3 拍
 *             后半拍（第 3 拍正拍留空），军鼓钉住 2/4 拍；踩镲只留 & 与 a 位的 60% 摇摆碎拍、
 *             正拍留空，穿插轻 rim 幽灵点；第 2 小节末尾以两记弱底鼓双跳回环。
 *
 * fourFloor / neoSoul / trap 的 Kick 统一采用 808 底鼓（155→48Hz 音高下坠、0.55s 长衰减）；
 * UKG 改用短促底鼓贴合 2-step 的利落弹跳；
 * 鼓组律型统一为 8 拍循环（两个 4/4 小节）：前 4 拍建立主题，后 4 拍做轻量变奏 /
 * turnaround，避免两小节完全重复。调度器用独立 drumStep 计数，不受拍号与和弦拍数影响。
 *
 * 本模块只描述「拍什么」，不涉及「怎么发声」——具体合成与总线路由在 drums.ts。
 * state.ts / app.ts / i18n.ts 可安全引入本模块（类型擦除后不产生 Tone 依赖）。
 */

export type MetronomeStyle = 'off' | 'tick' | 'neoSoul' | 'fourFloor' | 'trap' | 'ukg';

/** 需要鼓组合成器的档位（off / tick 走无鼓机路径） */
export type DrumStyle = Exclude<MetronomeStyle, 'off' | 'tick'>;

/** 鼓组部件 */
export type DrumVoice = 'kick' | 'snare' | 'hat';

/**
 * 单个鼓点。
 * offsetBeats 为拍内偏移（单位：拍），0 = 正拍、0.5 = 后半拍、
 * 0.25/0.75 = 16 分、0.625/0.875 = 32 分——足以表达 trap 的密集镲花。
 */
export interface DrumHit {
  /** 拍内偏移（0~1，单位：拍） */
  offsetBeats: number;
  voice: DrumVoice;
  /** 0~1 相对力度 */
  velocity: number;
  /** 摇摆 / layback 延后毫秒；未设置表示准点 */
  lateMs?: number;
  /** Kick 专用：覆盖底鼓衰减秒数（trap 808 用更长尾音） */
  decay?: number;
}

/** 鼓组循环拍数：所有律型统一为 8 拍（两个 4/4 小节） */
export const DRUM_LOOP_BEATS = 8;

/** 8 拍循环鼓点：每个元素代表循环中的一拍（下标 0~7）。 */
export type DrumPattern = DrumHit[][];

/** 节拍类型下拉文案（中文为 i18n 源文 key） */
export const METRONOME_STYLE_LABELS: Record<MetronomeStyle, string> = {
  off: '关',
  tick: '经典滴答',
  neoSoul: 'Neo-Soul 摇摆鼓组',
  fourFloor: '标准四四拍鼓组',
  trap: 'Trap 律动鼓组',
  ukg: 'UKG 鼓组',
};

/** 节拍类型悬浮提示（中文为 i18n 源文 key） */
export const METRONOME_STYLE_HINTS: Record<MetronomeStyle, string> = {
  off: '关：节拍器停止。先选择一种节拍类型，再点 ▶ 开始打拍',
  tick: '经典滴答：传统正弦节拍器，默认音色，零额外 CPU 开销',
  neoSoul: 'Neo-Soul 摇摆鼓组：Kick / 军鼓 / 闭镲数字合成，偶数拍踩镲延后 22ms 形成 8 拍摇摆律动',
  fourFloor: '标准四四拍鼓组：四拍底鼓稳定推进，第三拍叠加军鼓，8 拍循环带回环 fill',
  trap: 'Trap 律动鼓组：808 长衰减底鼓 + 密集 16/32 分踩镲 + 第 3 拍 clap，8 拍循环含切分与 32 分 roll，镲片 layback 18ms',
  ukg: 'UKG 2-Step 鼓组：底鼓落在第 1 拍与第 3 拍后半拍，军鼓钉 2/4 拍，踩镲在 &/a 位 60% 摇摆、正拍留空，穿插轻 rim 幽灵点，第 2 小节末尾双底鼓回环',
};

/** 合法档位守卫（用于本地存储容错） */
export function isMetronomeStyle(v: unknown): v is MetronomeStyle {
  return v === 'off' || v === 'tick' || v === 'neoSoul' || v === 'fourFloor' || v === 'trap' || v === 'ukg';
}

const HAT = 0.5;
const HAT_WEAK = 0.34;
const KICK = 0.9;
const KICK_WEAK = 0.5;
const SNARE = 0.85;
/** 回环 ghost 底鼓 / 军鼓：弱于正拍，只作过渡点缀 */
const SNARE_GHOST = 0.42;
/** Neo-Soul 摇摆量（毫秒）：偶数拍踩镲延后，制造懒散的 16 分摇摆感 */
const SWING_MS = 22;

// ---- Trap 语汇参数 ----
/** 全鼓组统一的 808 底鼓衰减（秒）：远长于常规 0.28s，形成 sub 尾音 */
const KICK_808_DECAY = 0.55;
/** Layback（毫秒）：镲片与 clap 整体拖后，底鼓保持准点，制造「人声走在拍后」的松弛感 */
const LAYBACK_MS = 18;
const HAT_T = 0.46;
const HAT_T_WEAK = 0.3;
const CLAP = 0.88;

// ---- UK Garage（UKG）2-Step 语汇参数（PinkPantheress 式轻巧跳拍） ----
/** 16 分摇摆落点：把一对 16 分从 [0.25, 0.25] 拉成 [0.30, 0.20]（60% swing），
 *  即一拍内 "1 / e / & / a" 的 e 落在 0.30 拍、a 落在 0.80 拍；
 *  直接写成拍内偏移，摇摆量随 BPM 自动缩放。 */
const UKG_SWING_E = 0.30;
const UKG_SWING_A = 0.80;
/** UKG 底鼓短促利落（默认 0.28s 左右），区别于 808 长尾 */
const UKG_KICK_DECAY = 0.3;
const UKG_KICK = 0.92;
const UKG_KICK_SOFT = 0.86;
/** 第 2 小节末尾的双跳回环底鼓：两记都压低力度，第二记更轻，避免变成结巴 */
const UKG_KICK_PICK = 0.56;
const UKG_KICK_PICK_SOFT = 0.4;
const UKG_SNARE = 0.86;
/** 轻 rim / ghost 点：用低力度军鼓声部充当，撑起 skippy 切分但留出呼吸 */
const UKG_RIM = 0.24;
const UKG_RIM_SOFT = 0.2;
/** 踩镲：& 位重音给向前推力，a 位是摇摆后的轻点；正拍留空让节奏跳过四四拍感 */
const UKG_HAT_OFF = 0.46;
const UKG_HAT_A = 0.24;
const UKG_HAT_E = 0.18;

/** 每拍 2-step 踩镲骨架：只落在 &（重）与 a（轻），正拍不铺；
 *  需要时在 e 位补一个 16 分幽灵点，形成 &/a/e 的跳动碎拍 */
function ukgHats(opts: { e?: boolean } = {}): DrumHit[] {
  const hits: DrumHit[] = [];
  if (opts.e) hits.push({ offsetBeats: UKG_SWING_E, voice: 'hat', velocity: UKG_HAT_E });
  hits.push({ offsetBeats: 0.5, voice: 'hat', velocity: UKG_HAT_OFF });
  hits.push({ offsetBeats: UKG_SWING_A, voice: 'hat', velocity: UKG_HAT_A });
  return hits;
}

function ukgKick(offsetBeats: number, velocity: number): DrumHit {
  return { offsetBeats, voice: 'kick', velocity, decay: UKG_KICK_DECAY };
}

/** 每拍 16 分踩镲（正拍 + 三个 16 分），全部 layback */
function trapHats(): DrumHit[] {
  return [
    { offsetBeats: 0, voice: 'hat', velocity: HAT_T, lateMs: LAYBACK_MS },
    { offsetBeats: 0.25, voice: 'hat', velocity: HAT_T_WEAK, lateMs: LAYBACK_MS },
    { offsetBeats: 0.5, voice: 'hat', velocity: HAT_T, lateMs: LAYBACK_MS },
    { offsetBeats: 0.75, voice: 'hat', velocity: HAT_T_WEAK, lateMs: LAYBACK_MS },
  ];
}

/** 拍内 32 分镲花 roll：力度渐强，用于循环第 4 / 8 拍的回环张力 */
function trapRoll(): DrumHit[] {
  return [
    { offsetBeats: 0.5, voice: 'hat', velocity: 0.36, lateMs: LAYBACK_MS },
    { offsetBeats: 0.625, voice: 'hat', velocity: 0.4, lateMs: LAYBACK_MS },
    { offsetBeats: 0.75, voice: 'hat', velocity: 0.44, lateMs: LAYBACK_MS },
    { offsetBeats: 0.875, voice: 'hat', velocity: 0.5, lateMs: LAYBACK_MS },
  ];
}

/**
 * 鼓点律型表（8 拍循环，拍内以拍的小数偏移表达）。
 *
 * 每种律型前 4 拍为主题、后 4 拍为变奏：fourFloor 第 8 拍加 ghost 军鼓 fill，
 * neoSoul 第 6/8 拍加入 ghost 切分，trap 第 6 拍加切分 808、第 8 拍用 32 分 roll，
 * ukg 第 2 小节在结尾加双底鼓回环，并微调 ghost 军鼓位置避免两小节完全重复。
 * 全部按独立 drumStep 取用，与小节拍号 / 和弦拍数解耦。
 */
export const DRUM_PATTERNS: Record<DrumStyle, DrumPattern> = {
  fourFloor: [
    // 第 1 小节：稳定四四拍主题
    [{ offsetBeats: 0, voice: 'kick', velocity: KICK, decay: KICK_808_DECAY }, { offsetBeats: 0, voice: 'hat', velocity: HAT }, { offsetBeats: 0.5, voice: 'hat', velocity: HAT_WEAK }],
    [{ offsetBeats: 0, voice: 'kick', velocity: KICK, decay: KICK_808_DECAY }, { offsetBeats: 0, voice: 'hat', velocity: HAT }, { offsetBeats: 0.5, voice: 'hat', velocity: HAT_WEAK }],
    [{ offsetBeats: 0, voice: 'kick', velocity: KICK, decay: KICK_808_DECAY }, { offsetBeats: 0, voice: 'snare', velocity: SNARE }, { offsetBeats: 0, voice: 'hat', velocity: HAT }, { offsetBeats: 0.5, voice: 'hat', velocity: HAT_WEAK }],
    [{ offsetBeats: 0, voice: 'kick', velocity: KICK, decay: KICK_808_DECAY }, { offsetBeats: 0, voice: 'hat', velocity: HAT }, { offsetBeats: 0.5, voice: 'hat', velocity: HAT_WEAK }],
    // 第 2 小节：主题推进，末拍加 ghost 军鼓 fill 回到起点
    [{ offsetBeats: 0, voice: 'kick', velocity: KICK, decay: KICK_808_DECAY }, { offsetBeats: 0, voice: 'hat', velocity: HAT }, { offsetBeats: 0.5, voice: 'hat', velocity: HAT_WEAK }],
    [{ offsetBeats: 0, voice: 'kick', velocity: KICK, decay: KICK_808_DECAY }, { offsetBeats: 0, voice: 'hat', velocity: HAT }, { offsetBeats: 0.5, voice: 'hat', velocity: HAT_WEAK }],
    [{ offsetBeats: 0, voice: 'kick', velocity: KICK, decay: KICK_808_DECAY }, { offsetBeats: 0, voice: 'snare', velocity: SNARE }, { offsetBeats: 0, voice: 'hat', velocity: HAT }, { offsetBeats: 0.5, voice: 'hat', velocity: HAT_WEAK }],
    [{ offsetBeats: 0, voice: 'kick', velocity: KICK, decay: KICK_808_DECAY }, { offsetBeats: 0, voice: 'hat', velocity: HAT }, { offsetBeats: 0.5, voice: 'hat', velocity: HAT_WEAK }, { offsetBeats: 0.75, voice: 'snare', velocity: SNARE_GHOST }],
  ],
  neoSoul: [
    // 第 1 小节：摇摆主题（第 2 / 4 拍正拍镲延后 22ms）
    [{ offsetBeats: 0, voice: 'kick', velocity: KICK, decay: KICK_808_DECAY }, { offsetBeats: 0, voice: 'hat', velocity: HAT }, { offsetBeats: 0.5, voice: 'hat', velocity: HAT_WEAK }],
    [{ offsetBeats: 0, voice: 'snare', velocity: SNARE }, { offsetBeats: 0, voice: 'hat', velocity: HAT, lateMs: SWING_MS }, { offsetBeats: 0.5, voice: 'hat', velocity: HAT_WEAK }],
    [{ offsetBeats: 0, voice: 'kick', velocity: KICK, decay: KICK_808_DECAY }, { offsetBeats: 0.5, voice: 'kick', velocity: KICK_WEAK, decay: KICK_808_DECAY }, { offsetBeats: 0, voice: 'hat', velocity: HAT }, { offsetBeats: 0.5, voice: 'hat', velocity: HAT_WEAK }],
    [{ offsetBeats: 0, voice: 'snare', velocity: SNARE }, { offsetBeats: 0, voice: 'hat', velocity: HAT, lateMs: SWING_MS }, { offsetBeats: 0.5, voice: 'hat', velocity: HAT_WEAK }],
    // 第 2 小节：主题再现，第 6 拍加 ghost 军鼓、第 8 拍加切分底鼓
    [{ offsetBeats: 0, voice: 'kick', velocity: KICK, decay: KICK_808_DECAY }, { offsetBeats: 0, voice: 'hat', velocity: HAT }, { offsetBeats: 0.5, voice: 'hat', velocity: HAT_WEAK }],
    [{ offsetBeats: 0, voice: 'snare', velocity: SNARE }, { offsetBeats: 0, voice: 'hat', velocity: HAT, lateMs: SWING_MS }, { offsetBeats: 0.5, voice: 'hat', velocity: HAT_WEAK }, { offsetBeats: 0.75, voice: 'snare', velocity: SNARE_GHOST }],
    [{ offsetBeats: 0, voice: 'kick', velocity: KICK, decay: KICK_808_DECAY }, { offsetBeats: 0.5, voice: 'kick', velocity: KICK_WEAK, decay: KICK_808_DECAY }, { offsetBeats: 0, voice: 'hat', velocity: HAT }, { offsetBeats: 0.5, voice: 'hat', velocity: HAT_WEAK }],
    [{ offsetBeats: 0, voice: 'snare', velocity: SNARE }, { offsetBeats: 0, voice: 'hat', velocity: HAT, lateMs: SWING_MS }, { offsetBeats: 0.5, voice: 'hat', velocity: HAT_WEAK }, { offsetBeats: 0.75, voice: 'kick', velocity: KICK_WEAK, decay: KICK_808_DECAY }],
  ],
  trap: [
    // 第 1 小节：稀疏 808 + 密集镲花，第 4 拍 32 分 roll
    [{ offsetBeats: 0, voice: 'kick', velocity: KICK, decay: KICK_808_DECAY }, ...trapHats()],
    [{ offsetBeats: 0.5, voice: 'kick', velocity: KICK_WEAK, decay: KICK_808_DECAY }, ...trapHats()],
    [{ offsetBeats: 0, voice: 'snare', velocity: CLAP, lateMs: LAYBACK_MS }, ...trapHats()],
    [{ offsetBeats: 0, voice: 'kick', velocity: KICK, decay: KICK_808_DECAY }, ...trapRoll()],
    // 第 2 小节：主题变奏，第 6 拍追加切分 808，第 8 拍 roll 回环
    [{ offsetBeats: 0, voice: 'kick', velocity: KICK, decay: KICK_808_DECAY }, ...trapHats()],
    [{ offsetBeats: 0.5, voice: 'kick', velocity: KICK_WEAK, decay: KICK_808_DECAY }, ...trapHats(), { offsetBeats: 0.75, voice: 'kick', velocity: KICK_WEAK, decay: KICK_808_DECAY }],
    [{ offsetBeats: 0, voice: 'snare', velocity: CLAP, lateMs: LAYBACK_MS }, ...trapHats()],
    [{ offsetBeats: 0, voice: 'kick', velocity: KICK, decay: KICK_808_DECAY }, ...trapRoll()],
  ],
  ukg: [
    // 第 1 小节：轻巧 2-step 主题——底鼓在 1 与 3&（3 正拍留空），军鼓钉 2/4 拍；
    // 踩镲正拍留空、只留 &/a 的摇摆碎拍，b1 补 e 位幽灵点，2a / 3e 补轻 rim
    [ukgKick(0, UKG_KICK), ...ukgHats({ e: true })],
    [{ offsetBeats: 0, voice: 'snare', velocity: UKG_SNARE }, ...ukgHats(), { offsetBeats: UKG_SWING_A, voice: 'snare', velocity: UKG_RIM }],
    [ukgKick(0.5, UKG_KICK_SOFT), ...ukgHats({ e: true }), { offsetBeats: UKG_SWING_E, voice: 'snare', velocity: UKG_RIM_SOFT }],
    [{ offsetBeats: 0, voice: 'snare', velocity: UKG_SNARE }, ...ukgHats()],
    // 第 2 小节：主题变奏——1/3& 底鼓保持不变，2a 与 3e 加轻 rim，
    // 第 8 拍收掉 a 位踩镲，用 & 与 a 两记弱底鼓做双跳回环（PinkPantheress 式 Jersey bounce 尾巴）
    [ukgKick(0, UKG_KICK), ...ukgHats()],
    [{ offsetBeats: 0, voice: 'snare', velocity: UKG_SNARE }, ...ukgHats({ e: true }), { offsetBeats: UKG_SWING_A, voice: 'snare', velocity: UKG_RIM }],
    [ukgKick(0.5, UKG_KICK_SOFT), ...ukgHats(), { offsetBeats: UKG_SWING_E, voice: 'snare', velocity: UKG_RIM_SOFT }, { offsetBeats: UKG_SWING_A, voice: 'snare', velocity: UKG_RIM }],
    [{ offsetBeats: 0, voice: 'snare', velocity: UKG_SNARE }, { offsetBeats: 0.5, voice: 'hat', velocity: UKG_HAT_OFF }, ukgKick(0.5, UKG_KICK_PICK), ukgKick(UKG_SWING_A, UKG_KICK_PICK_SOFT)],
  ],
};
