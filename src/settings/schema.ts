/**
 * 配置面板的描述表（schema）。
 *
 * 之前配置菜单的每一项都要在四处手工同步：index.html 的静态行、app.ts 的事件监听、
 * app.ts 的 syncXxx() 反向同步、以及 refreshI18n() 里的人工调用清单。
 * 现在所有设置项集中在这里声明，面板由 src/settings/panel.ts 按描述渲染并绑定，
 * 新增一项只需要：加一条 SETTINGS 描述 + 在 i18n.ts 补一条译文。
 */
import type { AppState, AudioBufferMode, JudgeMode, OrnamentTolerance, Timbre, UiScale } from '../state';
import { t, tr, trf, type Locale, type LocaleMeta } from '../i18n';

export type SettingGroupId = 'tone' | 'audio' | 'keyboard' | 'practice' | 'score' | 'ui' | 'misc';

export interface SettingGroupDef {
  id: SettingGroupId;
  /** 分组标题（i18n key，中文原文） */
  title: string;
}

/** 分组顺序即面板内的上下顺序 */
export const SETTING_GROUPS: SettingGroupDef[] = [
  { id: 'tone', title: 'app.tone-touch' },
  { id: 'audio', title: 'app.audio' },
  { id: 'keyboard', title: 'app.keyboard-octave' },
  { id: 'practice', title: 'app.judgement-aids' },
  { id: 'score', title: 'app.sight-reading-settings' },
  { id: 'ui', title: 'app.interface-language' },
  { id: 'misc', title: 'app.other' },
];

export type SettingKind = 'seg' | 'switch' | 'stepper' | 'range' | 'select' | 'locale' | 'action';

export interface SettingOption {
  value: string;
  /** 选项文案（i18n key） */
  label: string;
  /** 选项气泡说明（i18n key） */
  tip?: string;
  /** 单个选项是否应禁用（整组可用时只锁这一档） */
  disabled?: (host: SettingsHost) => boolean;
  /** 单选项禁用时的气泡说明（i18n key） */
  disabledTip?: string;
}

/** 面板宿主：由 Trainer 实现，面板只依赖这个接口，不认识具体业务 */
export interface SettingsHost {
  readonly state: AppState;
  persist(): void;
  /** 音色切换（需下发引擎并刷新状态胶囊） */
  applyTimbre(v: Timbre): void;
  /** 键盘键数（需重绘键盘与当前目标） */
  applyKeyboardSize(v: number): void;
  /** 力度曲线（运行时直读 state，无需下发） */
  applyVelocityCurve(v: AppState['velocityCurve']): void;
  /** 乐器电平（需下发引擎） */
  applyInstrumentLevelDb(v: number): void;
  /** 鼓组电平（需下发引擎） */
  applyDrumLevelDb(v: number): void;
  /** 音频缓冲策略（下次刷新 / 重启时创建 AudioContext 生效） */
  applyAudioBufferMode(v: AudioBufferMode): void;
  /** 界面缩放（需重算外壳高度与窗口提醒） */
  applyUiScale(v: UiScale): void;
  /** 控制舱固定 / 悬停（需同步外壳类名与高度） */
  applyPodPin(v: boolean): void;
  /** 判定三档：宽松 / 严格 / 变态 */
  applyJudgeMode(v: JudgeMode): void;
  /** 加花宽容度：关闭 / 经过音（经过音与变态判定互斥） */
  applyOrnamentTolerance(v: OrnamentTolerance): void;
  /** 音域兜底 */
  applyRootFallback(v: boolean): void;
  /** 指法参考 */
  applyShowFingering(v: boolean): void;
  /** 色彩族提示 */
  applyShowFamilyTag(v: boolean): void;
  /** 跨环节智能引导「猜」总开关 */
  applyGuessEnabled(v: boolean): void;
  /** 启动音乐 */
  applyStartupJingle(v: boolean): void;
  /** 节奏读谱 */
  applyScoreTiming(v: boolean): void;
  /** 识谱训练模式小节重复：变更后重置当前小节的重复计数 */
  applyScoreMeasureRepeat(v: number): void;
  /** 识谱小节重复容错模式：变更后刷新提示 */
  applyScoreMeasureLenient(v: boolean): void;
  /** 界面语言 */
  applyLocale(code: Locale): void;
  /** 重新观看新手引导 */
  openOnboarding(): void;
  /** 已注册语言包（显示名取自语言包自身 meta） */
  listLocales(): LocaleMeta[];
  /** 导入自定义语言包 */
  importLocalePack(file: File): void;
  /** 导出语言包模板 */
  exportLocaleTemplate(): void;
  /** 判定被强制宽松时，严格开关需禁用 */
  isStrictForcedLoose(): boolean;
}

export interface SettingDef {
  id: string;
  group: SettingGroupId;
  kind: SettingKind;
  /** 左侧标签（i18n key） */
  label: string;
  /** 气泡说明（i18n key） */
  tip?: string;
  /** 独占整行（多档 seg / 语言行） */
  wide?: boolean;
  /** 控件附加类名（保留旧样式钩子，如音色组的 timbre-group） */
  controlClass?: string;
  /** action 型控件的按钮文案（i18n key） */
  actionText?: string;
  /** 控件当前是否应禁用 */
  disabled?: (host: SettingsHost) => boolean;
  /** seg 禁用时的专属气泡（默认沿用强制宽松提示） */
  disabledTip?: string;
  /** seg / select 的选项 */
  options?: SettingOption[];
  /** 数值控件范围 */
  min?: number;
  max?: number;
  step?: number;
  /** 数值显示文本（i18n key 或纯文本） */
  format?: (value: number) => string;
  /** 开关 / 多态控件的当前档位文案（i18n key） */
  valueLabel?: (value: string | number | boolean, host: SettingsHost) => string;
  /** 从状态读值 */
  read: (host: SettingsHost) => string | number | boolean;
  /** 写回状态（不含运行时副作用） */
  write: (host: SettingsHost, value: string | number | boolean) => void;
  /** 变更后的运行时副作用 */
  apply?: (host: SettingsHost, value: string | number | boolean) => void;
}

const on = (v: boolean) => (v ? 'app.text' : 'pod.off');

/**
 * 配置面板的全部条目。顺序与 SETTING_GROUPS 共同决定最终排列。
 * 这里只描述「是什么」，不涉及 DOM 与事件。
 */
export const SETTINGS: SettingDef[] = [
  // ---------- 音色与手感 ----------
  {
    id: 'timbre',
    group: 'tone',
    kind: 'seg',
    label: 'app.timbre',
    wide: true,
    controlClass: 'timbre-group seg-compact',
    options: [
      {
        value: 'rhodes',
        label: 'app.sampled-ep',
        tip: 'app.warm-when-you-whisper',
      },
      {
        value: 'dx7ep',
        label: 'app.fm-ep',
        tip: 'app.bright-a-little-bell',
      },
      {
        value: 'moogep',
        label: 'app.analog-ep',
        tip: 'app.warm-soft-slightly-hazy',
      },
      {
        value: 'brass',
        label: 'app.synth-brass',
        tip: 'app.bright-entrance-great',
      },
      {
        value: 'sine',
        label: 'app.sine',
        tip: 'app.pure-no-fuss-just',
      },
    ],
    read: (h) => h.state.timbre,
    write: (h, v) => {
      h.state.timbre = v as Timbre;
    },
    apply: (h, v) => h.applyTimbre(v as Timbre),
  },
  {
    id: 'curve-toggle',
    group: 'tone',
    kind: 'seg',
    label: 'app.velocity-curve',
    tip: 'app.keys-too-light-soft',
    controlClass: 'seg-compact',
    options: [
      { value: 'soft', label: 'app.soft' },
      { value: 'linear', label: 'app.linear' },
      { value: 'hard', label: 'app.hard' },
    ],
    read: (h) => h.state.velocityCurve,
    write: (h, v) => {
      h.state.velocityCurve = v as AppState['velocityCurve'];
    },
    apply: (h, v) => h.applyVelocityCurve(v as AppState['velocityCurve']),
  },
  // ---------- 音频 ----------
  {
    id: 'audio-buffer',
    group: 'audio',
    kind: 'seg',
    label: 'app.audio-buffer',
    tip: 'app.audio-buffer-tip',
    controlClass: 'seg-compact',
    options: [
      { value: 'low', label: 'app.audio-buffer-low', tip: 'app.audio-buffer-low-tip' },
      { value: 'stable', label: 'app.audio-buffer-stable', tip: 'app.audio-buffer-stable-tip' },
    ],
    read: (h) => h.state.audioBufferMode,
    write: (h, v) => {
      h.state.audioBufferMode = v as AudioBufferMode;
    },
    apply: (h, v) => h.applyAudioBufferMode(v as AudioBufferMode),
  },
  {
    id: 'instrument-level',
    group: 'audio',
    kind: 'range',
    label: 'app.instrument-volume',
    tip: 'app.instrument-volume-tip',
    min: -20,
    max: 0,
    step: 0.1,
    format: (v) => `${Number(v).toFixed(1)} dB`,
    read: (h) => h.state.instrumentLevelDb,
    write: (h, v) => {
      h.state.instrumentLevelDb = Number(v);
    },
    apply: (h, v) => h.applyInstrumentLevelDb(Number(v)),
  },
  {
    id: 'drum-level',
    group: 'audio',
    kind: 'range',
    label: 'app.drum-volume',
    tip: 'app.drums-hogging-the-spotlight',
    min: -20,
    max: -0.8,
    step: 0.2,
    format: (v) => `${Number(v).toFixed(1)} dB`,
    read: (h) => h.state.drumLevelDb,
    write: (h, v) => {
      h.state.drumLevelDb = Number(v);
    },
    apply: (h, v) => h.applyDrumLevelDb(Number(v)),
  },

  // ---------- 键盘与移调 ----------
  {
    id: 'kb-size',
    group: 'keyboard',
    kind: 'select',
    label: 'app.keyboard-size',
    tip: 'app.pick-the-keys',
    options: [
      { value: '25', label: 'app.keys-6' },
      { value: '37', label: 'app.keys-2' },
      { value: '49', label: 'app.keys-3' },
      { value: '61', label: 'app.keys-4' },
      { value: '88', label: 'app.keys-5' },
    ],
    read: (h) => h.state.keyboardSize,
    write: (h, v) => {
      h.state.keyboardSize = Number(v) as AppState['keyboardSize'];
    },
    apply: (h, v) => h.applyKeyboardSize(Number(v)),
  },
  {
    id: 'octave-shift',
    group: 'keyboard',
    kind: 'stepper',
    label: 'app.octave-shift',
    tip: 'app.can-t-reach-shift',
    min: -2,
    max: 2,
    step: 1,
    read: (h) => h.state.octaveShift,
    write: (h, v) => {
      h.state.octaveShift = Number(v);
    },
  },

  // ---------- 判定与辅助 ----------
  {
    id: 'ornament-tolerance',
    group: 'practice',
    kind: 'seg',
    label: 'settings.ornament-tolerance',
    tip: 'settings.ornament-tolerance-tip',
    wide: true,
    options: [
      { value: 'off', label: 'settings.ornament-off' },
      { value: 'passing', label: 'settings.ornament-passing' },
    ],
    disabled: (h) => h.state.difficultyTier === 'beginner',
    disabledTip: 'settings.ornament-beginner-disabled',
    read: (h) => h.state.ornamentTolerance,
    write: (h, v) => {
      h.state.ornamentTolerance = v === 'passing' ? 'passing' : 'off';
    },
    apply: (h, v) => h.applyOrnamentTolerance(v === 'passing' ? 'passing' : 'off'),
  },
  {
    id: 'judge-mode',
    group: 'practice',
    kind: 'seg',
    label: 'app.judgement',
    tip: 'app.strict-every-pitch-counts',
    controlClass: 'judge-mode-group seg-compact',
    options: [
      { value: 'lenient', label: 'app.lenient', tip: 'app.judge-lenient-tip' },
      { value: 'strict', label: 'app.strict', tip: 'app.judge-strict-tip' },
      {
        value: 'brutal',
        label: 'app.brutal',
        tip: 'app.judge-brutal-tip',
        // 经过音宽容开启时不开放变态判定（两者互斥）
        disabled: (h) => h.state.ornamentTolerance === 'passing',
        disabledTip: 'app.judge-brutal-blocked-by-ornament',
      },
    ],
    disabled: (h) => h.isStrictForcedLoose(),
    read: (h) => h.state.judgeMode,
    write: (h, v) => {
      h.state.judgeMode = v as JudgeMode;
    },
    apply: (h, v) => h.applyJudgeMode(v as JudgeMode),
  },
  {
    id: 'root-fallback-toggle',
    group: 'practice',
    kind: 'switch',
    label: 'app.root-adaptation',
    tip: 'app.too-few-keys',
    valueLabel: (v) => on(Boolean(v)),
    read: (h) => h.state.rootFallback,
    write: (h, v) => {
      h.state.rootFallback = Boolean(v);
    },
    apply: (h, v) => h.applyRootFallback(Boolean(v)),
  },
  {
    id: 'fingering-toggle',
    group: 'practice',
    kind: 'switch',
    label: 'app.fingering',
    tip: 'app.numbers-on-the-keys',
    valueLabel: (v) => on(Boolean(v)),
    read: (h) => h.state.showFingering,
    write: (h, v) => {
      h.state.showFingering = Boolean(v);
    },
    apply: (h, v) => h.applyShowFingering(Boolean(v)),
  },
  {
    id: 'family-tag-toggle',
    group: 'practice',
    kind: 'switch',
    label: 'app.family-tags',
    tip: 'app.correct-answer-it-whispers',
    valueLabel: (v) => on(Boolean(v)),
    read: (h) => h.state.showFamilyTag,
    write: (h, v) => {
      h.state.showFamilyTag = Boolean(v);
    },
    apply: (h, v) => h.applyShowFamilyTag(Boolean(v)),
  },
  {
    id: 'guess-toggle',
    group: 'practice',
    kind: 'switch',
    label: 'app.guess-mode',
    tip: 'app.hands-you-a-step',
    valueLabel: (v) => on(Boolean(v)),
    read: (h) => h.state.guessEnabled,
    write: (h, v) => {
      h.state.guessEnabled = Boolean(v);
    },
    apply: (h, v) => h.applyGuessEnabled(Boolean(v)),
  },
  // ---------- 识谱练习 ----------
  {
    id: 'score-timing-toggle',
    group: 'score',
    kind: 'switch',
    label: 'app.rhythm-reading',
    tip: 'app.cyan-too-quick-green',
    valueLabel: (v) => on(Boolean(v)),
    read: (h) => h.state.scoreTimingEnabled,
    write: (h, v) => {
      h.state.scoreTimingEnabled = Boolean(v);
    },
    apply: (h, v) => h.applyScoreTiming(Boolean(v)),
  },
  {
    id: 'score-repeat-stepper',
    group: 'score',
    kind: 'stepper',
    label: 'app.measure-repeat',
    tip: 'app.advance-only-after-n',
    min: 0,
    max: 8,
    step: 1,
    format: (v) => (Number(v) <= 0 ? t('chrome.off') : t('settings.clean-passes', Number(v))),
    read: (h) => h.state.scoreMeasureRepeatTarget,
    write: (h, v) => {
      h.state.scoreMeasureRepeatTarget = Number(v);
    },
    apply: (h, v) => h.applyScoreMeasureRepeat(Number(v)),
  },
  {
    id: 'score-repeat-lenient',
    group: 'score',
    kind: 'switch',
    label: 'app.measure-repeat-forgiving',
    tip: 'app.off-by-default',
    valueLabel: (v) => on(Boolean(v)),
    disabled: (h) => h.state.scoreMeasureRepeatTarget <= 0,
    read: (h) => h.state.scoreMeasureLenient,
    write: (h, v) => {
      h.state.scoreMeasureLenient = Boolean(v);
    },
    apply: (h, v) => h.applyScoreMeasureLenient(Boolean(v)),
  },

  // ---------- 界面与语言 ----------
  {
    id: 'locale',
    group: 'ui',
    kind: 'locale',
    label: 'app.language',
    wide: true,
    read: (h) => h.state.locale,
    write: (h, v) => {
      h.state.locale = v as Locale;
    },
    apply: (h, v) => h.applyLocale(v as Locale),
  },
  {
    id: 'ui-scale-group',
    group: 'ui',
    kind: 'seg',
    label: 'app.ui-scale',
    wide: true,
    controlClass: 'seg-compact',
    tip: 'app.ui-scale-tip',
    options: [
      { value: '0.8', label: '80%' },
      { value: '1', label: '100%' },
      { value: '1.15', label: '115%' },
      { value: '1.3', label: '130%' },
    ],
    read: (h) => h.state.uiScale,
    write: (h, v) => {
      h.state.uiScale = Number(v) as UiScale;
    },
    apply: (h, v) => h.applyUiScale(Number(v) as UiScale),
  },
  {
    id: 'pod-pin-toggle',
    group: 'ui',
    kind: 'switch',
    label: 'app.control-pod',
    tip: 'app.pinned-always-there-hover',
    valueLabel: (v) => (v ? 'app.pinned' : 'app.hover'),
    read: (h) => h.state.podPinned,
    write: (h, v) => {
      h.state.podPinned = Boolean(v);
    },
    apply: (h, v) => h.applyPodPin(Boolean(v)),
  },

  // ---------- 其它 ----------
  {
    id: 'jingle-toggle',
    group: 'misc',
    kind: 'switch',
    label: 'app.startup-jingle',
    tip: 'app.little-hello-tune-off',
    valueLabel: (v) => on(Boolean(v)),
    read: (h) => h.state.startupJingleEnabled,
    write: (h, v) => {
      h.state.startupJingleEnabled = Boolean(v);
    },
    apply: (h, v) => h.applyStartupJingle(Boolean(v)),
  },
  {
    id: 'onboarding-reopen',
    group: 'misc',
    kind: 'action',
    label: 'app.newcomer-tour',
    tip: 'app.watch-it-again-nobody',
    actionText: 'app.replay-tour',
    read: () => '',
    write: () => {},
  },
];
