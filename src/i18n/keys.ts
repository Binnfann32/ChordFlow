/**
 * 数据层 → 符号键 的显式映射表（docs/i18n符号键迁移方案.md §5）。
 *
 * 为什么不让数据对象直接背 key：Progression / COLOR_FAMILIES / QUALITY_LABEL 等结构
 * 被 shareCodec、进度存储、数据校验脚本共用，改字段会牵动序列化格式。
 * 这里用「值 id → I18nKey」的显式表代替反查中文，代价是新增枚举成员时要同步补一行，
 * 收益是 tsc 会替我们盯住 key 是否存在、是否写错。
 */
import type { I18nKey } from './locales/chs';

/** 区间名（半音数 → 键） */
export const INTERVAL_KEY: Record<string, I18nKey> = {
  '0': 'app.unison',
  '1': 'app.minor-2nd',
  '2': 'app.major-2nd',
  '3': 'app.minor-3rd',
  '4': 'app.major-3rd',
  '5': 'app.perfect-4th',
  '6': 'app.tritone',
  '7': 'app.perfect-5th',
  '8': 'app.minor-6th',
  '9': 'app.major-6th',
  '10': 'app.minor-7th',
  '11': 'app.major-7th',
};

/** 三和弦性质（品质 id → 键） */
export const TRIAD_KEY: Record<string, I18nKey> = {
  'maj': 'app.major-triad',
  'm': 'app.minor-triad',
  'sus2': 'app.sus2-chord',
  'sus4': 'app.sus4-chord',
  'dim': 'app.diminished-triad',
  'aug': 'app.augmented-triad',
};

/** 节奏型（RhythmPattern → 键） */
export const RHYTHM_KEY: Record<string, I18nKey> = {
  'sustain': 'app.sustain',
  'short': 'app.short',
  'dotted': 'app.dotted',
  'syncopated': 'app.syncopated',
  'arpeggio4': 'app.quarter-note-arpeggio',
  'arpeggio8': 'app.8th-arpeggio',
  'arpeggio16': 'app.16th-arpeggio',
  'rollUp': 'app.up-roll',
  'rollDown': 'app.down-roll',
};

/** 力度档 */
export const DYNAMICS_LEVEL_KEY: Record<string, I18nKey> = {
  'pp': 'app.very-soft',
  'p': 'app.soft-2',
  'mp': 'app.medium-soft',
  'mf': 'app.medium-loud',
  'f': 'app.loud',
  'ff': 'app.very-loud',
};

/** 乐句轮廓 */
export const DYNAMICS_CONTOUR_KEY: Record<string, I18nKey> = {
  'static': 'app.steady',
  'crescendo': 'app.crescendo',
  'diminuendo': 'app.diminuendo',
  'swell': 'app.swell',
};

/** 情感 */
export const DYNAMICS_MOOD_KEY: Record<string, I18nKey> = {
  'dreamy': 'app.dreamy',
  'tender': 'app.tender',
  'warm': 'app.warm',
  'wistful': 'app.wistful',
  'bright': 'app.bright',
  'solemn': 'app.solemn',
  'yearning': 'app.yearning',
  'driving': 'app.driving',
  'passionate': 'app.passionate',
  'triumphant': 'app.triumphant',
};

/** 音符时值 */
export const DURATION_KEY: Record<string, I18nKey> = {
  'w': 'app.whole-note',
  'h': 'app.half-note',
  'q': 'app.quarter-note',
  '8': 'catalog.eighth-note',
  '16': 'app.sixteenth-note',
};

/** 节拍器类型 */
export const METRONOME_STYLE_KEY: Record<string, I18nKey> = {
  'off': 'app.off-metronome-stopped-pick',
  'tick': 'app.classic-tick-traditional-sine',
  'neoSoul': 'app.neo-soul-swing-drums',
  'fourFloor': 'app.standard-4-4-drums',
  'trap': 'app.trap-groove-drums-long',
  'ukg': 'app.uk-garage-two-step-drums-long',
};

/** 和弦族（族 id → 键） */
export const COLOR_FAMILY_KEY: Record<string, I18nKey> = {
  'major': 'mode.major',
  'minor': 'mode.minor',
  'dominant': 'mode.dominant-7th',
  'altered': 'mode.altered-aug',
  'diminished': 'mode.diminished-half-dim',
  'sus': 'mode.sus-open',
};

/** 进行分类（Category → 键） */
export const CATEGORY_KEY: Record<string, I18nKey> = {
  'rnb': 'app.r-b-neo-soul',
  'cls': 'app.classic-jazz-soul',
  'pop': 'app.modern-pop',
  'clx': 'app.classical-harmony',
  'jpp': 'app.elaborate-j-pop',
  'nsx': 'app.contemporary-r-b-pack-2',
  'custom': 'app.my-custom',
};

/** 每小节拍数（1–8）：editorView 的「N 拍」下拉 */
export const BEAT_COUNT_KEY: I18nKey[] = [
  'app.beat',
  'app.beats',
  'app.beats-2',
  'app.beats-3',
  'app.beats-4',
  'app.beats-5',
  'app.beats-6',
  'app.beats-7',
];

/** 钢琴卷帘标签 */
export const PIANO_ROLL_TAG_KEY = {
  root: 'mode.root',
  bass: 'app.bass',
} satisfies Record<'root' | 'bass', I18nKey>;

/** 内置示例曲的显示名 */
export const DEMO_KEY = {
  fileName: 'app.whispering-from-december-original',
  title: 'app.whispering-from-december-original-2',
} satisfies Record<'fileName' | 'title', I18nKey>;

/** 进阶关卡（StageDef.id → 标题/说明键） */
export const STAGE_KEY: Record<string, { title: I18nKey; hint: I18nKey }> = {
  '1': { title: 'app.four-basic-colours', hint: 'app.fixed-c-major-minor' },
  '2': { title: 'app.twelve-key-tour', hint: 'app.hold-the-colour-walk' },
  '3': { title: 'app.voicings-ear', hint: 'app.voicing-scan-blind-ear' },
  '4': { title: 'app.progressions-rhythm', hint: 'app.progressions-with-beat' },
  '5': { title: 'app.contemporary-r-b-pack', hint: 'app.check' },
};

/** 内置进行的名称（Progression.id → 键）；用户自建进行的 id 不在表内，直接显示原名 */
export const PROGRESSION_NAME_KEY: Record<string, I18nKey> = {
  'rnb_01': 'app.classic-smooth-fourth-descent',
  'rnb_02': 'app.dominant-7-9-tension',
  'rnb_03': 'app.lazy-minor-loop',
  'rnb_04': 'app.chromatic-secondary-dominant',
  'rnb_05': 'app.suspended-11th-groove',
  'rnb_06': 'app.late-night-electric-piano',
  'rnb_07': 'app.dark-blues-turnaround',
  'rnb_08': 'app.motown-stepwise-ascent',
  'rnb_09': 'app.borrowed-vi-major',
  'rnb_10': 'app.gospel-chromatic-diminished-bridge',
  'rnb_11': 'app.parallel-double-minor',
  'rnb_12': 'app.modern-bedroom-soul-groove',
  'rnb_13': 'app.iii-colour-surprise',
  'rnb_14': 'app.syrupy-minor-11-swing',
  'rnb_15': 'app.dominant-13-cascade-turnaround',
  'rnb_16': 'app.sunny-gospel-iv-i',
  'rnb_17': 'app.dark-neo-soul-loop',
  'rnb_18': 'app.suspended-dominant-glow',
  'rnb_19': 'app.midnight-slow-minor-dialogue',
  'rnb_20': 'app.elaborate-7th-9th-cadence',
  'rnb_21': 'app.heartbeat-daydream-loop',
  'rnb_22': 'app.neon-night-monologue',
  'rnb_23': 'app.new-gen-bright-pulse',
  'rnb_24': 'app.suspended-heartbeat-syncopation',
  'rnb_25': 'app.sliding-bass-night-ride',
  'rnb_26': 'app.chromatic-sinking-farewell',
  'cls_01': 'app.golden-ii-v-i',
  'cls_02': 'app.standard-i-vi-ii',
  'cls_03': 'app.minor-ii-v-i',
  'cls_04': 'app.advanced-iii-vi-ii',
  'cls_05': 'app.diminished-seventh-passing-ascent',
  'cls_06': 'app.gospel-soul-progression',
  'cls_07': 'app.soul-descending-drive',
  'pop_01': 'app.modern-four-chord-loop',
  'pop_02': 'app.lyrical-vi-iv-i',
  'pop_03': 'app.sunny-iv-v-iii',
  'pop_04': 'app.slow-piano-narrative',
  'pop_05': 'app.simplified-pachelbel-pop',
  'pop_06': 'app.borrowed-vii-colour',
  'pop_07': 'app.urban-upbeat-groove',
  'clx_01': 'app.full-pachelbel-canon',
  'clx_02': 'app.andalusian-descent',
  'clx_03': 'app.natural-harmonic-minor-sequence',
  'clx_04': 'app.baroque-perfect-cadence',
  'clx_05': 'app.passacaglia-bass-line',
  'clx_06': 'app.neapolitan-sixth-resolution',
  'clx_07': 'app.solemn-plagal-cadence',
  'jpp_01': 'app.classic-progression',
  'jpp_02': 'app.little-devil-progression-altered',
  'jpp_03': 'app.komuro-progression',
  'jpp_04': 'app.marunouchi-progression-secondary-dominant',
  'jpp_05': 'app.classic-progression-into-parallel',
  'jpp_06': 'app.canon-progression-stepwise-bass',
  'jpp_07': 'app.elaborate-secondary-dominant-drive',
  'jpp_08': 'app.high-energy-anime-chorus',
  'jpp_09': 'app.secondary-dominant-chain-turnaround',
  'jpp_10': 'app.borrowed-vi-vii-ascent',
  'jpp_11': 'app.secondary-dominant-chain-continuous',
  'jpp_12': 'app.blackadder-dark-jazz-line',
  'jpp_13': 'app.shibuya-kei-chromatic-colour',
  'jpp_14': 'app.transparent-7th-9th-chord',
  'jpp_15': 'app.minor-drive-secondary-dominant',
  'jpp_16': 'app.dreamy-chromatic-drop',
  'nsx_01': 'app.neo-soul-altered-dominant',
  'nsx_02': 'app.neo-soul-low-slash',
  'nsx_03': 'app.neo-soul-quartal-voicing',
  'nsx_04': 'app.neo-soul-sweet-minor',
  'nsx_05': 'app.contemporary-r-b-neon',
  'nsx_06': 'app.contemporary-r-b-slow',
  'nsx_07': 'app.contemporary-r-b-slash',
  'nsx_08': 'app.contemporary-r-b-extended',
  'nsx_09': 'app.contemporary-r-b-lazy',
  'nsx_10': 'app.contemporary-r-b-morning',
};

/** 内置进行的说明（仅收录需要翻译的条目；纯和弦符号说明不在此表） */
export const PROGRESSION_DESC_KEY: Record<string, I18nKey> = {
  'rnb_05': 'app.ivmaj9-v7sus4-vi11-v6',
  'rnb_25': 'app.vi9-6-5-1st',
  'cls_06': 'app.imaj7-v6-5-iv',
  'clx_04': 'app.i-iv-i6',
  'clx_05': 'app.i-v6-i4',
  'clx_06': 'app.i-n6-neapolitan-sixth',
  'jpp_05': 'app.ivmaj9-v7-9-vi',
  'jpp_07': 'app.ivmaj9-v4-2-third',
  'jpp_14': 'app.ivmaj9-v6-5-1st',
  'jpp_15': 'app.vi9-v6-5-first',
  'nsx_02': 'app.imaj9-6-5-1st',
  'nsx_07': 'app.imaj7-6-5-1st',
};

/** 带中文注记的罗马音（转位 / 借用说明）→ 键；纯符号的罗马音不在表内，原样显示 */
export const ROMAN_KEY: Record<string, I18nKey> = {
  'bII13/V（subV7/V 替代属）': 'app.bii13-v-subv7-v',
  'bVI13（小调回转）': 'app.bvi13-minor-mode-turnaround',
  'bVII13（后门属）': 'app.bvii13-backdoor-dominant-2',
  'bVII13（后门属七）': 'app.bvii13-backdoor-dominant',
  'bVII13（借用）': 'app.bvii13-borrowed',
  'bVImaj9（借用）': 'app.bvimaj9-borrowed',
  'i4/2（七音低音·第三转位）': 'app.i4-2-7th',
  'I6/4（终止四六）': 'app.i6-4-cadential-six',
  'I6/5（第一转位）': 'app.i6-5-1st-inv',
  'iii6/5（第一转位）': 'app.iii6-5-1st-inv',
  'IIIq（四度叠置）': 'app.iiiq-quartal-stack',
  'iiq（四度叠置）': 'app.iiq-quartal-stack',
  'im9（同主小调借用）': 'catalog.roman-im9-parallel-borrowed',
  'im9（同主小调终止）': 'app.im9-parallel-minor-cadence',
  'Imaj7 6/5（第一转位）': 'app.imaj7-6-5-1st-2',
  'Imaj7（由 V7sus4 解决）': 'app.imaj7-resolved-from-v7sus4',
  'Imaj9 6/5（第一转位）': 'app.imaj9-6-5-1st-2',
  'iv6（第一转位）': 'app.iv6-1st-inv',
  'iv6（借用小调）': 'app.iv6-modal-interchange',
  'iv9 4/2（七音低音·第三转位）': 'app.iv9-4-2-7th',
  'iv9（借用小调）': 'app.iv9-modal-interchange',
  'N6（那不勒斯六）': 'app.n6-neapolitan-sixth',
  'V4/2（七音低音·第三转位）': 'app.v4-2-7th',
  'V6（低音级进下行）': 'app.v6-stepwise-bass-descent',
  'V6（第一转位）': 'app.v6-1st-inv',
  'V6/5（第一转位）': 'app.v6-5-1st-inv',
  'V6/5/IV（副属第一转位）': 'app.v6-5-iv-secondary',
  'V7 6/5（第一转位）': 'app.v7-6-5-1st',
  'V7b9（同主小调属）': 'catalog.roman-v7b9-parallel-dominant',
  'vi7 6/5（第一转位）': 'app.vi7-6-5-1st',
  'vi9 6/5（第一转位）': 'app.vi9-6-5-1st-2',
  'viq（四度叠置）': 'app.viq-quartal-stack',
  'Vq（四度叠置）': 'app.vq-quartal-stack',
};

/** 音域兜底说明（FallbackKind → 键） */
export const FALLBACK_NOTE_KEY: Record<string, I18nKey> = {
  foldRoot: 'app.root-folded-into-playable',
  foldAll: 'app.chord-folded-into-playable',
  invert: 'app.root-out-of-reach',
  omitRoot: 'app.root-out-of-range',
};

/** 手型变体名（VoicingVariant.id → 键） */
export const VOICING_VARIANT_KEY: Record<string, I18nKey> = {
  close: 'app.close',
  drop2: 'app.drop',
  shell: 'app.shell',
  rootless: 'app.rootless',
  inv1: 'app.inversion',
};
