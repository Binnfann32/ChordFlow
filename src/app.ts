/**
 * 主应用：模式编排、和弦判定状态机（50ms 防抖 + 100ms 保持）、
 * 30 分钟非强制计时器、盲听模式、渐进加速、全局移调、定制和弦进行编辑器。
 */
import { AudioEngine, applyVelocityCurve, configureAudioBuffer, panBandForMidi, type AudioStatus } from './audio';
import { flushDiskSyncNow } from './diskSync';
import { MidiManager, MidiPortInfo, type MidiSelectionMode } from './midi';
import { diag, setDiagSink } from './diagLog';
import { CHORD_HINT_CONFIDENCE, type Detection } from './chordDetect';
import { FreeDetector, type FreeAnalysis } from './freeDetect';
import {
  DEFAULT_METER,
  DEFAULT_RHYTHM,
  meterKey,
  type Meter,
  type PreviewChord,
} from './rhythm';
import {
  DYNAMICS_CONTOUR_LABEL,
  DYNAMICS_LEVEL_LABEL,
  DYNAMICS_MOOD_LABEL,
} from './dynamics';
import { BPM_LIMIT, clampBpm, DETECTION_WINDOW } from './constants';
import { Keyboard, KEYBOARD_RANGES } from './keyboard';
import { applyRangeFallback, type FallbackResult, type KeyboardSize } from './rangeFallback';
import { METRONOME_STYLE_HINTS, type MetronomeStyle } from './metronome';
import { animatePodHeight, captureInnerOptionFrames, captureLayoutFrames, initModeThumb, isPodHeightAnimating, playLayoutFrames, syncModeThumb, type LayoutFrame } from './layoutMotion';
import {
  AppState,
  legacyStateFound,
  loadState,
  saveState,
  type IsoCycle,
  type AudioBufferMode,
  type IsoSubmode,
  type JudgeMode,
  type OrnamentTolerance,
  type Timbre,
  type UiScale,
} from './state';
import { exportLocaleTemplate as buildLocaleTemplate, listLocales as listRegisteredLocales, loadCustomLocales, onLocaleChange, parseLocalePack, registerLocale, saveCustomLocales, setI18nAttr, setI18nText, setLocale, t, type Locale, type LocaleMeta } from './i18n';
import { COLOR_FAMILY_KEY, DYNAMICS_CONTOUR_KEY, DYNAMICS_LEVEL_KEY, DYNAMICS_MOOD_KEY, DURATION_KEY, FALLBACK_NOTE_KEY, METRONOME_STYLE_KEY } from './i18n/keys';
import type { I18nKey } from './i18n/locales/chs';
import { romanText } from './i18n/values';
import { mountSettingsPanel, type SettingsPanel } from './settings/panel';
import type { SettingsHost } from './settings/schema';
import { BUILTIN_PROGRESSIONS, NEO_SOUL_PACK, Progression } from './data/progressions';
import {
  addPracticeSecond,
  checkIn,
  recordResult,
  statsSnapshot,
  today,
  weekCheckIns,
} from './stats';
import {
  buildReviewQueue,
  currentStageIndex,
  isFirstTimeUser,
  parseUnit,
  STAGES,
  teachingStepAt,
  teachingUnitAt,
  TEACHING_TOTAL_STEPS,
  type ReviewItem,
} from './learningPath';
import {
  ChordSpec,
  resolveChord,
  resolveVariant,
  genVoicings,
  VoicingVariant,
  ResolvedChord,
  QUALITY_LABEL,
  QUALITY_RH,
  DIFFICULTY_TIERS,
  VoicingRange,
  RANGE_61,
  RANGE_49,
  RANGE_37,
  RANGE_25,
  RH_HIGH,
  fingeringFor,
  fingeringShape,
  Fingering,
} from './voicing';
import {
  COLOR_FAMILIES,
  getColorFamily,
  getQualityMeta,
  entryTierForQuality,
  familyOfQuality,
  qualitiesForFamilies,
  type ColorFilterId,
  type DifficultyTier,
} from './chordCatalog';
import { midiToName, mod12, nameToPc, pcName, preferSharpRoot } from './theory';
import { PopoverController } from './popover';
import { collapseAdjacent } from './progressionDisplay';
import { EditorView } from './views/editorView';
import { ReportView } from './views/reportView';
import { PianoRoll } from './views/pianoRoll';
import { ScoreView } from './views/scoreView';
import { FollowView } from './views/followView';
import { ToastController } from './toast';
import {
  BUILTIN_SCORES,
  DURATION_BEATS,
  DURATION_LABEL,
  durationMs,
  parseMusicXML,
  type ScoreExercise,
} from './views/scoreParser';

const $ = (id: string): HTMLElement => document.getElementById(id)!;

type Mode = 'free' | 'isolated' | 'progression' | 'score' | 'follow';

/** 单和弦「意犹未尽模式」：达标后等松开、停一会儿才切，期间继续弹算超额巩固；次数出厂默认，用户可在训练控制台 0-8 自定义 */
const ISO_STREAK_TARGET_DEFAULT = 5;

/** 训练档 → 界面文案键（与 ① 和弦池的三颗 chip 同源，不另造叫法） */
const TIER_I18N_KEY: Record<DifficultyTier, I18nKey> = {
  beginner: 'mode.beginner',
  intermediate: 'mode.intermediate',
  expert: 'mode.expert',
};

/**
 * 快反应（fixedShape）的首音时限，所有难度档同一把尺：
 * 难度差异已经由出题池承担，秒表再跟档位缩放就成了对难档双重加压。
 * 1800ms 里包含 detectPlayed 的机械延迟（50ms 防抖 + 100ms 保持），留给人的判断约 1.6s。
 */
const REACT_LIMIT_MS = 1800;

/**
 * 控制区操作后的静默窗口：切模式、开控制台、点策略，相当于"人还在界面上挑东西"。
 * 这段时间不起表，等于把它当成失焦处理；窗口过后（或浮层收起）再全额起表。
 */
const REACT_HOLD_MS = 2000;

/** 悬置期复检间隔：只做"条件是否解除"的轮询，不是计时本身 */
const REACT_HOLD_POLL_MS = 200;

interface Target {
  lh: number[];
  rh: number[];
  all: number[];
  pcs: Set<number>;
  /** 达成判定必须出现的音级（省略根音时不含根音） */
  requiredPcs: Set<number>;
  /** 允许出现且不报错的音级（始终含全部和弦音） */
  allowedPcs: Set<number>;
  fallback: FallbackResult;
  symbol: string;
  roman: string;
}

/** 经过音最长按住时长：超过它就不算「过渡音」，在 120ms 定时器到时确认成普通错音 */
const PASSING_TONE_MAX_HOLD_MS = 120;
/** 同一目标和弦最多豁免的经过音次数：防止把「一路乱按」洗成白 */
const PASSING_TONE_BUDGET_PER_CHORD = 4;

class Trainer implements SettingsHost {
  /** 全局配置：配置面板通过 SettingsHost 接口读写 */
  state: AppState = loadState();
  /** 配置面板控制器：结构与同步由 src/settings/panel.ts 负责 */
  private settingsPanel: SettingsPanel | null = null;
  /** 识谱练习主界面上的内联配置（节奏读谱 / 小节重复 / 重复容错），与配置面板同一份 schema */
  private scoreSettings: SettingsPanel | null = null;
  /** 小窗口提醒：本次会话内用户主动关闭后不再重复打扰 */
  private sizeAlertDismissed = false;
  private podResizeObserver: ResizeObserver | null = null;
  private podResizeFlipTimer = 0;
  private podStableSnapshot: LayoutFrame[] = [];
  private podStableHeight = 0;
  private podShellSyncTimers: number[] = [];
  private engine = new AudioEngine();
  private keyboard = new Keyboard($('piano'));
  private midi = new MidiManager({
    onNoteOn: (m, v, src) => this.handleNoteOn(m, v, src),
    onNoteOff: (m) => this.handleNoteOff(m),
    onPedal: (down) => this.handlePedal(down),
    onDeviceChange: (name, supported, keys, rawKeys) =>
      this.updateMidiStatus(name, supported, keys, rawKeys),
    onDevicesChange: (devices, activeId, mode) => {
      this.midiDevices = devices;
      this.midiActiveId = activeId;
      this.midiSelectionMode = mode;
      if (this.popovers.isOpen($('midi-menu'))) this.renderMidiMenu();
    },
    // 端口反复打不开：给一次可见反馈，不再静默（同一设备只提示一次，避免刷屏）
    onPortError: (name) => {
      if (this.portErrorNotified.has(name)) return;
      this.portErrorNotified.add(name);
      this.showToast('app.cannot-open-midi-port', name);
    },
  });

  /** MIDI 输入设备清单快照（设备选择菜单数据源） */
  private midiDevices: MidiPortInfo[] = [];
  private midiActiveId: string | null = null;
  private midiSelectionMode: MidiSelectionMode = 'auto';
  /** 已提示过"端口打不开"的设备名，避免每次重试耗尽都弹一次 */
  private portErrorNotified = new Set<string>();

  private mode: Mode = 'isolated';
  /** 单和弦练习策略与换根音顺序：跟着 state 走，启动即恢复上次选择 */
  private isoSubmode: IsoSubmode = this.state.isoSubmode;
  private isoCycle: IsoCycle = this.state.isoCycle;
  private isoQualityIdx = 0; // 当前难度池内的色彩索引（同根音模式轮换用）
  private isoRootSteps = 0; // 换根音模式的根音步数（兼容旧统计；色彩推进改由完整音级轮驱动）
  private isoRootPc = 0;
  /** 换根音模式的一轮 12 音级序列与游标：保证每轮完整覆盖 12 个根音后再换色彩 */
  private isoRootCycle: number[] = [];
  private isoRootCycleIdx = 0;
  private isoPrevRh: number[] | null = null;
  /** 新手教学序列游标：-1 表示不在教学中 */
  private teachIdx = -1;
  /** 当前教学步的指型标签（用于 UI 标注「左51 + 右135」） */
  private teachFingering = '';
  /** 一轮循环完成的低噪声提示计时器 */
  private cycleHintTimer = 0;
  /** 回归用户复习队列：启动时预置，消费完回到策略出题 */
  private reviewQueue: ReviewItem[] = [];
  private reviewQueueIdx = 0;
  /** 当前关卡索引（推荐路径，不锁功能） */
  private stageIndex = 0;
  private isoStreak = 0;
  private isoAutoAdvanceTimer: ReturnType<typeof setTimeout> | null = null;
  /** 连对达标后等待用户松开琴键再切换（演奏收尾） */
  private pendingReleaseAdvance = false;
  /** 进行模式弹错重练达标后的意犹未尽：等松键 + 短暂停顿才切，期间继续弹算超额巩固 */
  private progFinishing = false;
  private progPendingReleaseAdvance = false;
  private progAutoAdvanceTimer: ReturnType<typeof setTimeout> | null = null;
  /** 首次进入进行模式的节拍器引导文案：短暂显示后自动还原常态提示 */
  private progMetronomeHintTimer: ReturnType<typeof setTimeout> | null = null;
  /** 刚切到下一和弦的宽限截止时刻：这段时间内旧和弦的残音只标红、不计错 */
  private progSwitchGraceUntil = 0;
  /** 手型变换：当前和弦的排列列表与扫描游标 */
  private isoVariants: VoicingVariant[] | null = null;
  private isoVariantIdx = 0;
  /** 手型变换：当前手型标签（浮岛琥珀胶囊展示） */
  private isoVariantLabel: string | null = null;
  /** 手型变换：上一手型的键位染色快照（切换时做淡出残影） */
  private isoPrevVariantNotes: number[] | null = null;
  /**
   * 自由弹奏「巩固这个和弦」插入的一次性目标：暂存进入单和弦前的序列状态，
   * 练完这一题后在 nextIsoQuestion 里原样恢复，避免把用户配置好的策略 / 根音 / 手型序列冲掉。
   * 用户一旦手动切题或改配置（setNewIsoQuestion 入口）即放弃恢复，交还掌舵权。
   */
  private isoOneOff: {
    submode: IsoSubmode;
    qualityIdx: number;
    rootPc: number;
    rootCycle: number[];
    rootCycleIdx: number;
    variants: VoicingVariant[] | null;
    variantIdx: number;
    variantLabel: string | null;
    prevVariantNotes: number[] | null;
    prevRh: number[] | null;
    teachIdx: number;
  } | null = null;

  /**
   * 当前训练 quality 池：族过滤生效的策略（同色彩 / 同根音 / 换根音·随机）下，
   * 显式指定族时只取该族 ∩ 当前难度档；手型变换与其余情况沿用难度档全池。
   * 必须与 ② 色彩族的可用态（usesFamily）一致，否则 UI 显示的族内品质
   * 与实际出题池脱节——点选挂留却仍在练 maj7 就是这样产生的。
   */
  private get isoPool(): string[] {
    const familyApplies =
      this.isoSubmode === 'fixedQuality' ||
      this.isoSubmode === 'sameRoot' ||
      this.isoSubmode === 'fixedShape';
    if (familyApplies && !this.state.isoColorFamilies.includes('all')) {
      const pool = qualitiesForFamilies(this.state.isoColorFamilies, this.state.difficultyTier);
      if (pool.length > 0) return pool;
    }
    return DIFFICULTY_TIERS[this.state.difficultyTier];
  }

  /** 新手引导：当前步骤索引（0~4），-1 表示未打开 */
  private onboardingStep = -1;
  /** 引导是否由用户手动重开（手动重开时跳过按钮不改状态） */
  private onboardingManual = false;

  private progression: Progression | null = null;
  private chords: ResolvedChord[] = [];
  private chordIdx = 0;
  /** 原始和弦索引 → 合并显示后的轮盘胶囊索引（相邻同和弦共用一个胶囊） */
  private chipIndexFor: number[] = [];
  private cleanCycles = 0;
  private cycleDirty = false;
  /** 自由弹奏模式实时五线谱带（浮岛内，透明底非卡片） */
  private roll = new PianoRoll(document.getElementById('piano-roll') as HTMLElement);
  // ---- 学谱模式（第五模式）：给谱 → 照弹 → 逐音判定 ----
  private scoreView: ScoreView | null = null;
  private followView: FollowView | null = null;
  private scoreExercise: ScoreExercise | null = null;
  private scoreIndex = 0;
  private scorePassed = new Set<number>();
  private scoreErrorIndex = -1;
  private scoreErrorTimer = 0;
  /** 弹错回滚中：忽略新输入，避免连续弹错造成视口来回抖动 */
  private scoreRollingBack = false;
  private scoreRollbackTimer = 0;
  // L2 节奏读谱：按住时长判定；默认由持久化偏好决定（默认开）
  private scoreTimingMode = this.state.scoreTimingEnabled;
  private scoreNoteOnAt = 0; // 当前音符按下时刻 performance.now()
  private scoreNoteOnIdx = -1; // 按下时对应的谱面音符索引
  private scoreNoteOnMidi = -1; // 按下时实际音高（避免跨音松开错配）
  private scoreOverdueMarked = false; // 本次按住是否已在超时瞬间即时标记为错误
  /** 识谱小节检测：本遍是否零错误；弹错即作废，整节从头重来 */
  private scoreMeasureDirty = false;
  /** 识谱小节检测：本节已零错误完成的遍数；目标由 state.scoreMeasureRepeatTarget 决定 */
  private scoreRepeatCount = 0;
  // 进行模式弹错重练门槛（非意犹未尽）：常态弹对 1 次即流转；一旦按错，需连续按对 3 次才切换
  private progStreak = 0;
  private progStreakRequired = 1;
  // 进行模式命中达标态：空档期（命中 → 下一和弦生效）整卡绿光 + 切换预告
  private progAchieved = false;
  // 弹错惩罚（双模式）：连续弹错 3 次 → 强制分解练习，正确弹完 3 遍分解和弦后解除
  private penaltyActive = false;
  /** 本次惩罚需要完成的分解遍数：弹错 3 遍、快反应超时 1 遍（见 docs/快反应计时与超时惩罚.md） */
  private penaltyRounds = 3;
  private wrongRun = 0; // 连续弹错计数（弹对即清零）
  /** 已计入 wrongRun 的错音：同一物理键按住不放只计一次，松开后可再次计入（连续弹错 3 次才能触发惩罚） */
  private wrongNotesCounted = new Set<number>();
  /** 正在观察 120ms 是否松开的经过音候选（不立即记错、不闪红、不参与 evaluate 判错） */
  private passingCandidates = new Map<number, { at: number; velocity: number; timer: number }>();
  private passingBudget = PASSING_TONE_BUDGET_PER_CHORD;
  private recentTargetVelocity = 88;
  private penaltyNotes: number[] = []; // 展示用：分解 MIDI 序列（按音高升序去重）
  private penaltySeq: number[] = []; // 判定用：音级序列（任意八度均可，按序比对）
  private arpSeq = 0; // 当前遍已按对音数
  private arpOkStreak = 0; // 已正确完成的遍数
  private arpPlayed: number[] = []; // 当前遍实际弹对的 MIDI 音（用于琴键音名与音名行逐音恢复）
  // 快反应计时（fixedShape 专属）：题目上屏起表，首个正确音按下停表，到点进分解惩罚
  private reactTimer: number | null = null;
  private reactState: 'idle' | 'running' = 'idle';
  /** 失焦停表是"暂停"而不是"作废"：回焦时全额重新起表 */
  private reactPaused = false;
  private reactWindowMs = REACT_LIMIT_MS;
  /** 用户正在操作控制区的截止时刻：这段窗口里不起表，选选项的时候不该被计时 */
  private reactHoldUntil = 0;
  /** 悬置期里的复检定时器：条件解除后自动补一次起表 */
  private reactHoldTimer: number | null = null;

  // 输入状态
  private physDown = new Set<number>();
  private sustained = new Set<number>();
  private held = new Set<number>();
  private pedalDown = false;
  private errored = new Set<number>();
  /** NoteOn 时记录 rawMidi → shiftedMidi：八度在按键期间变化时，NoteOff 仍能放对同一个音 */
  private noteOnShifts = new Map<number, number>();

  // 定时器
  private evaluateTimer: ReturnType<typeof setTimeout> | null = null;
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private advanceTimer: ReturnType<typeof setTimeout> | null = null;

  // 30 分钟计时器：弹奏自动启动，连续闲置自动暂停（长音按着不算闲置）
  private timerRemaining = 1800;
  private timerRunning = false;
  private timerInterval: ReturnType<typeof setInterval> | null = null;
  private lastPracticeActivityAt = 0;
  private timerAutoPaused = false;
  private static readonly PRACTICE_IDLE_PAUSE_MS = 35000;
  // 本轮训练粗略正确率：只统计计时中的单和弦 / 进行 / 识谱按键与错音，传递感觉而非精确度量
  private sessionNotes = 0;
  private sessionWrong = 0;
  private sessionSummary: { notes: number; wrong: number } | null = null;

  // 非核心视图与通用浮层交互（练琴状态机只保留编排，不持有渲染细节）
  private popovers = new PopoverController();
  private editorView!: EditorView;
  private reportView!: ReportView;
  /** 顶部轻提示：三级语义自动判定，× / 点击他处 / Esc 三条关闭途径 */
  private toast = new ToastController(document.getElementById('toast'));

  // i18n 动态文案重绘缓存
  private lastAudioStatus: AudioStatus = 'idle';
  /** 节拍器正在等待音频解锁：期间按钮固定显示"启动中…"，不被状态刷新覆盖 */
  private metroStarting = false;
  private lastToast: { key: I18nKey; args: Array<string | number> } | null = null;
  private lastVariantMoved: number | null = null;
  private lastMidiArgs: [string | null, boolean, number | null, number | null] | null = null;

  constructor() {
    // 音频缓冲档必须在任何 Tone 上下文创建前设定（stable 会创建自定义 latencyHint 的 Context）
    configureAudioBuffer(this.state.audioBufferMode);
    // 启动音乐由用户配置决定，默认开启；桌面壳与网页端共用同一偏好
    this.engine.setStartupJingleEnabled(this.state.startupJingleEnabled);
    this.engine.setTimbre(this.state.timbre);
    // 乐器 / 鼓组电平先记入引擎；音频解锁建链时自动补设，无需等待解锁
    this.engine.setInstrumentLevelDb(this.state.instrumentLevelDb);
    this.engine.setDrumLevelDb(this.state.drumLevelDb);
    // 节拍类型在启动节拍器之前下发；默认 off 不自动起拍，需用户点 ▶
    this.engine.setMetronomeStyle(this.state.metronomeStyle);
    this.keyboard.setPointerHandler((m, down, ev) => {
      // unlock 由 handleNoteOn / document 级监听负责，这里不再重复调用：
      // applyTimbreTone 每次都会重写共享滤波参数，多余的 unlock 会叠加噪声风险
      if (down) this.handleNoteOn(m, this.pointerVelocity(ev));
      else this.handleNoteOff(m);
    });
    this.stageIndex = currentStageIndex();
    if (isFirstTimeUser()) {
      // 首访只收敛计时阶段条；策略 / 节拍 / BPM 完整控制常驻显示
      document.body.classList.add('focus-onboarding');
    } else {
      this.reviewQueue = buildReviewQueue(3);
      this.reviewQueueIdx = 0;
    }
    // 新手档主引导：按顺序弹四种基础三和弦，不局限于首次用户或某一策略
    if (this.state.difficultyTier === 'beginner') this.teachIdx = 0;
    this.syncFreeDetectWindow();
    this.initTheme();
    this.renderUiScale();
    this.renderPodPin();
    this.initWindowControls();
    this.initTouchReveal();
    this.initPodHover();
    this.initTimerHover();
    this.initKeyboard();
    this.followView = new FollowView({
      engine: this.engine,
      keyboard: this.keyboard,
      bpmSource: () => this.state.bpm,
      transposeSemitones: () => this.state.transposeSemitones,
      showFingering: () => this.state.showFingering,
      // 转成的结果直接落进编辑器草稿：用户改名保存即可，不再手工重建
      onConverted: (result) => {
        if (!result.progression) return;
        this.editorView.openWithDraft(
          result.progression.chords,
          '',
          result.progression.defaultBpm
        );
        this.showToast(
          'app.converted-into-chords-rename',
          String(result.progression.chords.length)
        );
      },
      showToast: (key, ...args) => this.showToast(key, ...args),
    });
    // 恢复用户导入的自定义语言包（须早于 setLocale，否则自定义语言会被回退到源语言）
    loadCustomLocales();
    this.reportView = new ReportView(this.popovers);
    this.editorView = new EditorView({
      popovers: this.popovers,
      customProgressions: () => this.state.customProgressions,
      addProgression: (p) => { this.state.customProgressions.push(p); },
      addProgressions: (list) => { this.state.customProgressions.push(...list); },
      updateProgression: (id, p) => {
        const idx = this.state.customProgressions.findIndex((x) => x.id === id);
        if (idx >= 0) this.state.customProgressions[idx] = p;
        else this.state.customProgressions.push(p);
      },
      removeProgression: (id) => {
        this.state.customProgressions = this.state.customProgressions.filter((p) => p.id !== id);
        delete this.state.bpmMemory[id];
        // 若删除的正是当前进行，切回内置首条，避免残留已消失的进行
        if (this.progression?.id === id) this.setProgression(BUILTIN_PROGRESSIONS[0]);
      },
      neoSoulUnlocked: () => this.state.neoSoulUnlocked,
      bpm: () => this.state.bpm,
      voicingRange: () => this.voicingRange(),
      persist: () => this.persist(),
      selectProgression: (p) => this.setProgression(p),
      switchToProgressionMode: () => this.setMode('progression'),
      keyFilter: () => ({ tonic: this.state.progKeyTonic, mode: this.state.progKeyMode }),
      showToast: (key, ...args) => this.showToast(key, ...args),
      previewChord: (notes, spec) => {
        void this.engine.unlock().then(() =>
          this.engine.previewChord(notes, spec, this.state.previewOctaveShift));
      },
      previewProgression: (items) => {
        void this.engine.unlock().then(() =>
          this.engine.previewProgression(items, this.state.bpm, () => {}, () => {}, () => {}, this.state.previewOctaveShift));
      },
      cancelPreview: () => this.engine.cancelPreview(),
    });
    this.initControls();
    this.initWindowSizeAlert();
    this.initAudioLeadership();
    this.initDiskSyncRecovery();
    this.initDocsLink();
    this.initMidiAndQwerty();
    this.editorView.buildLibrarySelect();
    this.applyModeVisibility();
    // 节拍器每次启动都从「关」开始：不恢复运行态，杜绝任意点击解锁后被补启动
    this.setMetronome(false);
    // 恢复上次停留的训练模式（state.lastMode 兜底为单和弦）
    // 启动恢复时不发节拍器引导、不弹「已切换」toast：此时语言尚未应用（setLocale 在其后），
    // tr(p.name) 会在调用时被固化成中文名，即使之后 toast 按新语言重放也改不回来；
    // 且恢复状态并非用户主动切换，本就不该弹「已切换」。节拍器引导等 setLocale 之后再补
    this.setMode(this.state.lastMode, { skipProgMetronomeHint: true, skipProgSwitchToast: true });
    initModeThumb(); // 在首次恢复模式之后落位，避免滑块从左上角飞入
    this.restoreTimerProgress();
    this.updateTimerDisplay();
    this.updateTimerToggle();
    // 初始待激活态：呼吸脉冲引导新手完成首次点击
    this.updateAudioStatus('idle');
    this.initActivationRetry();
    this.initTooltips();
    onLocaleChange(() => this.refreshI18n());
    setLocale(this.state.locale); // 首次应用：捕获 DOM 中文原文 + 重绘全部动态文案
    this.maybeShowProgMetronomeHint(); // 启动即停在进行模式时，用当前语言补上首次引导
    this.initOnboarding();
    this.initAudioOutput();
    if (legacyStateFound) {
      this.showToast('app.legacy-local-data-was');
    }
  }

  private isoCurrentChord: ResolvedChord | null = null;

  private get isoChord(): ResolvedChord | null {
    return this.isoCurrentChord;
  }

  // ---------- 初始化 ----------

  /** 桌面壳无边框窗口的最小化 / 最大化 / 关闭；Web 版无 API 时静默跳过 */
  private initWindowControls(): void {
    const api = (window as unknown as {
      chordflowWindow?: {
        minimize(): void;
        toggleMaximize(): void;
        maximize(): void;
        close(): void;
        onMaximizedChange(callback: (maximized: boolean) => void): void;
      };
    }).chordflowWindow;
    if (!api) return;

    document.documentElement.classList.add('desktop-shell');
    $('win-min').addEventListener('click', () => api.minimize());
    $('win-max').addEventListener('click', () => api.toggleMaximize());
    $('win-close').addEventListener('click', () => api.close());
    api.onMaximizedChange((maximized) => {
      $('win-max').classList.toggle('is-maximized', maximized);
    });
    $('window-titlebar').addEventListener('dblclick', (event) => {
      if (!(event.target as HTMLElement).closest('.win-control')) api.toggleMaximize();
    });
  }

  /**
   * 触控屏手势：从屏幕顶部边缘下拉展开对应控件。
   * 左上角区域（计时器所在）下拉展开计时器，其余顶部区域下拉展开控制舱；
   * 向上滑回顶部则收起。鼠标悬停逻辑不受影响。
   */
  private initTouchReveal(): void {
    let startY = 0;
    let startX = 0;
    let tracking = false;
    const shell = $('pod-shell');
    const TOP_EDGE = 28; // 起始必须落在屏幕最上方 28px（触控热区）
    const THRESHOLD = 24; // 下拉/上滑超过 24px 才切换

    window.addEventListener('touchstart', (e) => {
      const t = e.touches[0];
      if (!t || t.clientY > TOP_EDGE) return;
      startY = t.clientY;
      startX = t.clientX;
      tracking = true;
    }, { passive: true });

    window.addEventListener('touchmove', (e) => {
      if (!tracking) return;
      const t = e.touches[0];
      if (!t) return;
      const dy = t.clientY - startY;
      const isTimerZone = startX < 140;
      if (dy > THRESHOLD) {
        if (isTimerZone) shell.classList.add('touch-timer-open');
        else shell.classList.add('touch-open');
      } else if (dy < -THRESHOLD) {
        shell.classList.remove('touch-open', 'touch-timer-open');
      }
    }, { passive: true });

    window.addEventListener('touchend', () => {
      tracking = false;
    }, { passive: true });
  }

  /**
   * 控制舱悬停展开的 JS 兜底。
   * 浏览器端纯 CSS `#pod-shell:hover #control-pod` 即可展开；但在桌面壳的无边框窗口里，
   * 顶部自定义标题栏带 `-webkit-app-region: drag`，会导致 :hover 的后代样式重算失效——
   * `:hover` 伪类命中了，`#control-pod` 却不重绘展开（实测 mouseenter 可靠触发，只有 CSS 重算缺失）。
   * 这里用 mouseenter / mouseleave 切 `js-pod-hover` class 强制重算，与 CSS :hover 叠加，
   * 浏览器端无副作用，桌面壳端起效。固定态 / 触控 / 下拉展开由各自 class 独立驱动，互不干扰。
   */
  private initPodHover(): void {
    const shell = $('pod-shell');
    shell.addEventListener('mouseenter', () => shell.classList.add('js-pod-hover'));
    shell.addEventListener('mouseleave', () => shell.classList.remove('js-pod-hover'));
  }

  /**
   * 计时器：可拖动到屏幕四边任意位置 + 动态悬停判定。
   * 悬停用当前位置推导的矩形（覆盖收起/展开两态几何），不随展开改变，避免抖动；
   * 拖动用 pointer 事件，移动超过阈值才判定为拖动，避免与点击计时冲突。
   */
  private initTimerHover(): void {
    const shell = $('pod-shell');
    const timer = document.querySelector<HTMLElement>('#pod-shell > .timer-group.feature');
    if (!timer) return;
    let leaveTimer = 0;
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let originX = 0;
    let originY = 0;

    const applyPosition = (x: number, y: number, snap = false) => {
      const w = timer.offsetWidth || 72;
      const h = timer.offsetHeight || 40;
      const margin = 4;
      let px = Math.max(margin, Math.min(x, window.innerWidth - w - margin));
      let py = Math.max(margin, Math.min(y, window.innerHeight - h - margin));
      if (snap) {
        // 松手时就近贴边：比较到四边的距离，选最近的一边吸附
        const dLeft = px;
        const dRight = window.innerWidth - w - px;
        const dTop = py;
        const dBottom = window.innerHeight - h - py;
        const min = Math.min(dLeft, dRight, dTop, dBottom);
        if (min === dLeft) px = margin;
        else if (min === dRight) px = window.innerWidth - w - margin;
        else if (min === dTop) py = margin;
        else py = window.innerHeight - h - margin;
        // 另一轴保持用户放置的位置：可停在四边任意高度/宽度，不强制贴角
      }
      timer.style.setProperty('--timer-x', `${Math.round(px)}px`);
      timer.style.setProperty('--timer-y', `${Math.round(py)}px`);
      // 计时器被拖离左上角后释放控制舱的 88px 占位，把宽度还给 transport
      shell.classList.toggle('timer-detached', Math.round(px) > 140);
      this.state.timerPosition = { x: Math.round(px), y: Math.round(py) };
    };

    // 恢复持久化位置
    if (this.state.timerPosition) {
      applyPosition(this.state.timerPosition.x, this.state.timerPosition.y);
    }

    // 悬停判定：矩形随计时器当前位置移动，覆盖收起态与展开态全部几何
    let inside = false;
    document.addEventListener('mousemove', (e) => {
      if (dragging) return;
      const r = timer.getBoundingClientRect();
      const hit = e.clientX >= r.left - 8 && e.clientX <= r.right + 120 &&
        e.clientY >= r.top - 6 && e.clientY <= r.bottom + 24;
      if (hit === inside) return;
      inside = hit;
      window.clearTimeout(leaveTimer);
      if (hit) shell.classList.add('timer-hover');
      else leaveTimer = window.setTimeout(() => {
        if (!inside) shell.classList.remove('timer-hover');
      }, 120);
    }, { passive: true });

    // 拖动：pointerdown 记录起点，超过 4px 才进入拖动模式
    timer.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('button') && !(e.target as HTMLElement).closest('.timer-trigger')) return;
      dragging = true;
      moved = false;
      startX = e.clientX;
      startY = e.clientY;
      originX = timer.getBoundingClientRect().left;
      originY = timer.getBoundingClientRect().top;
    });
    // 在 document 级监听，避免 pointer capture 在部分环境失效导致拖动不跟手
    document.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      timer.classList.add('dragging');
      applyPosition(originX + dx, originY + dy);
    });
    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      timer.classList.remove('dragging');
      if (moved) {
        // 移除 dragging 后恢复 transition，吸附动画可见
        const pos = this.state.timerPosition;
        applyPosition(pos?.x ?? 0, pos?.y ?? 0, true);
        // 拖动结束时抑制随后的 click，避免误触发计时开关
        $('timer-trigger').addEventListener('click', (ev) => {
          ev.stopPropagation();
          ev.preventDefault();
        }, { capture: true, once: true });
        this.persist();
      }
    };
    document.addEventListener('pointerup', endDrag);
    document.addEventListener('pointercancel', endDrag);
  }

  /** 桌面壳：让壳层原生下拉菜单跟随应用明暗主题 */
  private syncNativeTheme(): void {
    const api = (window as unknown as {
      chordflowWindow?: { setTheme?: (theme: 'light' | 'dark') => void };
    }).chordflowWindow;
    api?.setTheme?.(this.state.theme);
  }

  private initTheme(): void {
    document.documentElement.dataset.theme = this.state.theme;
    this.syncNativeTheme();
    $('theme-toggle').addEventListener('click', () => {
      this.state.theme = this.state.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = this.state.theme;
      this.syncNativeTheme();
      this.persist();
    });
  }

  /** 全局 GUI 缩放：zoom 同时影响布局与渲染，避免 transform 造成 fixed 定位偏移 */
  private renderUiScale(): void {
    document.documentElement.style.zoom = String(this.state.uiScale);
    // 同时把缩放值暴露给 CSS：vh 不随 zoom 折算，封顶高度要除以它才能落在视口内
    document.documentElement.style.setProperty('--ui-scale', String(this.state.uiScale));
    this.settingsPanel?.syncItem('ui-scale-group');
    this.updateWindowSizeAlert();
    this.schedulePodShellHeightSync();
  }

  /** 控制舱固定开关：状态与外壳高度 */
  private renderPodPin(): void {
    const shell = $('pod-shell');
    shell.classList.toggle('pinned', this.state.podPinned);
    this.settingsPanel?.syncItem('pod-pin-toggle');
    this.updatePodShellHeight();
  }

  /** 固定态下把控制舱实测高度写入外壳，让主卡随高度过渡上下移动 */
  private updatePodShellHeight(): void {
    const shell = $('pod-shell');
    if (!this.state.podPinned) {
      shell.style.height = '';
      return;
    }
    const pod = $('control-pod');
    // 高度补间期间外壳高度已由补间写入最终目标，禁止计时器/RO 用中间帧覆盖
    if (isPodHeightAnimating()) return;
    this.podStableHeight = pod.offsetHeight;
    // 控制舱为 absolute，用 offsetHeight 读取实际内容高度（含换行后的高度）；同值不重写，避免多余重算
    const next = `${pod.offsetHeight + 12}px`;
    if (shell.style.height !== next) shell.style.height = next;
  }

  /** 延迟二次同步：等文案/字体/换行过渡稳定后再量一次，并记录稳定期位置供 resize FLIP 使用 */
  private schedulePodShellHeightSync(): void {
    this.updatePodShellHeight();
    for (const id of this.podShellSyncTimers) window.clearTimeout(id);
    this.podShellSyncTimers = [];
    for (const delay of [120, 360]) {
      const id = window.setTimeout(() => {
        this.updatePodShellHeight();
        this.captureStablePodSnapshot();
      }, delay);
      this.podShellSyncTimers.push(id);
    }
  }

  private captureStablePodSnapshot(): void {
    this.podStableSnapshot = captureLayoutFrames();
    this.podStableHeight = $('control-pod').offsetHeight;
  }

  /**
   * 新手引导：功能简介。步骤内容以符号键声明，由 t() 按当前语言取文案，
   * 支持简单 <em>/<br/> 标记（内容由代码定义，非用户输入，安全）。
   */
  private static readonly ONBOARDING_STEPS: Array<{
    titleKey: I18nKey;
    bodyKey: I18nKey;
    taglineKey: I18nKey;
    sketch?: boolean;
  }> = [
    {
      titleKey: 'app.first-wake-up',
      bodyKey: 'app.browsers-need-a-little',
      taglineKey: 'app.tap-anywhere-or-hit',
    },
    {
      titleKey: 'app.meet-your-keys',
      bodyKey: 'app.plug-in-a-midi',
      taglineKey: 'app.keyboard-is-the-door',
      sketch: true,
    },
    {
      titleKey: 'app.five-modes-pick',
      bodyKey: 'tour.step-modes-body',
      taglineKey: 'app.curiosity-is-the-best',
    },
    {
      titleKey: 'app.judge-is-strict-but',
      bodyKey: 'tour.step-judging-body',
      taglineKey: 'app.slow-and-steady-every',
    },
    {
      titleKey: 'app.ready-to-read-notes',
      bodyKey: 'app.sight-reading',
      taglineKey: 'app.reading-music-starts',
    },
    {
      titleKey: 'app.whole-playbook-one-tap',
      bodyKey: 'app.how-all-five-modes',
      taglineKey: 'app.take-a-look-around',
    },
  ];

  /** 打开引导（首次自动 / 配置手动重开）；配置面板入口无参调用即视为手动重开 */
  openOnboarding(manual = true): void {
    this.onboardingManual = manual;
    this.onboardingStep = 0;
    this.renderOnboarding();
    $('onboarding-modal').classList.remove('hidden');
  }

  /** 关闭引导：首次流程标记完成，手动重开不改变标记 */
  private closeOnboarding(completed: boolean): void {
    $('onboarding-modal').classList.add('hidden');
    this.onboardingStep = -1;
    if (completed && !this.onboardingManual) {
      this.state.onboardingDone = true;
      this.persist();
    }
    this.onboardingManual = false;
  }

  /** 渲染当前步骤：标题 / 圆点 / 正文 / 按钮态，复用液态入场动效 */
  private renderOnboarding(): void {
    const i = this.onboardingStep;
    const steps = Trainer.ONBOARDING_STEPS;
    if (i < 0 || i >= steps.length) return;
    const step = steps[i];
    $('onboarding-title').textContent = t('tour.welcome-title');
    const dots = $('onboarding-dots');
    dots.innerHTML = '';
    steps.forEach((_, k) => {
      const d = document.createElement('span');
      d.className = `onboarding-dot${k === i ? ' active' : ''}`;
      dots.appendChild(d);
    });
    const body = $('onboarding-body');
    body.innerHTML = '';
    const card = document.createElement('div');
    card.className = 'onboarding-step';
    const h3 = document.createElement('h3');
    h3.textContent = t('app.step', String(i + 1), String(steps.length)) + ' · ' + t(step.titleKey);
    const p = document.createElement('p');
    p.innerHTML = t(step.bodyKey);
    const tag = document.createElement('p');
    tag.innerHTML = `<em>${t(step.taglineKey)}</em>`;
    card.append(h3, p);
    // 正文里的说明页链接直接绑：不依赖 document 捕获阶段是否被别的层拦住
    card.querySelectorAll('a[href$="docs.html"]').forEach((a) => {
      a.addEventListener('click', (event) => {
        event.preventDefault();
        this.openDocsHtml(a as HTMLAnchorElement);
      });
    });
    if (step.sketch) {
      // 极简位置示意图：只画顶部右侧两个高亮锚点，不用真实截图（避免主题/语言/UI 变化导致过时）
      const sketch = document.createElement('div');
      sketch.className = 'onboarding-sketch';
      sketch.setAttribute('aria-hidden', 'true');
      sketch.innerHTML =
        `<span class="os-label">${t('app.midi-status')}</span>` +
        '<i class="os-dot os-dot-midi"></i>' +
        `<span class="os-config">${t('pod.config')}</span>`;
      card.appendChild(sketch);
    }
    card.append(tag);
    body.appendChild(card);
    ($('onboarding-prev') as HTMLButtonElement).disabled = i === 0;
    const last = i === steps.length - 1;
    ($('onboarding-next') as HTMLButtonElement).textContent = last
      ? t('tour.finish-cta')
      : t('app.continue');
  }

  /** 绑定引导按钮与首次自动弹出 */
  private initOnboarding(): void {
    $('onboarding-close').addEventListener('click', () => this.closeOnboarding(false));
    $('onboarding-skip').addEventListener('click', () => this.closeOnboarding(false));
    $('onboarding-prev').addEventListener('click', () => {
      if (this.onboardingStep > 0) {
        this.onboardingStep--;
        this.renderOnboarding();
      }
    });
    $('onboarding-next').addEventListener('click', () => {
      if (this.onboardingStep < Trainer.ONBOARDING_STEPS.length - 1) {
        this.onboardingStep++;
        this.renderOnboarding();
      } else {
        this.closeOnboarding(true);
      }
    });
    if (!this.state.onboardingDone) this.openOnboarding(false);
  }

  /** 按缩放折算后的有效视窗判断是否需要提醒最大化 */
  private updateWindowSizeAlert(): void {
    const w = window.innerWidth * this.state.uiScale;
    const h = window.innerHeight * this.state.uiScale;
    $('window-size-alert').classList.toggle(
      'hidden',
      !(w < 1200 || h < 680) || this.sizeAlertDismissed
    );
  }

  /** 视窗小于 1200×680（按缩放折算）时显示非阻塞提醒；尺寸恢复后自动消失 */
  /** 多标签单音频主控：同一浏览器多个 ChordFlow 标签页里只有一个真正发声与解码采样，
   * 避免连点 Dock 新开标签页时每页各吃 ~384MB 并各自播放声音；用户切回旧标签点击后自动接管。 */
  private initAudioLeadership(): void {
    const KEY = 'chordflow_audio_owner';
    const tabId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const readOwner = (): { id: string; at: number } | null => {
      try {
        return JSON.parse(localStorage.getItem(KEY) ?? 'null') as { id: string; at: number } | null;
      } catch {
        return null;
      }
    };
    const claim = (force = false): void => {
      const owner = readOwner();
      if (!force && owner && owner.id !== tabId && Date.now() - owner.at < 15_000) return;
      try {
        localStorage.setItem(KEY, JSON.stringify({ id: tabId, at: Date.now() }));
      } catch {
        /* localStorage 不可用时退化为各页独立 */
        this.engine.exitStandby();
        return;
      }
      this.engine.exitStandby();
    };
    // 新打开的标签页是当前用户正在看的页面：直接接管主控权，旧标签收到 storage 事件后进入 standby
    claim(true);
    window.addEventListener('storage', (e) => {
      if (e.key !== KEY) return;
      const owner = readOwner();
      if (!owner) return;
      if (owner.id === tabId) this.engine.exitStandby();
      else this.engine.enterStandby();
    });
    // 用户主动点到本窗口（点击/按键/触摸）时夺回主控权
    const claimOnInteract = () => claim(true); // 用户显式操作哪个窗口，哪个窗口就是主控
    window.addEventListener('pointerdown', claimOnInteract, { capture: true });
    window.addEventListener('keydown', claimOnInteract, { capture: true });
    // 心跳续租 + 失主接管（关闭标签后其他标签最迟 15s 自动接管）
    window.setInterval(() => {
      if (this.engine.isStandby()) claim(false);
      else claim(true);
    }, 4000);
    window.addEventListener('pagehide', () => {
      const owner = readOwner();
      if (owner && owner.id === tabId) {
        try {
          localStorage.removeItem(KEY);
        } catch {
          /* ignore */
        }
      }
    });
  }

  private initDiskSyncRecovery(): void {
    let toastAt = 0;
    window.addEventListener('chordflow:disk-sync-failed', () => {
      const now = Date.now();
      if (now - toastAt < 30_000) return; // 30 秒内最多提示一次，不刷屏
      toastAt = now;
      this.toast.show(t('app.disk-sync-failed'));
    });
  }

  private initWindowSizeAlert(): void {
    const check = () => this.updateWindowSizeAlert();
    $('maximize-now').addEventListener('click', () => {
      const api = (window as unknown as {
        chordflowWindow?: { maximize?: () => void };
      }).chordflowWindow;
      if (api?.maximize) api.maximize();
      else if (document.documentElement.requestFullscreen) {
        void document.documentElement.requestFullscreen().catch(() => {});
      }
    });
    $('dismiss-size-alert').addEventListener('click', () => {
      this.sizeAlertDismissed = true;
      check();
    });
    window.addEventListener('resize', () => {
      check();
      this.updatePodShellHeight();
      this.updateOverflowConfigEntry();
      // 媒体查询会改 --tape-cell：行高变了必须重新量、原地重新落位，否则带子会偏出窗口
      this.scheduleTapeRelayout();
      // 拖拽结束（停顿 90ms）后做一次回行 FLIP 与高度补间，避免拖动过程中每帧生成动画
      window.clearTimeout(this.podResizeFlipTimer);
      this.podResizeFlipTimer = window.setTimeout(() => {
        const oldSnapshot = this.podStableSnapshot;
        const oldH = this.podStableHeight;
        const newH = $('control-pod').offsetHeight;
        playLayoutFrames(oldSnapshot);
        if (oldH > 0) animatePodHeight(oldH, newH);
        this.schedulePodShellHeightSync();
      }, 90);
    });
    // 尺寸闭环：摘要字数变长、胶囊折行、计时器列宽变化时，只要控制舱实际高度变了就同步外壳
    if (typeof ResizeObserver !== 'undefined') {
      this.podResizeObserver = new ResizeObserver(() => {
        this.updatePodShellHeight();
      });
      this.podResizeObserver.observe($('control-pod'));
    }
    check();
    this.updateOverflowConfigEntry();
    this.captureStablePodSnapshot();
  }

  /** 内容横向溢出时显示固定配置入口，避免滚动条被隐藏后无法点开配置 */
  private updateOverflowConfigEntry(): void {
    const btn = $('kb-settings-fixed');
    const overflow = document.documentElement.scrollWidth > window.innerWidth + 2;
    btn.classList.toggle('is-overflow', overflow);
  }

  private initKeyboard(): void {
    // 键数选择控件已迁入配置面板（见 settings/schema.ts），这里只负责首次绘制
    this.keyboard.render(this.state.keyboardSize);
  }

  /**
   * 「玩法说明」链接：页面里是普通 `<a href="docs.html" target="_blank">`。
   * 桌面壳的 WebView 不替网页开新窗口，点下去什么都不会发生，
   * 所以壳内改成调原生命令，把说明页开成独立窗口；网页版仍走默认跳转。
   */
  private initDocsLink(): void {
    const core = (window as { __TAURI__?: { core?: { invoke?: (cmd: string, args?: unknown) => Promise<unknown> } } })
      .__TAURI__?.core;
    if (!core?.invoke) return;
    // 捕获阶段拦，避开引导层自己的点击处理（点任意处继续下一步）
    document.addEventListener('click', (event) => {
      const node = event.target as HTMLElement | null;
      const link = node?.closest?.('a[href$="docs.html"]') as HTMLAnchorElement | null;
      if (!link) return;
      event.preventDefault();
      this.openDocsHtml(link);
    }, true);
  }

  /** 最近一次发起打开说明页的时刻：挡住「委托 + 直接绑定」双触发 */
  private docsOpenAt = 0;

  /**
   * 打开说明页：壳内走原生命令开独立窗口；万一命令失败，就地跳转也比点了没反应强。
   * 网页版没有壳命令，保持新标签页打开。
   */
  private openDocsHtml(link?: HTMLAnchorElement | null): void {
    const now = Date.now();
    if (now - this.docsOpenAt < 600) return;
    this.docsOpenAt = now;
    const href = link?.getAttribute('href') ?? 'docs.html';
    const invoke = (window as { __TAURI__?: { core?: { invoke?: (cmd: string) => Promise<unknown> } } })
      .__TAURI__?.core?.invoke;
    if (!invoke) {
      window.open(href, '_blank', 'noopener');
      return;
    }
    diag('DOCS 发起打开');
    void invoke('open_docs')
      .then(() => diag('DOCS 打开返回'))
      .catch((err) => {
        diag(`DOCS 打开失败 ${String(err)}`);
        window.location.assign(href);
      });
  }

  private initMidiAndQwerty(): void {
    this.midi.attachQwerty(window);
    // 真机诊断：仅桌面壳 + 进程带 CHORDFLOW_MIDI_DIAG=1 时挂上日志写入（见 src/diagLog.ts）
    const core = (window as { __TAURI__?: { core?: { invoke?: (cmd: string, args?: unknown) => Promise<unknown> } } })
      .__TAURI__?.core;
    if (core?.invoke) {
      const invoke = core.invoke;
      void invoke('diag_enabled')
        .then((on) => {
          if (!on) return;
          setDiagSink((line) => void invoke('diag_log', { line }));
          diag('===== 诊断开始 =====');
        })
        .catch(() => {});
    }
    void this.midi.init();
    // 每次交互都尝试解锁（引擎内部去重）；首次成功解锁并加载音色后播放启动琶音；
    // 启动音乐播放中再点击 → 跳过音乐（600ms 冷却防止首次点击即跳）
    const unlock = () => {
      if (this.engine.isJinglePlaying()) {
        this.trySkipJingle();
        return;
      }
      void this.engine.unlock(this.mode !== 'score' && !this.previewing);
    };
    document.addEventListener('pointerdown', unlock);
    document.addEventListener('keydown', unlock);
    // 应用脚本执行完之前（首屏那几百毫秒）用户可能已经点过「开启声音」：
    // 那一下没有监听器接住，index.html 的开机脚本记在 __cfEarlyGesture 里，这里补一次解锁。
    if ((window as { __cfEarlyGesture?: boolean }).__cfEarlyGesture) {
      (window as { __cfEarlyGesture?: boolean }).__cfEarlyGesture = false;
      unlock();
    }
    this.engine.setStatusCallback((s) => this.updateAudioStatus(s));
    // 启动音乐播放期间键盘进入灰色禁用状态并显示跳过提示，结束后恢复
    this.engine.setJingleCallback((playing, blocking) => {
      this.jingleStartedAt = playing ? Date.now() : 0;
      // 非阻塞确认音不禁用键盘；完整欢迎曲才进入禁用 + 跳过状态
      this.keyboard.setDisabled(playing && blocking);
      $('jingle-skip-hint').classList.toggle('hidden', !(playing && blocking));
    });
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLSelectElement) && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        // 跟弹模式：空格是传输键（播放 / 暂停 / 继续）
        if (this.mode === 'follow') this.followView?.toggleTransport();
        else if (this.mode !== 'free') this.previewCurrent(); // 自由弹奏无示范目标
      }
      // Esc 关闭浮层统一由 PopoverController 处理
    });
    // 页面失焦时按键事件可能丢失：统一 panic release，防止切走窗口后残留延音
    window.addEventListener('blur', () => {
      this.releaseAllNotes();
      // 快反应计时在后台不许继续走：否则切回来会发现自己已被罚
      if (this.reactState === 'running') {
        this.reactPaused = true;
        this.disarmReactionClock();
      }
    });
    window.addEventListener('focus', () => this.rearmReactionClockAfterFocus());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        this.releaseAllNotes();
        if (this.reactState === 'running') {
          this.reactPaused = true;
          this.disarmReactionClock();
        }
      } else {
        this.rearmReactionClockAfterFocus();
      }
    });
  }

  /** Tooltip 统一挂在 body 上：按布局像素钳制到视口四边，原本会越界时从原位置平滑推回边界内 */
  private initTooltips(): void {
    const tip = document.createElement('div');
    tip.className = 'app-tooltip';
    tip.setAttribute('role', 'tooltip');
    tip.setAttribute('aria-hidden', 'true');
    document.body.appendChild(tip);

    const GAP = 9;
    const MARGIN = 8;
    const TIP_MAX_W = 260;
    const FADE_DELAY_MS = 350; // 与 CSS .app-tooltip.visible 的 transition-delay 对齐
    const PUSH_MS = 220;
    const PUSH_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

    let active: HTMLElement | null = null;
    let pushAnim: Animation | null = null;
    const stopPush = () => {
      if (pushAnim) {
        pushAnim.cancel();
        pushAnim = null;
      }
    };

    const hide = () => {
      active = null;
      stopPush();
      tip.classList.remove('visible');
      tip.setAttribute('aria-hidden', 'true');
    };

    const show = (el: HTMLElement) => {
      const text = el.getAttribute('data-tip');
      if (!text) {
        hide();
        return;
      }
      if (active === el && tip.classList.contains('visible')) return;
      active = el;
      stopPush();
      tip.textContent = text;
      tip.classList.remove('visible', 'tip-down');

      // 界面缩放（<html> zoom）下：样式里的 left/top 是布局像素，getBoundingClientRect / innerWidth 是放大后的视觉像素。
      // 统一换算回布局像素再定位与钳制，否则放大后气泡会整体冲出右/下边界。
      const zoomProp = parseFloat(getComputedStyle(document.documentElement).zoom);
      const ratio = Number.isFinite(zoomProp) && zoomProp > 0 ? zoomProp : 1;
      const viewW = window.innerWidth / ratio;
      const viewH = window.innerHeight / ratio;
      const margin = MARGIN / ratio;
      const gap = GAP / ratio;
      tip.style.maxWidth = `${Math.max(120, Math.min(TIP_MAX_W, viewW - margin * 2))}px`;

      const w = tip.offsetWidth;
      const h = tip.offsetHeight;
      const hostRect = el.getBoundingClientRect();
      const hostL = hostRect.left / ratio;
      const hostT = hostRect.top / ratio;
      const hostW = hostRect.width / ratio;
      const hostH = hostRect.height / ratio;

      // 期望位置：宿主上方居中；上方放不下翻到下方；下方也放不下则整体钳在视口内
      const desiredLeft = hostL + hostW / 2 - w / 2;
      let down = false;
      let top = hostT - gap - h;
      if (top < margin) {
        const below = hostT + hostH + gap;
        if (below + h <= viewH - margin || below <= margin) {
          top = below;
          down = true;
        } else {
          top = margin;
        }
      }
      let clampedTop = Math.min(Math.max(top, margin), Math.max(margin, viewH - h - margin));
      const maxLeft = Math.max(margin, viewW - w - margin);
      const left = Math.min(Math.max(desiredLeft, margin), maxLeft);
      const overflowX = desiredLeft - left;
      const overflowY = top - clampedTop;

      tip.classList.toggle('tip-down', down);
      tip.style.left = `${left}px`;
      tip.style.top = `${clampedTop}px`;
      const arrow = Math.min(Math.max(hostL + hostW / 2 - left, 14), Math.max(14, w - 14));
      tip.style.setProperty('--tip-arrow-x', `${arrow}px`);
      tip.setAttribute('aria-hidden', 'false');
      tip.classList.add('visible');

      // 越界处理：气泡出现在原本会溢出的位置，与淡入同一时刻开始，平滑滑回边界内
      if ((Math.abs(overflowX) > 0.5 || Math.abs(overflowY) > 0.5) && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        pushAnim = tip.animate(
          [
            { transform: `translate(${overflowX}px, ${overflowY}px)` },
            { transform: 'translate(0px, 0px)' },
          ],
          { duration: PUSH_MS, delay: FADE_DELAY_MS, easing: PUSH_EASE, fill: 'backwards' }
        );
        void pushAnim.finished
          .then(() => {
            pushAnim = null;
          })
          .catch(() => {});
      }
    };

    const closestTip = (target: EventTarget | null): HTMLElement | null =>
      target instanceof Element ? target.closest<HTMLElement>('[data-tip]') : null;

    // 事件委托：动态生成的 MIDI 设备项、编辑器按钮同样获得边缘钳制
    document.addEventListener('pointerover', (e) => {
      const el = closestTip(e.target);
      if (el && el !== active) show(el);
    });
    document.addEventListener('pointerout', (e) => {
      const el = closestTip(e.target);
      if (!el) return;
      if (e.relatedTarget instanceof Node && el.contains(e.relatedTarget)) return;
      hide();
    });
    document.addEventListener('focusin', (e) => {
      const el = closestTip(e.target);
      if (el) show(el);
    });
    document.addEventListener('focusout', hide);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
  }

  /** 激活提示胶囊可点击重试：偶发浏览器策略挂起/首次恢复失败时，点击提示文字触发二次解锁 */
  private initActivationRetry(): void {
    $('audio-status').addEventListener('click', () => {
      if (!this.engine.isAudioActive()) {
        void this.engine.unlock(true);
        return;
      }
      // 已激活但音色离线 / 失败：点击立即探测并补载（不必等自动重连的 5 秒间隔或刷新页面）
      if (this.lastAudioStatus === 'offline' || this.lastAudioStatus === 'error') {
        this.engine.retrySamples();
      }
    });
  }

  /**
   * 悬停模式下 <select> 的原生下拉会离开控制舱热区：
   * 打开期间强制保持控制舱展开，避免下拉刚出现就被收起动画打断。
   */
  private setupPodSelectHold(): void {
    const shell = $('pod-shell');
    const pod = $('control-pod');
    const release = (): void => shell.classList.remove('select-open');
    pod.addEventListener('pointerdown', (e) => {
      if ((e.target as Element).closest('select')) shell.classList.add('select-open');
    });
    pod.addEventListener('change', (e) => {
      if ((e.target as Element).closest('select')) window.setTimeout(release, 0);
    });
    document.addEventListener('pointerdown', (e) => {
      if (!shell.classList.contains('select-open')) return;
      if (!(e.target as Element).closest('select')) release();
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') release();
    });
  }

  /** 立即隐藏色彩族提示并取消待执行的淡出计时 */
  private hideFamilyHint(): void {
    if (this.familyHintTimer) clearTimeout(this.familyHintTimer);
    this.familyHintTimer = null;
    const el = $('family-hint');
    el.classList.add('hidden');
    el.classList.remove('family-hint-in', 'family-hint-out');
  }

  /** 显示「品质 · 色彩族」；transient=true 用于单和弦答对后的低频反馈 */
  private showFamilyHint(quality: string, transient: boolean): void {
    if (!this.state.showFamilyTag) {
      this.hideFamilyHint();
      return;
    }
    const meta = getQualityMeta(quality);
    if (!meta) return;
    const family = getColorFamily(meta.familyId);
    if (!family) return;
    const el = $('family-hint');
    el.textContent = `${quality} · ${t(COLOR_FAMILY_KEY[family.id])}`;
    // 文字与辉光跟随该和弦所属族色，强化"品质 → 色彩族"的视觉语义；
    // 取墨色档（--fam-ink-*）而不是主色：这颗字落在卡片浅底上，亮模式下霓虹金当字只有 1.4:1
    el.style.setProperty('--fam-hint', `var(--fam-ink-${meta.familyId})`);
    // 重启显隐动画：移除类 → 强制重排 → 重新加入，确保连续识别也重新播放
    el.classList.remove('hidden', 'family-hint-in', 'family-hint-out');
    void el.offsetWidth;
    el.classList.add('family-hint-in');
    if (this.familyHintTimer) clearTimeout(this.familyHintTimer);
    this.familyHintTimer = null;
    if (!transient) return;
    this.familyHintTimer = setTimeout(() => {
      el.classList.remove('family-hint-in');
      el.classList.add('family-hint-out');
      this.familyHintTimer = setTimeout(() => {
        el.classList.add('hidden');
        this.familyHintTimer = null;
      }, 420);
    }, 1800);
  }

  /** 单和弦答对后的低频反馈；自由弹奏由 updateFreeDetection 驱动 */
  private flashFamilyTag(): void {
    if (!this.state.showFamilyTag || this.mode !== 'isolated') return;
    const quality = this.isoCurrentChord?.spec.quality;
    if (quality) this.showFamilyHint(quality, true);
  }

  /** 状态胶囊文案统一写入内层 .pill-text（外层须保持 overflow:visible 供光环与 tooltip 溢出） */
  private setPillText(id: string, text: string): void {
    const el = $(id);
    const inner = el.querySelector('.pill-text');
    if (inner) inner.textContent = text;
    else el.textContent = text; // 结构缺失时兜底，避免整段状态消失
    // 胶囊收起为纯状态点时，读屏仍能拿到完整状态
    el.setAttribute('aria-label', text);
  }

  /** 状态胶囊的完整说明写入悬浮气泡：常驻只留短标签，气泡承载完整操作引导 */
  private setPillTip(id: string, tip: string): void {
    $(id).setAttribute('data-tip', tip);
  }

  /** 当前音色的说明文案（返回符号键，由调用方 t() 翻译） */
  private timbreKey(): I18nKey {
    return this.state.timbre === 'brass'
      ? 'app.bright-entrance-great'
      : this.state.timbre === 'sine'
        ? 'app.pure-no-fuss-just'
        : this.state.timbre === 'dx7ep'
          ? 'app.bright-a-little-bell'
          : this.state.timbre === 'moogep'
            ? 'app.warm-soft-slightly-hazy'
            : 'app.warm-when-you-whisper';
  }

  /**
   * 首屏激活引导的显隐严格跟随音频真实状态：
   * - ready（音频已激活）→ 消失；
   * - idle / loading / error / offline → 保留，按钮文案随之变化（error / offline 明确为重试）。
   * 不再以“点击过按钮”为消失条件，避免解锁失败后引导提前消失造成无声困惑。
   */
  private syncStarterGuide(s: AudioStatus): void {
    const guide = $('starter-guide');
    const btn = $('audio-activate') as HTMLButtonElement;
    if (!guide || !btn) return;
    guide.classList.toggle('hidden', s === 'ready');
    btn.textContent = s === 'ready' ? t('app.sound')
      : s === 'loading' ? t('app.loading-2')
        : s === 'error' || s === 'offline' ? t('app.retry') : t('pod.enable-sound');
    btn.disabled = s === 'loading' || s === 'ready';
  }

  private updateAudioStatus(s: AudioStatus): void {
    this.lastAudioStatus = s;
    this.syncStarterGuide(s);
    const el = $('audio-status');
    el.classList.remove('ok', 'warn', 'pulse', 'compact-status');
    // 常驻只保留短标签，完整操作引导收入悬浮气泡，避免长文案挤占顶栏或被省略号截断
    if (s === 'loading') {
      this.setPillText('audio-status', t('app.loading-3'));
      this.setPillTip('audio-status', t('app.loading-the-timbre-please'));
    } else if (s === 'ready') {
      // 正常态无需常驻文字：收成状态点，音色说明与状态保留在气泡和 aria-label
      this.setPillText('audio-status', t('app.ready-2'));
      this.setPillTip('audio-status', `${t('app.ready-2')} · ${t(this.timbreKey())}`);
      el.classList.add('ok', 'compact-status');
    } else if (s === 'offline') {
      // 本地服务（5191）没在跑：采样请求全是连接被拒。这和「音色解码失败」不是一回事，
      // 不能让用户去刷新页面（服务不在时刷新只会看到浏览器无法访问），等它回来会自动补载。
      this.setPillText('audio-status', t('app.audio-offline'));
      this.setPillTip('audio-status', t('app.local-service-unreachable'));
      el.classList.add('warn');
    } else if (s === 'error') {
      this.setPillText('audio-status', t('app.audio-error'));
      // 红灯要能自证：把「当前音色那个包报了什么错 / 几个采样没解开」写进气泡，
      // 按 pack 取明细，避免 Rhodes 失败、DX7 成功时拿另一包的数字（如 36/36）糊弄人。
      const rep = this.engine.loadReport;
      const packName = this.state.timbre === 'dx7ep' ? 'dx7' : 'rhodes';
      const packErr = rep?.packs?.[packName]?.error;
      const detail = packErr
        ? ` · ${packErr}`
        : rep && rep.attempted
          ? rep.loaded === 0
            ? ` · ${rep.firstError || '0/' + rep.attempted}`
            : ` · ${rep.loaded}/${rep.attempted}`
          : '';
      this.setPillTip('audio-status', t('app.timbre-failed-to-load') + detail);
      el.classList.add('warn');
    } else {
      // 待激活态：呼吸脉冲引导新手完成首次点击；重试说明收入 tooltip
      this.setPillText('audio-status', t('pod.activated'));
      this.setPillTip('audio-status', t('app.click-once-for-sound'));
      el.classList.add('pulse');
    }
    // 采样就绪通常也意味着本地服务已恢复：若之前落盘失败过，立即补推一次练习记录
    if (s === 'ready') flushDiskSyncNow();
    // 音频状态变化会改变节拍播放按钮的提示文案
    this.updateMetroPlay();
  }

  private updateMidiStatus(
    deviceName: string | null,
    supported: boolean,
    detectedKeys: number | null,
    rawKeyCount: number | null,
    silent = false
  ): void {
    this.lastMidiArgs = [deviceName, supported, detectedKeys, rawKeyCount];
    const el = $('midi-status');
    if (!supported) {
      this.setPillText('midi-status', t('app.web-midi'));
      this.setPillTip('midi-status', t('app.web-midi-is-unavailable'));
      el.classList.add('warn');
    } else if (deviceName) {
      const multi = this.midiDevices.filter((d) => d.connected).length;
      const autoIdle = this.midiSelectionMode === 'auto' && this.midiActiveId === null;
      const modeLabel =
        this.midiSelectionMode === 'auto'
          ? t('app.auto-active-first')
          : this.midiSelectionMode === 'all'
            ? t('app.all-devices')
            : t('app.locked');
      const shownName = autoIdle ? t('app.auto-devices', multi) : deviceName;
      // 气泡承载完整信息：设备名 + 键数 + 监听模式 + 点击切换引导
      let tip = t('app.connected-2', shownName);
      if (detectedKeys) tip += t('app.keys-7', detectedKeys);
      tip += ` · ${modeLabel} · ${t('app.click-to-switch-midi')}`;
      this.setPillText('midi-status', t('app.midi'));
      this.setPillTip('midi-status', tip);
      if (detectedKeys) {
        // 设备键数与当前视图不一致时自动切换键盘视图
        if (detectedKeys !== this.state.keyboardSize && !silent) {
          const size = detectedKeys as KeyboardSize;
          this.state.keyboardSize = size;
          ($('kb-size') as HTMLSelectElement).value = String(size);
          this.keyboard.render(size);
          this.reapplyTarget();
          this.persist();
        }
        // 非标设备（少于 37 键或大于 61 键）：温和提示适配情况，数秒后自动消失
        if (!silent && rawKeyCount !== null && (rawKeyCount < 37 || rawKeyCount > 61)) {
          if (rawKeyCount < 37) {
            this.showToast('app.adapted-a-key-device', 37, rawKeyCount);
          } else {
            this.showToast('app.adapted-a-key-device-2', detectedKeys, rawKeyCount);
          }
        }
      }
      el.classList.add('ok');
    } else {
      this.setPillText('midi-status', t('pod.midi'));
      this.setPillTip('midi-status', t('app.midi-device-found-computer'));
    }
  }

  /** MIDI 设备选择菜单：全部设备 + 各输入端口列表（当前监听项打勾） */
  private renderMidiMenu(): void {
    const menu = $('midi-menu');
    if (this.midiDevices.length === 0) {
      menu.innerHTML =
        `<div class="midi-item dim">${t('app.midi-input-detected-connected')}</div>`;
      return;
    }
    const autoActive = this.midiSelectionMode === 'auto';
    const allActive = this.midiSelectionMode === 'all';
    const rows = this.midiDevices
      .map((d) => {
        const active = this.midiSelectionMode !== 'all' && this.midiActiveId === d.id;
        return `<button class="midi-item ${d.connected ? '' : 'off'} ${active ? 'active' : ''}" data-id="${d.id}">
          <span class="midi-dot ${d.connected ? 'on' : ''}"></span>
          <span class="midi-name" data-tip="${d.name}">${d.name}</span>
          <span class="midi-check">${active ? '✓' : d.connected ? '' : t('app.connected-3')}</span>
        </button>`;
      })
      .join('');
    menu.innerHTML =
      `<div class="midi-menu-title">${t('app.monitored-device-click')}</div>` +
      `<button class="midi-item auto ${autoActive ? 'active' : ''}" data-mode="auto" data-tip="${t('app.auto-select-the-device')}">
        <span class="midi-dot on"></span><span class="midi-name">${t('app.auto-active-first')}</span>
        <span class="midi-check">${autoActive ? '✓' : ''}</span>
      </button>` +
      `<button class="midi-item all ${allActive ? 'active' : ''}" data-mode="all">
        <span class="midi-dot on"></span><span class="midi-name">${t('app.all-devices')}</span>
        <span class="midi-check">${allActive ? '✓' : ''}</span>
      </button>` +
      rows;
    menu.querySelectorAll<HTMLElement>('.midi-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode;
        if (mode === 'auto') this.midi.selectAuto();
        else if (mode === 'all') this.midi.selectAll();
        else if (btn.dataset.id) this.midi.selectDevice(btn.dataset.id);
        this.popovers.close($('midi-menu'));
      });
    });
  }

  private jingleStartedAt = 0;

  /** 跳过启动音乐（播放开始 600ms 后才接受，防止首次激活点击即秒跳） */
  private trySkipJingle(): void {
    if (Date.now() - this.jingleStartedAt >= 600) this.engine.skipJingle();
  }

  private familyHintTimer: ReturnType<typeof setTimeout> | null = null;
  /** 自由弹奏实时识别的上一条色彩提示键，避免每次 NoteOn 重播动画 */
  private lastFamilyHintKey = '';
  private midiHintShown = false;

  // ---------- 跨环节智能引导「猜」：自由弹奏 → 单和弦 → 和弦进行 ----------
  /** 自由弹奏和弦识别引擎：onset 分组 → DP 分段 → 证据加权打分 → 型态 / 置信度 / 上下文 */
  private freeDetector = new FreeDetector({
    onLive: (a) => this.onFreeLive(a),
    onStable: (a, hist) => this.onFreeSegmentSettled(a, hist),
    onClosed: (a, hist) => this.onFreeSegmentSettled(a, hist),
    onPhraseStart: () => this.onFreePhraseStart(),
  });
  /** 自由弹奏「猜」的节奏窗口跟随训练难度档：新手档前后两音间隔放宽到 900ms */
  private syncFreeDetectWindow(): void {
    this.freeDetector.setWindow(this.state.difficultyTier === 'beginner' ? 'beginner' : 'standard');
  }
  /** 引擎的定时驱动（分段结算 / 稳定判定 / 静音收尾）：只在有待处理任务时挂着 */
  private freeTickTimer: ReturnType<typeof setTimeout> | null = null;
  /** 当前自由弹奏「猜」提示绑定的和声段：同一段只提示一次，被关掉后该段不再打扰 */
  private freeGuessSegmentId = 0;
  private freeGuessDismissed = new Set<number>();
  /** 「猜」提示当前绑定的动作：巩固这个和弦 / 去看它组成的进行 / 把刚才的和弦存成进行 */
  private guessAction: 'consolidate' | 'progression' | 'save' = 'consolidate';
  private guessConsolidateTarget: Detection | null = null;
  private guessProgressionTarget: { progression: Progression; startIndex: number } | null = null;
  private guessSaveTarget: ChordSpec[] | null = null;
  /** 单和弦·本题是否已弹过「猜你喜欢」提示，避免一题内重复 */
  private isoGuessShown = false;
  private arpeggioGuessTimer: ReturnType<typeof setTimeout> | null = null;
  private arpeggioGuessOutTimer: ReturnType<typeof setTimeout> | null = null;
  /** 「猜」提示的收起倒计时：悬停要能暂停并续走，所以自己记时长、起点与剩余 */
  private guessHideAction: 'idle' | 'hold' = 'idle';
  private guessHideDur = 0;
  private guessHideStart = 0;
  private guessHideRemain = 0;
  private guessHover = false;

  // ---------- 弹错惩罚：分解和弦练习（双模式通用） ----------

  /** 惩罚态视觉：整张主卡片泛黄并显示常驻警示标题；解除 / 换题立即复原 */
  private syncPenaltyVisual(): void {
    $('chord-island').classList.toggle('penalty-mode', this.penaltyActive);
    document.body.classList.toggle('state-penalty', this.penaltyActive);
    if (this.penaltyActive) document.body.classList.remove('aura-pulse');
    this.syncSuccessVisual(); // 惩罚优先，与弹对绿光互斥
  }

  /** 弹对态视觉：整张主卡片被翠绿光晕包裹；反馈行自身不再画胶囊外框。
   *  单和弦看连对进度，进行模式看命中空档期（命中 → 下一和弦生效）。 */
  private syncSuccessVisual(): void {
    const on =
      !this.penaltyActive &&
      ((this.mode === 'isolated' && this.isoStreak > 0) ||
        (this.mode === 'progression' && this.progAchieved));
    const island = $('chord-island');
    island.classList.toggle('success-mode', on);
    document.body.classList.toggle('state-success', on);
    // 连对越多，青色晕染越亮；进行模式命中后保持满值
    const strength =
      this.mode === 'isolated'
        ? Math.min(1, this.isoStreak / Math.max(1, this.isoStreakTarget))
        : 1;
    document.body.style.setProperty('--aura-strength', on ? strength.toFixed(2) : '0');
    if (!on) {
      island.classList.remove('success-pulse');
      document.body.classList.remove('aura-pulse');
    }
  }

  /** 惩罚期音名行：全部转警示色，弹对的音恢复原色，下一个要弹的音加倍呼吸 */
  private syncPenaltyNoteRow(): void {
    const played = new Set(this.arpPlayed);
    const notes = [...document.querySelectorAll<HTMLElement>('#chord-island .nf-note[data-midi]')];
    const nextMidi = this.penaltyActive ? this.penaltyNotes[this.arpSeq] : null;
    const nextPc = nextMidi === null ? null : mod12(nextMidi);
    // 优先精确命中音号；异八度时退而取同音级的第一个音符
    let nextEl = notes.find((el) => Number(el.dataset.midi) === nextMidi);
    if (!nextEl && nextPc !== null) {
      nextEl = notes.find((el) => mod12(Number(el.dataset.midi)) === nextPc);
    }
    for (const el of notes) {
      const midi = Number(el.dataset.midi);
      const done = this.penaltyActive && played.has(midi);
      el.classList.toggle('done', done);
      el.classList.toggle('next', this.penaltyActive && !done && el === nextEl);
    }
  }

  /**
   * 下一和弦虚线预告的统一出口：只在「弹对后的切换空档」或「节拍器最后一拍」铺虚线，
   * 惩罚期 / 非进行模式 / 常态一律清除，避免预告键被误当成当前要弹的键。
   */
  private syncProgNextPreview(forceLastBeat = false): void {
    const show =
      this.mode === 'progression' &&
      !this.penaltyActive &&
      !this.previewing &&
      this.chords.length > 0 &&
      (this.progAchieved || (forceLastBeat && this.state.metronomeEnabled));
    if (!show) {
      this.keyboard.setNext(null, null);
      return;
    }
    const next = this.chords[(this.chordIdx + 1) % this.chords.length];
    const nt = this.makeTarget(
      next.lh, next.rh, next.spec.symbol, next.spec.roman,
      nameToPc(next.spec.root), next.spec.bass ? nameToPc(next.spec.bass) : null
    );
    this.keyboard.setNext(nt.lh, nt.rh);
  }

  /** 连续弹错 3 次触发：暂停和弦达成判定，改为按序弹奏分解和弦 */
  private activatePenalty(rounds = 3): void {
    this.penaltyRounds = Math.max(1, rounds);
    this.disarmReactionClock(); // 进惩罚就停表：解题动作换成了分解，秒表没有意义
    this.penaltyActive = true;
    if (this.mode === 'progression') this.cancelProgFinishing();
    this.syncProgNextPreview(); // 惩罚期清掉下一和弦虚线，只留分解练习的单音引导
    this.syncPenaltyVisual();
    this.wrongRun = 0;
    this.wrongNotesCounted.clear();
    this.arpSeq = 0;
    this.arpOkStreak = 0;
    this.arpPlayed = [];
    const target = this.currentTarget();
    const sorted = target ? [...target.all].sort((a, b) => a - b) : [];
    // 升序 + 相邻同音级去重：得到从低到高的分解序列
    this.penaltyNotes = sorted.filter((m, i) => i === 0 || mod12(m) !== mod12(sorted[i - 1]));
    this.penaltySeq = this.penaltyNotes.map(mod12);
    this.cancelTimers(); // 取消可能待发的自动推进
    this.keyboard.setSuccess(false);
    this.setChordMood(null);
    this.keyboard.setArpNext(this.penaltyNotes[0] ?? null);
    this.keyboard.setArpDone([]);
    this.syncPenaltyNoteRow();
    this.updatePenaltyHint();
  }

  /** 正确完成 3 遍分解后解除惩罚，恢复正常判定流程 */
  private deactivatePenalty(): void {
    this.penaltyActive = false;
    this.syncPenaltyVisual();
    this.syncPenaltyNoteRow();
    this.arpSeq = 0;
    this.arpOkStreak = 0;
    this.arpPlayed = [];
    this.keyboard.setArpNext(null);
    this.keyboard.setArpDone([]);
    this.syncProgNextPreview(); // 解除惩罚：恢复下一和弦预告机制（常态不铺，等末拍/命中空档）
    this.updatePenaltyHint();
    this.showToast('app.arpeggio-drill-complete-back');
    this.showFlowEasterEgg(); // 彩蛋：第一次解开惩罚模式
    // 解罚后同一个和弦还在：立刻重新起表，但给 1.5 倍宽限，避免"刚解罚又立刻超时"的死循环
    this.armReactionClock(1.5);
  }

  /** 惩罚期逐音判定：音级与升序分解序列比对（任意八度均可），遍内弹错则全部重来 */
  private checkArpNote(m: number): void {
    const pc = mod12(m);
    if (pc === this.penaltySeq[this.arpSeq]) {
      this.arpSeq++;
      this.arpPlayed.push(m);
      if (this.arpSeq >= this.penaltySeq.length) {
        this.arpSeq = 0;
        this.arpPlayed = [];
        this.arpOkStreak++;
        if (this.arpOkStreak >= this.penaltyRounds) {
          this.deactivatePenalty();
          return;
        }
        // 一遍完成但未满 3 遍：光点扫过分解音键，提示"回到起点，再来一遍"
        this.keyboard.sweepRound(this.penaltyNotes);
      }
    } else if (this.arpSeq > 0 || this.arpOkStreak > 0) {
      // 弹错：当前遍作废，"连续"计数清零；同时把错误归因到当前和弦单元
      this.arpSeq = 0;
      this.arpOkStreak = 0;
      this.arpPlayed = [];
      recordResult(this.currentUnitKey(), false);
    }
    this.keyboard.setArpNext(this.penaltyNotes[this.arpSeq] ?? null);
    this.keyboard.setArpDone(this.arpPlayed);
    this.syncPenaltyNoteRow();
    this.updatePenaltyHint();
  }

  /** 惩罚提示行：分解音名序列 + 实时进度；解除后恢复各模式常态提示 */
  private updatePenaltyHint(): void {
    const el = this.mode === 'progression' ? $('prog-hint') : $('iso-hint');
    if (!this.penaltyActive) {
      if (el.classList.contains('hint-penalty')) {
        // 退出惩罚：警示条先沿弹性曲线淡出，再恢复常态提示，与 CSS 320ms 过渡对齐
        el.classList.add('hint-out');
        window.setTimeout(() => {
          el.classList.remove('hint-penalty', 'hint-flash', 'hint-out');
          delete el.dataset.penaltyProgressSig;
          if (this.mode === 'progression') {
            this.updateProgStreakHint();
          } else {
            el.textContent = t('app.hold-the-chord-steadily', String(this.isoStreakTarget));
          }
        }, 320);
        return;
      }
      el.classList.remove('hint-penalty', 'hint-flash');
      delete el.dataset.penaltyProgressSig;
      if (this.mode === 'progression') {
        this.updateProgStreakHint();
      } else {
        el.textContent = t('app.hold-the-chord-steadily', String(this.isoStreakTarget));
      }
      return;
    }
    // 音名序列已由音名行与琴键高亮给出，提示行不再重复一遍；
    // 已弹对的音由琴键音名的主题色覆盖表达，这里只保留动作说明与遍数。
    const tail = document.createElement('span');
    tail.className = 'penalty-tail';
    const count = document.createElement('span');
    count.className = 'penalty-count';
    count.textContent = String(this.arpOkStreak);
    tail.append(
      document.createTextNode(` · ${t('app.clean-passes')} `),
      count,
      document.createTextNode(t('app.clear-penalty-2', String(this.penaltyRounds)))
    );
    el.replaceChildren(document.createTextNode(t('app.arpeggio-drill-play-low-2')), tail);
    const progressSig = `${this.arpOkStreak}|${this.state.locale}`;
    const changed = el.dataset.penaltyProgressSig !== progressSig;
    el.dataset.penaltyProgressSig = progressSig;
    if (changed) {
      // 进度推进走弹性闪烁；首次进入则走 penaltyIn 弹出动画
      if (el.classList.contains('hint-penalty')) {
        el.classList.remove('hint-flash');
        void (el as HTMLElement).offsetWidth; // 强制重排以重触发动画
        el.classList.add('hint-flash');
      } else {
        el.classList.add('hint-penalty');
      }
    } else if (!el.classList.contains('hint-penalty')) {
      el.classList.add('hint-penalty');
    }
  }

  /** 模式切换 / 换题时退出惩罚态（提示行由调用方随后刷新） */
  private resetPenalty(): void {
    this.disarmReactionClock(); // 换题即停表，避免上一题的计时器打到新题
    this.penaltyRounds = 3; // 遍数回到弹错档：只有超时才按 1 遍
    this.penaltyActive = false;
    this.syncPenaltyVisual();
    this.syncPenaltyNoteRow();
    this.wrongRun = 0;
    this.wrongNotesCounted.clear();
    this.arpSeq = 0;
    this.arpOkStreak = 0;
    this.arpPlayed = [];
    this.keyboard.setArpNext(null);
    this.keyboard.setArpDone([]);
  }

  // ---------- 快反应计时（fixedShape 专属，见 docs/快反应计时与超时惩罚.md） ----------

  /** 起表条件：快反应策略、非惩罚、非教学、非盲听、非演示、窗口在前台 */
  private reactionClockEligible(): boolean {
    return (
      this.mode === 'isolated' &&
      this.isoSubmode === 'fixedShape' &&
      !this.penaltyActive &&
      !this.state.blindEarMode &&
      this.teachIdx < 0 &&
      !this.previewing &&
      document.hasFocus()
    );
  }

  /**
   * 用户是否还挂在界面上（浮层开着，或刚点过控制区）。
   * 与 reactionClockEligible 分开：elidable 决定"该不该有表"，held 决定"现在是不是合适起表"。
   */
  private reactionClockHeld(): boolean {
    return performance.now() < this.reactHoldUntil || this.popovers.anyOpen();
  }

  /** 记一段控制区操作窗口：点控制舱、展开单和弦控制台都走这里 */
  private holdReactionClock(ms = REACT_HOLD_MS): void {
    this.reactHoldUntil = Math.max(this.reactHoldUntil, performance.now() + ms);
    if (this.reactState === 'running') {
      this.reactPaused = false; // 这不是失焦暂停，回焦逻辑不该接管
      this.disarmReactionClock();
    }
    if (this.reactionClockEligible()) this.deferReactionClock();
  }

  /** 被 hold 挡住时挂一个低频复检，条件解除就补起表，避免"点一下控制区就再也没有表" */
  private deferReactionClock(multiplier = 1): void {
    if (this.reactHoldTimer !== null) return;
    this.reactHoldTimer = window.setTimeout(() => {
      this.reactHoldTimer = null;
      if (!this.reactionClockEligible()) return;
      if (this.reactionClockHeld()) {
        this.deferReactionClock(multiplier);
        return;
      }
      this.armReactionClock(multiplier);
    }, REACT_HOLD_POLL_MS);
  }

  /**
   * 起表。multiplier 只给"解罚后宽限"用。
   * 口径是首音：首个正确音按下即停表（hitReactionClock），此后这条题不再受时限约束——
   * 这样超时只可能发生在完全没反应时，不会有"弹到一半被拉去分解和弦"。
   */
  private armReactionClock(multiplier = 1): void {
    this.disarmReactionClock();
    if (!this.reactionClockEligible()) return;
    if (this.reactionClockHeld()) {
      this.deferReactionClock(multiplier);
      return;
    }
    this.reactPaused = false;
    const windowMs = Math.round(this.reactWindowMs * multiplier);
    this.reactState = 'running';
    this.syncReactBar('run', windowMs);
    this.reactTimer = window.setTimeout(() => {
      this.reactTimer = null;
      if (this.reactState !== 'running') return;
      this.missReactionClock();
    }, windowMs);
  }

  /** 停表，不判定成败：换题、切模式、失焦、进惩罚、控制区操作都走这里 */
  private disarmReactionClock(): void {
    if (this.reactTimer !== null) window.clearTimeout(this.reactTimer);
    this.reactTimer = null;
    if (this.reactHoldTimer !== null) window.clearTimeout(this.reactHoldTimer);
    this.reactHoldTimer = null;
    this.reactState = 'idle';
    this.syncReactBar('off');
  }

  /** 首音命中：停表、计时条淡出，本条题不再受时限约束 */
  private hitReactionClock(): void {
    if (this.reactTimer !== null) window.clearTimeout(this.reactTimer);
    this.reactTimer = null;
    if (this.reactHoldTimer !== null) window.clearTimeout(this.reactHoldTimer);
    this.reactHoldTimer = null;
    if (this.reactState !== 'running') return;
    this.reactState = 'idle';
    this.reactPaused = false;
    this.syncReactBar('off');
  }

  /** 到点一个正确音都没按：记一次薄弱 → 清零连对 → 一遍分解练习（不淘汰、不锁键盘） */
  private missReactionClock(): void {
    this.reactState = 'idle';
    recordResult(this.currentUnitKey(), false); // 没反应也算薄弱项，进复习队列
    if (this.isoStreak > 0) {
      this.isoStreak = 0;
      this.updateIsoFeedback();
    }
    this.showToast('app.time-up-play');
    this.activatePenalty(1);
  }

  /** 失焦停表是"暂停"：回焦按完整时限重新起表，不允许"切回来发现自己被罚" */
  private rearmReactionClockAfterFocus(): void {
    if (!this.reactPaused) return;
    this.reactPaused = false;
    this.armReactionClock();
  }

  /** 计时条同步：只挂/摘 .react-run，基础态不声明 animation，摘类不会重播（同 §十七 的坑） */
  private syncReactBar(mode: 'off' | 'run', windowMs = this.reactWindowMs): void {
    const bar = document.getElementById('react-bar');
    if (!bar) return;
    if (mode === 'off') {
      if (!bar.classList.contains('react-run')) {
        bar.style.removeProperty('transition');
        bar.style.removeProperty('transform');
        bar.style.removeProperty('opacity');
        return;
      }
      // 先冻结当前进度再摘动画：直接摘会让 transform 立刻回到 scaleX(0)，等于硬切
      const frozen = window.getComputedStyle(bar).transform;
      bar.classList.remove('react-run');
      bar.style.removeProperty('--react-dur');
      if (frozen && frozen !== 'none') bar.style.transform = frozen;
      bar.style.opacity = '0.9';
      window.requestAnimationFrame(() => {
        if (bar.classList.contains('react-run')) return; // 这一帧之内又被重新起表，别覆盖
        bar.style.transition = 'opacity 180ms ease';
        bar.style.opacity = '0';
      });
      return;
    }
    bar.style.removeProperty('transition');
    bar.style.removeProperty('transform');
    bar.style.removeProperty('opacity');
    bar.style.setProperty('--react-dur', `${windowMs}ms`);
    void bar.offsetWidth; // 连续两题都要从满格起跑
    bar.classList.add('react-run');
  }

  /** MIDI 按键遇音频未激活时的一次性引导（QWERTY 按键本身即激活手势，无需提示） */
  private showActivationHint(source: 'midi' | 'qwerty'): void {
    if (source === 'qwerty' || this.midiHintShown) return;
    this.midiHintShown = true;
    this.showToast(
      'app.audio-needs-a-user'
    );
  }

  /**
   * 顶部轻提示：语义等级按文案自动判定（信息 / 需操作 / 错误），
   * 停留时长随文案长度自适应；× 按钮、点击胶囊外、Esc 三条关闭途径，
   * 悬停暂停倒计时。源文案记录供语言切换重绘。
   */
  private showToast(key: I18nKey, ...args: Array<string | number>): void {
    this.lastToast = { key, args };
    this.toast.show(t(key, ...args));
  }

  /**
   * 彩蛋：整轮完成 / 首次解开惩罚时弹一次「You got the flow」。
   * 一次性由 state.flowEasterEggSeen 持久化；中文界面给对应译文，英文界面保留原句。
   */
  private showFlowEasterEgg(): void {
    if (this.state.flowEasterEggSeen) return;
    this.state.flowEasterEggSeen = true;
    this.persist();
    const el = $('flow-easter-egg');
    $('flow-egg-msg').textContent = t('app.nice-you-got');
    $('flow-egg-tip').textContent = t('app.tap-anywhere-to-carry');
    el.classList.remove('hidden', 'leaving');
    void el.offsetWidth;
  }

  private hideFlowEasterEgg(): void {
    const el = $('flow-easter-egg');
    if (el.classList.contains('hidden') || el.classList.contains('leaving')) return;
    el.classList.add('leaving');
    window.setTimeout(() => {
      el.classList.add('hidden');
      el.classList.remove('leaving');
    }, 340);
  }

  // ---------- 持久化 ----------

  persist(): void {
    saveState(this.state);
  }

  // ---------- 配置面板宿主（SettingsHost） ----------
  // 配置面板只负责「控件 → state」与「state → 控件」；
  // 所有运行时副作用集中在这里，避免散落在事件回调里。

  /** 键盘键数：重绘键盘并按新可弹范围重解析当前目标 */
  applyKeyboardSize(size: number): void {
    this.keyboard.render(size as KeyboardSize);
    this.reapplyTarget();
  }

  /** 力度曲线：演奏时实时读取 state，无需下发 */
  applyVelocityCurve(curve: AppState['velocityCurve']): void {
    this.state.velocityCurve = curve;
  }

  /** 乐器电平：实时下发引擎（未解锁时引擎内部只记值，解锁后补设） */
  applyInstrumentLevelDb(db: number): void {
    this.engine.setInstrumentLevelDb(db);
  }

  /** 鼓组电平：实时下发引擎（未解锁时引擎内部只记值，解锁后补设） */
  applyDrumLevelDb(db: number): void {
    this.engine.setDrumLevelDb(db);
  }

  /** 音频缓冲：AudioContext 的 latencyHint 只能在创建时设定，切换后提示刷新页面生效 */
  applyAudioBufferMode(mode: AudioBufferMode): void {
    this.state.audioBufferMode = mode;
    this.showToast(
      'app.audio-buffer-switched-reload',
      t(mode === 'stable' ? 'app.audio-buffer-stable' : 'app.audio-buffer-low')
    );
  }

  /** 界面缩放：切换档位后同步外壳高度与窗口提醒 */
  applyUiScale(scale: UiScale): void {
    this.state.uiScale = scale;
    this.renderUiScale();
  }

  /** 控制舱固定 / 悬停：同步外壳类名与高度 */
  applyPodPin(pinned: boolean): void {
    this.state.podPinned = pinned;
    this.renderPodPin();
  }

  /** 判定模式三档：宽松 / 严格 / 变态 */
  applyJudgeMode(mode: JudgeMode): void {
    // 变态判定与经过音宽容互斥（面板已在经过音开启时禁用变态选项，这里做兜底）
    if (mode === 'brutal' && this.state.ornamentTolerance === 'passing') {
      this.state.ornamentTolerance = 'off';
      this.clearPassingCandidates();
    }
    this.state.judgeMode = mode;
    this.syncStrictForced();
  }

  /** 加花宽容度两档：关闭 / 经过音；打开经过音时若处于变态判定，回退到宽松 */
  applyOrnamentTolerance(v: OrnamentTolerance): void {
    this.state.ornamentTolerance = v;
    if (v === 'passing' && this.state.judgeMode === 'brutal') {
      this.state.judgeMode = 'lenient';
      this.clearPassingCandidates();
      this.showToast('app.ornament-brutal-fallback');
    }
    this.syncStrictForced();
  }

  /** 音域兜底：重算目标声部与判定 */
  applyRootFallback(enabled: boolean): void {
    this.state.rootFallback = enabled;
    this.reapplyTarget();
    this.syncStrictForced();
  }

  /** 指法参考：立即重绘当前目标（琴键徽章 + 浮岛指法行） */
  applyShowFingering(enabled: boolean): void {
    this.state.showFingering = enabled;
    this.reapplyTarget();
    // 跟弹的左右手与指号来自 MIDI 播放流，不走 reapplyTarget，单独刷新一次
    if (this.mode === 'follow') this.followView?.refreshFingering();
  }

  /** 色彩族提示：关闭时立即隐藏，自由弹奏下开启则立刻刷新识别结果 */
  applyShowFamilyTag(enabled: boolean): void {
    this.state.showFamilyTag = enabled;
    if (!enabled) {
      this.lastFamilyHintKey = '';
      this.hideFamilyHint();
    } else if (this.mode === 'free') {
      this.updateFreeDetection();
    }
  }

  /** 「猜」总开关：关闭时收起提示并清空两处触发缓冲；开启后下一次行为即生效 */
  applyGuessEnabled(enabled: boolean): void {
    this.state.guessEnabled = enabled;
    if (!enabled) {
      this.resetArpeggioGuess();
      this.isoGuessShown = false;
    }
  }

  /** 启动音乐：关闭时立即撤销正在播放的引导音 */
  applyStartupJingle(enabled: boolean): void {
    this.state.startupJingleEnabled = enabled;
    this.engine.setStartupJingleEnabled(enabled);
  }

  /** 节奏读谱：同时切换运行时模式与提示文案 */
  applyScoreTiming(enabled: boolean): void {
    this.state.scoreTimingEnabled = enabled;
    this.scoreTimingMode = enabled;
    this.syncScoreTimingToggle();
  }

  /** 识谱训练模式小节重复：设置变更后重置本遍错误标记与已完成遍数，避免沿用旧目标的计数 */
  applyScoreMeasureRepeat(count: number): void {
    this.state.scoreMeasureRepeatTarget = count;
    this.scoreRepeatCount = 0;
    this.scoreMeasureDirty = false;
    this.syncSettingItem('score-repeat-lenient');
    if (this.mode === 'score') this.syncScoreTimingToggle();
  }

  /** 识谱小节重复容错模式：切换后重置本遍错误标记并刷新提示 */
  applyScoreMeasureLenient(enabled: boolean): void {
    this.state.scoreMeasureLenient = enabled;
    this.scoreRepeatCount = 0;
    this.scoreMeasureDirty = false;
    if (this.mode === 'score') this.syncScoreTimingToggle();
  }

  /** 界面语言：切换后由 onLocaleChange 回调统一重绘全部动态文案 */
  applyLocale(code: Locale): void {
    this.state.locale = code;
    setLocale(code);
  }

  /** 已注册语言包（显示名取自语言包自身 meta） */
  listLocales(): LocaleMeta[] {
    return listRegisteredLocales();
  }

  /** 判定被强制宽松时，严格开关需禁用 */
  isStrictForcedLoose(): boolean {
    return this.strictForcedLoose;
  }

  // ---------- 输入处理 ----------

  private shifted(midi: number): number {
    return midi + this.state.octaveShift * 12;
  }

  /**
   * 鼠标 / 触摸弹奏的力度：按落点在琴键上的纵向位置线性映射 0.62~1.0，
   * 键顶最轻、键底最强（与硬件力度条的直觉一致）；无事件时退回中等力度。
   */
  private pointerVelocity(ev?: PointerEvent): number {
    const el = ev?.currentTarget as HTMLElement | null;
    if (!ev || !el) return 100;
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0) return 100;
    const t = Math.min(1, Math.max(0, (ev.clientY - rect.top) / rect.height));
    return Math.round(127 * (0.62 + 0.38 * t));
  }

  private handleNoteOn(rawMidi: number, velocity: number, source: 'midi' | 'qwerty' = 'midi'): void {
    diag(`noteOn ${rawMidi} v=${velocity} src=${source} audio=${this.engine.isAudioActive()} mode=${this.mode}`);
    // 首次交互可能是直接弹奏 MIDI / QWERTY：顺带尝试解锁并播放启动琶音；演示与识谱只解锁不放引导音
    void this.engine.unlock(this.mode !== 'score' && !this.previewing);
    // 音频上下文仍挂起（未发生过用户手势）：按键无法发声，给出一次性引导。
    // 浏览器硬性限制：MIDI 消息不属于激活手势，QWERTY 按键属于（其解锁异步完成，无需提示）。
    if (!this.engine.isAudioActive()) {
      this.showActivationHint(source);
      return;
    }
    // 启动音乐播放期间键盘处于禁用状态：过冷却期则跳过音乐，冷却内忽略输入
    if (this.engine.isJinglePlaying()) {
      this.trySkipJingle();
      return;
    }
    // 刚跳过完启动音乐的按键只消费、不发声不判定
    if (this.engine.isSkipGrace()) return;
    this.notePracticeActivity();
    if (
      this.timerRunning &&
      (this.mode === 'isolated' || this.mode === 'progression' || this.mode === 'score')
    ) {
      this.sessionNotes++;
    }
    const m = this.shifted(rawMidi);
    if (m < 0 || m > 127) return;
    this.noteOnShifts.set(rawMidi, m);
    this.physDown.add(m);
    this.held.add(m);
    this.logMidiInput(m, source);
    this.updateFreeDetection(true);
    if (this.mode === 'free') {
      this.roll.push(m, true); // 钢琴卷帘：按下的音入场
      this.freeDetector.noteOn(m, velocity, performance.now()); // 识别引擎：落键进 onset 组
      this.scheduleFreeTick();
    }
    // 连对达标后的收尾阶段：按键还按在手上时先暂停空闲计时，真正松手后再由 handleNoteOff 重新起表
    if (this.mode === 'isolated' && this.isoAutoAdvanceTimer) {
      clearTimeout(this.isoAutoAdvanceTimer);
      this.isoAutoAdvanceTimer = null;
    }
    // 进行模式同理：弹错重练的「意犹未尽」多弹期间不能被计时器提前切走
    if (this.mode === 'progression' && this.progAutoAdvanceTimer) {
      clearTimeout(this.progAutoAdvanceTimer);
      this.progAutoAdvanceTimer = null;
    }
    // 力度感应灵敏度重映射（soft/linear/hard），再交给发声引擎与琴键发光亮度
    const curved = applyVelocityCurve(velocity, this.state.velocityCurve);
    const { low, high } = KEYBOARD_RANGES[this.state.keyboardSize];
    // 判错提前到发声前：变态判定要把这个错键刚触发的音整体做向下滑音（只影响这一个音）。
    // 惩罚期改为按序分解练习：与当前该弹的分解音音级不符的键同样算错音，照样给滑音。
    const chordMode = this.mode === 'isolated' || this.mode === 'progression';
    const wrongArpKey = this.penaltyActive && mod12(m) !== this.penaltySeq[this.arpSeq];
    // P0 达标后收尾窗口：外音一律不算错（也不触发变态滑音）；P1 经过音：先观察 120ms 再定性
    const postSuccessWindow = !this.penaltyActive && this.inPostSuccessWindow();
    const rawWrong = this.isWrongNote(m);
    const asPassingCandidate =
      !this.previewing &&
      chordMode &&
      rawWrong &&
      !postSuccessWindow &&
      // 只有目标和弦音级之外的音才算经过音；目标和弦音的八度重复不享受经过音宽恕
      this.isPassingToneEligible(m) &&
      this.isOrnamentPassingEnabled() &&
      this.passingBudget > 0 &&
      !this.wrongNotesCounted.has(m);
    const wrongForKey =
      !this.previewing &&
      chordMode &&
      !postSuccessWindow &&
      !asPassingCandidate &&
      (this.penaltyActive ? wrongArpKey : rawWrong);
    const wrongNote = wrongForKey && !this.penaltyActive;
    this.engine.noteOn(m, curved, panBandForMidi(m, low, high), {
      slideDown: wrongForKey && this.isBrutalJudge(),
    });
    this.keyboard.pressed(m, true, curved / 127);
    if (chordMode && !this.penaltyActive && !rawWrong) {
      this.recentTargetVelocity = Math.round(this.recentTargetVelocity * 0.7 + curved * 0.3);
    }
    if (asPassingCandidate) {
      this.startPassingCandidate(m, curved);
    } else if (postSuccessWindow && rawWrong) {
      if (this.errored.delete(m)) this.keyboard.error(m, false);
      this.keyboard.passing(m, true);
    }
    // 琴键刚进入按下态才参与着色：tintFreeKeys 只处理 .pressed 的键，上面那轮检测比按下早一步
    if (this.mode === 'free') this.tintFreeKeys();
    // 惩罚期：逐音判定分解序列（不影响正常发声与琴键亮灯）
    if (this.penaltyActive) this.checkArpNote(m);
    // 视觉力度反馈：右侧力度条弹出 + 和弦文字差异化压感（随力度压得更扁、辉光更亮）
    this.showVelocity(curved);
    this.setChordPressing(true, curved / 127);
    if (this.previewing) return; // 演示中：自由发声，不干扰判定与练习状态
    // 学谱模式：走独立的逐音判定闭环，不进入和弦聚合判定
    if (this.mode === 'score') {
      this.checkScoreNote(m);
      return;
    }
    // MIDI 跟弹：由 FollowView 按播放窗口做逐音状态反馈，不进入和弦训练的记错/惩罚流程。
    if (this.mode === 'follow') {
      this.followView?.handleUserNoteOn(m);
      return;
    }
    // 即时判错：目标外音在按下瞬间就计入错误，不等 50ms 聚合。
    // 聚合窗口只能看到「当前仍按住」的音，若先按错再松开、随后补对，错误将被淹没。
    if (wrongNote) {
      this.keyboard.error(m, true);
      this.registerWrong(m);
    } else if (!this.penaltyActive && this.mode === 'isolated' && !this.isWrongNote(m)) {
      // 快反应计时：任意一个正确音按下即算"起了手"，停表；错音不停表，交给上面的连续弹错
      this.hitReactionClock();
    }
    this.scheduleEvaluate();
  }

  /** 当前音是否不属于目标和弦（严格 / 变态按绝对音高，宽松按音级） */
  private isWrongNote(m: number): boolean {
    const target = this.currentTarget();
    if (!target) return false;
    if (this.state.judgeMode !== 'lenient' && !this.strictForcedLoose) return !target.all.includes(m);
    return !target.pcs.has(mod12(m));
  }

  /** 变态判定是否生效：继承严格判定的绝对音高口径，音域被迫宽松时同步退回宽松 */
  private isBrutalJudge(): boolean {
    return this.state.judgeMode === 'brutal' && !this.strictForcedLoose;
  }

  /** 经过音资格：必须是目标和弦音级之外的音（和弦音的八度重复不算经过音） */
  private isPassingToneEligible(m: number): boolean {
    const target = this.currentTarget();
    return !!target && !target.pcs.has(mod12(m));
  }

  /** P1 经过音宽容开关：仅中等/专家档的 isolated / progression 生效；变态判定不开放（错音要保留即时滑音） */
  private isOrnamentPassingEnabled(): boolean {
    if (this.state.ornamentTolerance !== 'passing') return false;
    if (this.state.difficultyTier === 'beginner') return false;
    if (this.isBrutalJudge()) return false;
    if (this.mode !== 'isolated' && this.mode !== 'progression') return false;
    if (this.penaltyActive || this.previewing) return false;
    return true;
  }

  /** P0 达标后收尾窗口：和弦已弹对、正等松键或意犹未尽空闲计时时，非目标外音视作加花。
   * 节拍器推进会在切和弦（applyProgTarget）时 cancelProgFinishing()，窗口自动结束，不会越过下一和弦拍点。 */
  private inPostSuccessWindow(): boolean {
    if (this.state.difficultyTier === 'beginner') return false;
    if (this.penaltyActive || this.previewing) return false;
    if (this.mode === 'isolated') {
      return this.pendingReleaseAdvance || this.isoAutoAdvanceTimer !== null;
    }
    if (this.mode === 'progression') {
      // 含节拍器开启后等下一拍推进的空档（progAchieved）：切和弦 applyProgTarget 会统一清零
      return this.progPendingReleaseAdvance || this.progFinishing || this.progAchieved;
    }
    return false;
  }

  private startPassingCandidate(midi: number, velocity: number): void {
    const prev = this.passingCandidates.get(midi);
    if (prev) window.clearTimeout(prev.timer);
    const timer = window.setTimeout(() => {
      this.settlePassingCandidate(midi, false);
    }, PASSING_TONE_MAX_HOLD_MS);
    this.passingCandidates.set(midi, { at: performance.now(), velocity, timer });
    this.keyboard.passing(midi, true);
    if (this.errored.delete(midi)) this.keyboard.error(midi, false);
  }

  private settlePassingCandidate(midi: number, released: boolean): void {
    const entry = this.passingCandidates.get(midi);
    if (!entry) return;
    this.passingCandidates.delete(midi);
    window.clearTimeout(entry.timer);
    const heldMs = performance.now() - entry.at;
    const velCeiling = Math.min(110, Math.max(42, this.recentTargetVelocity * 0.85));
    const lightEnough = entry.velocity < velCeiling;
    const canForgive =
      released &&
      heldMs <= PASSING_TONE_MAX_HOLD_MS + 12 &&
      lightEnough &&
      this.passingBudget > 0 &&
      !this.penaltyActive &&
      (this.mode === 'isolated' || this.mode === 'progression') &&
      this.state.difficultyTier !== 'beginner';

    this.keyboard.passing(midi, false);
    if (canForgive) {
      this.passingBudget--;
      return;
    }
    if (this.held.has(midi)) {
      this.errored.add(midi);
      this.keyboard.error(midi, true);
    }
    this.registerWrong(midi);
  }


  private clearPassingCandidates(): void {
    for (const entry of this.passingCandidates.values()) window.clearTimeout(entry.timer);
    this.passingCandidates.clear();
    this.keyboard.clearPassing();
  }

  /** 统一记错：连续错误计数、统计、惩罚触发、连对清零（同一物理键按住只计一次） */
  private registerWrong(midi: number | null = null): void {
    // 达标后收尾窗口内不判错；经过音候选在 120ms 观察期内也不提前判错
    if (this.inPostSuccessWindow() || (midi !== null && this.passingCandidates.has(midi))) return;
    // 过渡期不判错：
    // ① 刚进入下一和弦的宽限期——旧和弦残音只标红，不累计连续弹错；
    // ② 无节拍器已达标、正等松键切换——用户可能提前按到下一个和弦，别把过渡手型算错。
    if (
      this.mode === 'progression' &&
      (performance.now() < this.progSwitchGraceUntil ||
        (!this.state.metronomeEnabled && this.progPendingReleaseAdvance && !this.progFinishing))
    ) {
      return;
    }
    if (midi !== null) {
      if (this.wrongNotesCounted.has(midi)) return;
      this.wrongNotesCounted.add(midi);
    }
    this.cycleDirty = true;
    if (this.timerRunning) this.sessionWrong++;
    this.wrongRun++;
    recordResult(this.currentUnitKey(), false);
    this.setChordMood('wrong');
    if (this.wrongRun >= 3) {
      this.activatePenalty();
      this.pulseAura();
      return;
    }
    this.flashWrongAura();
    if (this.mode === 'isolated' && this.isoStreak > 0) {
      this.isoStreak = 0;
      this.updateIsoFeedback();
    }
    if (this.mode === 'progression') {
      this.cancelProgFinishing(); // 又弹错：撤销上一轮的意犹未尽收尾，重新累计 3 连对
      this.progStreak = 0;
      this.progStreakRequired = 3;
      this.updateProgStreakHint();
    }
  }

  private handleNoteOff(rawMidi: number): void {
    this.lastPracticeActivityAt = performance.now(); // 松键也算活动，但不负责唤醒计时
    // 松键必须对准 NoteOn 时实际发声的音高：期间八度被调整也不会错放其它键
    const m = this.noteOnShifts.get(rawMidi) ?? this.shifted(rawMidi);
    this.noteOnShifts.delete(rawMidi);
    this.physDown.delete(m);
    // 经过音候选在物理松键瞬间定性（即使踩着延音踏板也要按时值判断）
    this.settlePassingCandidate(m, true);
    // 跟弹模式：松键立即撤掉错音红罩（不影响发声释放逻辑）
    if (this.mode === 'follow') this.followView?.handleUserNoteOff(m);
    // 学谱 L2：松键时判定时值（在 releaseNote 前，确保音高未被移调影响）
    if (this.mode === 'score') this.checkScoreDuration(m);
    if (this.mode === 'free') {
      this.roll.push(m, false); // 钢琴卷帘：松开冻结时值
      this.freeDetector.noteOff(m, performance.now());
      this.scheduleFreeTick();
    }
    if (this.pedalDown) {
      this.sustained.add(m); // 延音踏板踩下：松键但声音延续
    } else {
      this.releaseNote(m);
    }
    if (this.held.size === 0) {
      this.setChordPressing(false);
      this.scheduleVelocityHide();
      // 连对达标后等待演奏收尾：松开全部琴键即启动空闲计时（期间按键会推迟）
      if (this.mode === 'isolated' && this.pendingReleaseAdvance && !this.penaltyActive) {
        this.startReleaseAdvanceTimer();
      }
      if (this.mode === 'progression' && this.progPendingReleaseAdvance && !this.penaltyActive) {
        this.startProgReleaseAdvanceTimer();
      }
    }
    this.scheduleEvaluate();
  }

  /**
   * 达标后的收尾切换计时：空闲 1.2s（无任何按键）才真正切换下一题；仅单和弦模式允许。
   * 比原先的 800ms 略放宽，给「意犹未尽」留一点余量，也让「猜你喜欢」有机会被触发。
   */
  private startReleaseAdvanceTimer(): void {
    if (this.mode !== 'isolated') return;
    if (this.held.size > 0) return; // 手还按着键：等松手后再起表，避免按住时被切走
    if (this.isoAutoAdvanceTimer) clearTimeout(this.isoAutoAdvanceTimer);
    // 「猜你喜欢」提示正在显示时，把切题延到与提示同寿：用户双手刚离开琴键，
    // 不能 1.2 秒就把题和提示一起收走，得留出挪鼠标点「点击这里」的时间。
    const delay = this.isoGuessShown ? Trainer.PROGRESSION_GUESS_HOLD_MS : 1200;
    this.isoAutoAdvanceTimer = setTimeout(() => {
      if (this.mode !== 'isolated') return; // 计时回调触发前若已切模式，直接放弃
      this.nextIsoQuestion();
    }, delay);
  }

  /**
   * 进行模式达标后的收尾切换计时：任意按键都会重新计时，真正空闲才切。
   * 无节拍器时即「松键即切」：手没抬就一直等，松开后空闲 600ms 再进下一和弦；
   * 弹错重练的「意犹未尽」也复用同一计时器。
   */
  private startProgReleaseAdvanceTimer(): void {
    if (this.mode !== 'progression') return;
    if (!this.progFinishing && !this.progPendingReleaseAdvance) return;
    if (this.held.size > 0) return; // 手还按着键：等松手后再起表，避免按住时被切走
    if (this.progAutoAdvanceTimer) clearTimeout(this.progAutoAdvanceTimer);
    this.progAutoAdvanceTimer = setTimeout(() => {
      if (this.mode !== 'progression') return;
      if (!this.progFinishing && !this.progPendingReleaseAdvance) return;
      this.nextChord();
    }, 600);
  }

  /** 取消进行模式的意犹未尽收尾态（弹错、换题、切模式时调用） */
  private cancelProgFinishing(): void {
    if (this.progAutoAdvanceTimer) clearTimeout(this.progAutoAdvanceTimer);
    this.progAutoAdvanceTimer = null;
    this.progPendingReleaseAdvance = false;
    this.progFinishing = false;
    this.clearProgAdvanceReady();
  }

  private releaseNote(m: number): void {
    this.held.delete(m);
    this.engine.noteOff(m);
    this.keyboard.pressed(m, false);
    if (this.errored.delete(m)) this.keyboard.error(m, false);
    const cand = this.passingCandidates.get(m);
    if (cand) {
      window.clearTimeout(cand.timer);
      this.passingCandidates.delete(m);
    }
    this.keyboard.passing(m, false);
    this.wrongNotesCounted.delete(m); // 松开后可再次按错并计入，保证「连续弹错 3 次」可达成
    this.updateFreeDetection();
  }

  /** 实时识别：跟随实际发声集合（含踏板延续），松手后保留最近一次结果供查看。自由弹奏与 MIDI 跟弹共用。 */
  private lastDetection: Detection | null = null;

  private updateFreeDetection(_fromNoteOn = false): void {
    if (this.mode !== 'free') return; // 跟弹的实时检测由 FollowView 依播放流独立驱动
    // 识别结果由 freeDetector 的 onLive 回调写入 lastDetection；这里只负责把结果画到界面上
    const detection = this.lastDetection;
    const nextTitle = detection?.title ?? '—';

    if (this.mode === 'free') {
      // 自由弹奏实时刷新保持静止，避免幻灯片切换造成视觉疲劳
      // 标记结果类型：和弦保留大字强调，音名 / 音程走中性弱读样式
      const freeSymbol = $('free-symbol');
      freeSymbol.textContent = nextTitle;
      freeSymbol.dataset.kind = detection?.kind ?? 'empty';
      $('free-notes').textContent = detection?.subtitle ?? '';
      // 钢琴卷帘：先更新识别结果（给仍在按住的音换标签），随后 handleNoteOn 再让新音入场
      this.roll.setDetection(detection);
      this.tintFreeKeys();
    }
    // 跟弹视图的检测行由 FollowView 依播放流驱动（见 syncDetectedChord），
    // 这里不再用用户弹奏的 held 写它，避免两套数据源互相覆盖。

    // 色彩族浮字挂在 chord-island（跟弹模式下隐藏），故只有自由弹奏复用它；
    // 跟弹的族色已经体现在 #follow-detected 小字上，无需再弹浮字。
    if (this.mode === 'free' && detection?.kind === 'chord' && detection.quality && this.state.showFamilyTag) {
      const key = `${detection.title}|${detection.quality}`;
      if (key !== this.lastFamilyHintKey) {
        this.lastFamilyHintKey = key;
        this.showFamilyHint(detection.quality, false);
      }
    } else if (this.lastFamilyHintKey) {
      this.lastFamilyHintKey = '';
      this.hideFamilyHint();
    }
  }

  /**
   * 自由弹奏琴键着色：根音最浓、同和弦其余音淡一档、越往高音越淡。
   * 根音取识别音级在按住音里最低的那个实例，与卷帘右侧「根音」标记同源。
   */
  private tintFreeKeys(): void {
    const detection = this.lastDetection;
    const rootPc = detection?.kind === 'chord' ? detection.rootPc : undefined;
    const rootMidi =
      rootPc === undefined
        ? null
        : ([...this.held].filter((m) => mod12(m - rootPc) === 0).sort((a, b) => a - b)[0] ?? null);
    this.keyboard.tintHeld(this.held, rootMidi);
  }

  // ---------- 自由弹奏·智能猜和弦 ----------
  /**
   * 单和弦·去进行的提示停留更久：弹完一个和弦要双手离开琴键、再挪到鼠标，
   * 留给「点这里」的时间必须够。同时这类提示不接「停顿就淡出」，避免刚松手就消失。
   */
  private static readonly PROGRESSION_GUESS_HOLD_MS = 20000;
  /** 提示出现后，若停顿超过该时长则提前淡出 */
  private static readonly ARPEGGIO_IDLE_MS = 8000;

  /**
   * 进行模式切和弦宽容期：刚切到下一和弦的瞬间，用户手上往往还按着上一个和弦，
   * 这段时间内按下的「错音」只标红，不计入连续弹错、也不触发惩罚。
   */
  private static readonly PROG_SWITCH_GRACE_MS = 200;

  /** 按引擎给出的下一次截止时刻挂一个定时器；每次操作后重挂，没有待处理任务就不挂 */
  private scheduleFreeTick(): void {
    if (this.freeTickTimer) {
      clearTimeout(this.freeTickTimer);
      this.freeTickTimer = null;
    }
    if (this.mode !== 'free') return;
    const dl = this.freeDetector.nextDeadline();
    if (dl === null) return;
    const wait = Math.max(12, Math.min(1500, dl - performance.now()));
    this.freeTickTimer = setTimeout(() => {
      this.freeTickTimer = null;
      if (this.mode !== 'free') return;
      this.freeDetector.tick(performance.now());
      this.scheduleFreeTick();
    }, wait);
  }

  private cancelFreeTick(): void {
    if (this.freeTickTimer) {
      clearTimeout(this.freeTickTimer);
      this.freeTickTimer = null;
    }
  }

  /** 引擎当前段（实时识别 / 已定稿保持显示）→ 浮岛、钢琴卷帘、琴键着色 */
  private onFreeLive(a: FreeAnalysis | null): void {
    if (this.mode !== 'free') return;
    this.lastDetection = a;
    this.updateFreeDetection();
  }

  /** 静音之后重新开口：上一条自由弹奏提示若还挂在前一段上，先收起来 */
  private onFreePhraseStart(): void {
    if (this.mode !== 'free') return;
    if (this.guessAction === 'progression') return;
    if ($('arpeggio-guess').classList.contains('hidden')) return;
    this.hideArpeggioGuess();
  }

  /**
   * 一段和声「稳定」或「定稿」：够确定才猜，并按弹奏型态（柱式 / 扫弦 / 分解 / riff / 混合）
   * 给出对应文案。提示绑定 segmentId：同段更新只改文字不重播入场；被关掉的段不再提示，
   * 后续新段照常猜，不会因为旧提示还在就把新弹的内容猜错或压掉。
   */
  private onFreeSegmentSettled(a: FreeAnalysis, history: FreeAnalysis[]): void {
    if (this.mode !== 'free' || !this.state.guessEnabled) return;
    if (a.kind !== 'chord' || a.unclear || !a.quality || !a.root) return;
    if ((a.confidence ?? 0) < CHORD_HINT_CONFIDENCE) return;
    if (a.articulation === 'melody' || a.articulation === 'single') return;
    if (this.freeGuessDismissed.has(a.segmentId)) return;
    const riffChords = a.articulation === 'riff' ? this.collectRiffChords(a, history) : [];
    const saveAction = riffChords.length >= 2;
    const text = saveAction ? t('app.guess-riff', a.title) : this.freeGuessText(a);
    const actionLabel = saveAction ? t('app.save-this-as-progression') : t('app.practice-this-chord');
    const action: 'consolidate' | 'save' = saveAction ? 'save' : 'consolidate';
    const el = $('arpeggio-guess');
    if (
      this.freeGuessSegmentId === a.segmentId &&
      action === this.guessAction &&
      !el.classList.contains('hidden')
    ) {
      // 同一段弹得更完整了：原地换文案与目标，不重播入场动画，也不重置收起倒计时
      $('arpeggio-guess-text').textContent = text;
      if (action === 'consolidate') this.guessConsolidateTarget = a;
      else this.guessSaveTarget = riffChords;
      return;
    }
    this.freeGuessSegmentId = a.segmentId;
    this.showGuessHint({
      text,
      actionLabel,
      action,
      detection: action === 'consolidate' ? a : undefined,
      saveChords: action === 'save' ? riffChords : undefined,
    });
  }

  /** 按弹奏型态挑「猜」提示文案 */
  private freeGuessText(a: FreeAnalysis): string {
    switch (a.articulation) {
      case 'block':
        return t('app.guess-block', a.title);
      case 'strum-asc':
        return t('app.guess-strum-asc', a.title);
      case 'strum-desc':
        return t('app.guess-strum-desc', a.title);
      case 'arpeggio-up':
        return t('app.guess-arpeggio-up', a.title);
      case 'arpeggio-down':
        return t('app.guess-arpeggio-down', a.title);
      case 'mixed':
        return t('app.guess-mixed', a.title);
      default:
        return t('app.looks-like-you-are', a.title);
    }
  }

  /** riff 段落 → 最近几个和弦的 ChordSpec 列表（相邻重复合并，最多 4 个） */
  private collectRiffChords(a: FreeAnalysis, history: FreeAnalysis[]): ChordSpec[] {
    const segs = [...history];
    if (!segs.some((s) => s.segmentId === a.segmentId)) segs.push(a);
    const picked: FreeAnalysis[] = [];
    for (const s of segs) {
      if (s.kind !== 'chord' || s.unclear || !s.quality || !s.root) continue;
      const prev = picked[picked.length - 1];
      if (prev && prev.title === s.title) continue;
      picked.push(s);
    }
    const specs: ChordSpec[] = [];
    for (const s of picked.slice(-4)) {
      const rootPc = nameToPc(s.root ?? '');
      if (rootPc < 0) continue;
      specs.push({
        symbol: s.title,
        roman: '',
        root: pcName(rootPc),
        quality: s.quality as string,
        meter: { ...DEFAULT_METER },
        beats: 4,
        rhythm: DEFAULT_RHYTHM,
        ...(s.bass ? { bass: s.bass } : {}),
      });
    }
    return specs;
  }

  /**
   * 通用「猜」提示：同一浮层承载两种动作。
   * 自由弹奏 → 巩固猜测的和弦；单和弦超量巩固 → 去看它组成的和弦进行。
   */
  private showGuessHint(opts: {
    text: string;
    actionLabel: string;
    action: 'consolidate' | 'progression' | 'save';
    detection?: Detection;
    progression?: { progression: Progression; startIndex: number };
    saveChords?: ChordSpec[];
  }): void {
    this.guessAction = opts.action;
    this.guessConsolidateTarget = opts.detection ?? null;
    this.guessProgressionTarget = opts.progression ?? null;
    this.guessSaveTarget = opts.saveChords ?? null;
    $('arpeggio-guess-text').textContent = opts.text;
    $('arpeggio-guess-btn').textContent = opts.actionLabel;
    // 说明并进按钮文案，不再单独占一段，避免长句把提示条撑成两行
    $('arpeggio-guess-sub').textContent = '';
    const el = $('arpeggio-guess');
    // 自由弹奏的提示内联在卷帘下方（原说明文字的位置）；去进行的提示仍浮在浮岛底部
    const inline = opts.action !== 'progression';
    const parent = inline ? $('free-guess-slot') : $('chord-island');
    if (el.parentElement !== parent) parent.appendChild(el);
    el.classList.toggle('ag-inline', inline);
    // 重启进场动画：移除旧态 → 强制重排 → 重新加入
    el.classList.remove('hidden', 'ag-in', 'ag-out');
    void el.offsetWidth;
    el.classList.add('ag-in');
    // 去进行的提示要等用户腾出手，抬高避开底部连对反馈行
    el.classList.toggle('ag-raised', opts.action === 'progression');
    // 只有自由弹奏的提示跟随弹奏活跃度淡出；去进行的提示只按总时长收。
    // 两种都走同一套倒计时：一条进度线 + 悬停暂停
    if (opts.action === 'progression') {
      this.armGuessHintHide(Trainer.PROGRESSION_GUESS_HOLD_MS, 'hold');
    } else {
      this.armGuessHintHide(Trainer.ARPEGGIO_IDLE_MS, 'idle');
    }
  }

  /** 起一份「猜」提示的收起倒计时：计时器与进度线同源，悬停可暂停 */
  private armGuessHintHide(ms: number, action: 'idle' | 'hold'): void {
    this.clearGuessTimers();
    this.guessHideAction = action;
    this.guessHideDur = ms;
    this.guessHideStart = performance.now();
    this.guessHideRemain = ms;
    this.guessHover = false;
    $('arpeggio-guess').classList.remove('ag-pause');
    this.setGuessHideTimer(ms);
    this.startGuessProgress(ms, 1);
  }

  private setGuessHideTimer(ms: number): void {
    if (this.guessHideAction === 'hold') {
      this.arpeggioGuessTimer = setTimeout(() => this.hideArpeggioGuess(), ms);
    } else {
      this.arpeggioGuessOutTimer = setTimeout(() => this.hideArpeggioGuess(), ms);
    }
  }

  private clearGuessTimers(): void {
    if (this.arpeggioGuessTimer) {
      clearTimeout(this.arpeggioGuessTimer);
      this.arpeggioGuessTimer = null;
    }
    if (this.arpeggioGuessOutTimer) {
      clearTimeout(this.arpeggioGuessOutTimer);
      this.arpeggioGuessOutTimer = null;
    }
  }

  /** 鼠标停在提示上：冻结倒计时（进度线靠 animation-play-state 同步停住） */
  private pauseGuessHide(): void {
    if (this.guessHover) return;
    if (!this.guessHideDur) return;
    if ($('arpeggio-guess').classList.contains('hidden')) return;
    this.guessHover = true;
    const elapsed = performance.now() - this.guessHideStart;
    this.guessHideRemain = Math.max(150, this.guessHideDur - elapsed);
    this.clearGuessTimers();
    $('arpeggio-guess').classList.add('ag-pause');
  }

  /** 鼠标移开：从冻结点续走剩余时长，进度线从剩余比例接着走，不回到满格 */
  private resumeGuessHide(): void {
    if (!this.guessHover) return;
    this.guessHover = false;
    $('arpeggio-guess').classList.remove('ag-pause');
    const remain = this.guessHideRemain;
    if (!remain) return;
    const from = Math.min(1, remain / Math.max(1, this.guessHideDur));
    this.guessHideStart = performance.now();
    this.guessHideDur = remain;
    this.setGuessHideTimer(remain);
    this.startGuessProgress(remain, from);
  }

  /** 提示下方的消退进度线：从 --ag-from 走到 0；续走时从头段比例接上 */
  private startGuessProgress(ms: number, from = 1): void {
    const bar = $('arpeggio-guess').querySelector<HTMLElement>('.ag-progress');
    if (!bar) return;
    bar.classList.remove('ag-run');
    void bar.offsetWidth;
    bar.style.setProperty('--ag-dur', `${ms}ms`);
    bar.style.setProperty('--ag-from', String(from));
    bar.classList.add('ag-run');
  }

  private stopGuessProgress(): void {
    $('arpeggio-guess').querySelector('.ag-progress')?.classList.remove('ag-run');
  }

  private hideArpeggioGuess(): void {
    this.clearGuessTimers();
    this.guessHideDur = 0;
    this.guessHideRemain = 0;
    this.guessHover = false;
    const el = $('arpeggio-guess');
    el.classList.remove('ag-pause');
    this.stopGuessProgress();
    if (el.classList.contains('hidden')) return;
    el.classList.remove('ag-in');
    el.classList.add('ag-out');
    setTimeout(() => {
      el.classList.add('hidden');
      el.classList.remove('ag-out');
    }, 360);
  }

  /**
   * 用户主动关闭「猜你喜欢」（× / Esc）：除了收起提示，还要撤销它对自动切题的延后。
   * isoGuessShown 会让 startReleaseAdvanceTimer 把切题延到提示同寿；
   * 点了关闭就该按正常节奏切题，否则提示没了却还被延长等待，像卡住一样。
   */
  private dismissGuessHint(): void {
    // 自由弹奏的提示绑定到和声段：关掉只压制这一段，引擎照常继续识别后面的和弦
    if (this.guessAction !== 'progression' && this.freeGuessSegmentId > 0) {
      this.freeGuessDismissed.add(this.freeGuessSegmentId);
    }
    this.hideArpeggioGuess();
    if (!this.isoGuessShown) return;
    this.isoGuessShown = false;
    if (this.mode !== 'isolated') return;
    // 正处于达标收尾（已排队的切题 / 等松键）：用正常节奏重排，不再受提示影响
    if (this.isoAutoAdvanceTimer || this.pendingReleaseAdvance) {
      if (this.held.size > 0) return; // 手还按着：保留 pending，松手后由 handleNoteOff 重新起表
      this.pendingReleaseAdvance = false;
      this.startReleaseAdvanceTimer();
    }
  }

  /** 切模式 / 关闭功能时清空识别引擎缓冲并立即收起提示 */
  private resetArpeggioGuess(): void {
    this.cancelFreeTick();
    this.freeDetector.reset(performance.now());
    this.freeGuessSegmentId = 0;
    this.freeGuessDismissed.clear();
    this.guessConsolidateTarget = null;
    this.guessProgressionTarget = null;
    this.guessSaveTarget = null;
    this.hideArpeggioGuess();
  }

  /** 「猜」提示按钮：按当前动作分发（巩固和弦 / 进入和弦进行） */
  private onGuessActionClick(): void {
    const action = this.guessAction;
    const det = this.guessConsolidateTarget;
    const prog = this.guessProgressionTarget;
    const saveChords = this.guessSaveTarget;
    this.hideArpeggioGuess();
    this.resetArpeggioGuess();
    if (action === 'save') {
      if (!saveChords || saveChords.length === 0) return;
      const prog: Progression = {
        id: `custom_${Date.now()}`,
        category: 'custom',
        name: t('app.free-play-just-now'),
        description: collapseAdjacent(saveChords, (c) => c.symbol)
          .groups.map((g) => g.items[0].symbol)
          .join(' → '),
        defaultBpm: this.state.bpm,
        chords: saveChords,
      };
      this.state.customProgressions.push(prog);
      this.persist();
      this.editorView.buildLibrarySelect();
      this.setProgression(prog, 0, true);
      this.setMode('progression', { skipProgMetronomeHint: true });
      this.announceProgressionGuess();
      return;
    }
    if (action === 'consolidate') {
      if (!det || !det.quality || !det.root) return;
      const rootPc = nameToPc(det.root);
      if (rootPc < 0) return;
      // 练这个和弦的同时把 ①和弦池 切到它该进的那一档——训练池层层包含，
      // 取装得下它的最低一档（maj7 归中等、maj9 归专家），挂留则不落新手（见 entryTierForQuality）
      const tier = entryTierForQuality(det.quality);
      if (tier) {
        this.startLevelPractice(rootPc, det.quality, tier);
        return;
      }
      // 曲库专用品质不在任何训练池里：退回一次性插入题，不改用户的档位设置
      this.setMode('isolated');
      this.lockIsoTarget(rootPc, det.quality);
      return;
    }
    if (prog) {
      // 先装载目标再切模式：否则 setMode 会用上次/回落的曲目先渲染一次，产生闪烁与双 toast
      this.setProgression(prog.progression, prog.startIndex, true);
      this.setMode('progression', { skipProgMetronomeHint: true });
      this.announceProgressionGuess();
    }
  }

  /**
   * 点「练习这个和弦」的落地：除了把这一题定为刚猜到的和弦，还把 ①和弦池 切到
   * 它所属的难度档。改的是用户可见、可持久化的训练设置（档位 / 色彩族），
   * 不是一次性的插入题：练完这一题继续按新档出题，才有「同等难度的序列」。
   */
  private startLevelPractice(rootPc: number, quality: string, tier: DifficultyTier): void {
    this.state.difficultyTier = tier;
    this.syncFreeDetectWindow();
    this.settingsPanel?.syncItem('ornament-tolerance');
    // 档内全色彩：上次可能只留了一个族（池里剩两个和弦），那样「同档」就名不副实
    this.state.isoColorFamilies = ['all'];
    this.isoSubmode = 'sameRoot';
    this.state.isoSubmode = 'sameRoot';
    // 不套新手脚本：脚本固定走 C→G→F 的对比序列，会把「刚弹的这个和弦」顶掉
    this.teachIdx = -1;
    this.teachFingering = '';
    this.isoOneOff = null;
    this.isoRootPc = mod12(rootPc);
    this.isoPrevRh = null;
    this.isoRootCycle = [];
    this.isoRootSteps = 0;
    this.isoVariants = null;
    this.isoVariantIdx = 0;
    this.isoPrevVariantNotes = null;
    const pool = this.isoPool;
    const at = pool.indexOf(quality);
    this.isoQualityIdx = at >= 0 ? at : 0;
    this.clearReviewQueue();
    this.persist();
    this.setMode('isolated');
    this.syncIsoSelects();
    this.showToast(
      'app.switched-to-level',
      t(TIER_I18N_KEY[tier]),
      this.isoCurrentChord?.spec.symbol ?? ''
    );
  }

  /** 从「猜」进入进行模式：一句过渡说明 + 自动播一遍，让「试试」真的能听到 */
  private announceProgressionGuess(): void {
    const current = this.chords[this.chordIdx];
    const name = current?.spec.symbol ?? '';
    $('prog-hint').textContent = t('app.here-is-a-progression', name);
    this.toggleProgressionPreview();
  }

  /** 汇总内置 + 扩展 + 用户自定义的进行 */
  private allProgressions(): Progression[] {
    return [...BUILTIN_PROGRESSIONS, ...NEO_SOUL_PACK, ...this.state.customProgressions];
  }

  /**
   * 为当前单和弦找一条包含它的进行，越精确越优先：
   * ① 同根音 + 同品质 ② 同根音 + 同色彩族（如 C 大三 → Cmaj9）③ 同根音（品质不限）。
   * 同级内先按「低音是否原位」再按「离开头最近」排序，避免练的是原位、进去却是转位。
   * 新手档额外加护栏：跳过带斜杠低音与 alt/dim/变化音的进行；无合适候选则静默。
   */
  private findProgressionFor(
    spec: ChordSpec
  ): { progression: Progression; startIndex: number } | null {
    const pc = nameToPc(spec.root);
    if (pc < 0) return null;
    const fam = familyOfQuality(spec.quality);
    const tiers: Array<(c: ChordSpec) => boolean> = [
      (c) => nameToPc(c.root) === pc && c.quality === spec.quality,
      (c) => fam !== undefined && nameToPc(c.root) === pc && familyOfQuality(c.quality) === fam,
      (c) => nameToPc(c.root) === pc,
    ];
    const beginner = this.state.difficultyTier === 'beginner';
    for (const match of tiers) {
      let best: { progression: Progression; startIndex: number } | null = null;
      let bestBassPenalty = Infinity;
      for (const p of this.allProgressions()) {
        const idx = p.chords.findIndex(match);
        if (idx < 0) continue;
        const hit = p.chords[idx];
        if (beginner && !this.beginnerFriendlyChord(hit)) continue;
        // 低音优先：低音为空或等于根音（原位）排在转位前面
        const bassPenalty =
          hit.bass && nameToPc(hit.bass) !== nameToPc(hit.root) ? 1 : 0;
        if (
          !best ||
          bassPenalty < bestBassPenalty ||
          (bassPenalty === bestBassPenalty && idx < best.startIndex)
        ) {
          best = { progression: p, startIndex: idx };
          bestBassPenalty = bassPenalty;
        }
      }
      if (best) return best;
    }
    return null;
  }

  /** 新手护栏：不带斜杠低音，且不含 alt / dim / 变化音等张力标记 */
  private beginnerFriendlyChord(c: ChordSpec): boolean {
    if (c.bass) return false;
    return !/alt|dim|b5|#5|b9|#9|b13|#11/.test(c.quality);
  }

  /** 单和弦·猜你喜欢：达标后仍反复弹（超过自动切换次数 +2）时，提议去看它组成的进行 */
  private maybeGuessProgression(): void {
    if (this.mode !== 'isolated' || !this.state.guessEnabled || this.isoGuessShown) return;
    if (this.penaltyActive) return;
    if (this.isoStreak < this.isoStreakTarget + 2) return;
    const ch = this.isoCurrentChord;
    const spec = ch?.spec;
    if (!ch || !spec) return;
    const match = this.findProgressionFor(spec);
    if (!match) return; // 没找到合适进行：不弹空承诺
    this.isoGuessShown = true;
    this.showGuessHint({
      text: t('app.sounds-like-you-really', spec.symbol),
      actionLabel: t('app.hear-what-it-flows'),
      action: 'progression',
      progression: match,
    });
  }

  private handlePedal(down: boolean): void {
    this.lastPracticeActivityAt = performance.now(); // 踏板也是演奏活动
    this.pedalDown = down;
    if (this.mode === 'free') {
      this.freeDetector.pedalChange(down, performance.now());
      this.scheduleFreeTick();
    }
    if (!down) {
      for (const m of [...this.sustained]) {
        if (!this.physDown.has(m)) this.releaseNote(m);
      }
      this.sustained.clear();
      this.scheduleEvaluate();
    }
  }

  /** 兜底 panic release：模式切换 / 页面失焦时强制清空所有延音与按压态 */
  private releaseAllNotes(): void {
    this.engine.releaseAll();
    if (this.mode === 'free') {
      this.roll.releaseAll(); // 冻结卷帘上的时值，避免失焦后条无限拉长
      this.freeDetector.releaseAll(performance.now());
      this.scheduleFreeTick();
    }
    for (const m of [...this.held, ...this.sustained]) {
      this.keyboard.pressed(m, false);
      this.keyboard.error(m, false);
    }
    this.held.clear();
    this.sustained.clear();
    this.physDown.clear();
    this.errored.clear();
    this.noteOnShifts.clear();
    this.setChordPressing(false);
    this.scheduleVelocityHide();
    this.updateFreeDetection();
    this.scheduleEvaluate();
  }

  // ---------- 判定状态机 ----------

  private scheduleEvaluate(): void {
    // 学谱模式用独立的逐音/时值判定，不进入和弦聚合判定
    if (this.mode === 'score') return;
    if (this.evaluateTimer) clearTimeout(this.evaluateTimer);
    // 检测窗口（50ms 聚合）：等待手指落稳后再比对音符集合
    this.evaluateTimer = setTimeout(() => this.evaluate(), DETECTION_WINDOW.DEBOUNCE_MS);
  }

  private currentTarget(): Target | null {
    if (this.mode === 'isolated') {
      const ch = this.isoChord;
      if (!ch) return null;
      return this.makeTarget(
        ch.lh, ch.rh, ch.spec.symbol, ch.spec.roman,
        nameToPc(ch.spec.root), ch.spec.bass ? nameToPc(ch.spec.bass) : null
      );
    }
    if (this.mode === 'progression') {
      const ch = this.chords[this.chordIdx];
      if (!ch) return null;
      return this.makeTarget(
        ch.lh, ch.rh, ch.spec.symbol, ch.spec.roman,
        nameToPc(ch.spec.root), ch.spec.bass ? nameToPc(ch.spec.bass) : null
      );
    }
    return null;
  }

  private makeTarget(
    lhRaw: number[],
    rhRaw: number[],
    symbol: string,
    roman: string,
    rootPc: number,
    bassPc: number | null = null
  ): Target {
    const t = this.state.transposeSemitones;
    // 兜底在目标生成阶段一次性算完；判定阶段只读预计算集合，不增加按键时开销
    const fallback = applyRangeFallback({
      lh: lhRaw.map((x) => x + t),
      rh: rhRaw.map((x) => x + t),
      rootPc: mod12(rootPc + t),
      bassPc: bassPc === null ? null : mod12(bassPc + t),
      range: KEYBOARD_RANGES[this.state.keyboardSize],
      enabled: this.state.rootFallback,
    });
    const lh = fallback.lh;
    const rh = fallback.rh;
    const all = [...lh, ...rh];
    // 移调后和弦符号必须同步更新，否则用户看到「Cmaj9」却被要求弹 Db 系列音，
    // 会误判为系统没把错音判红。保留原后缀/斜杠低音，只替换根音与低音音名。
    const shiftedSymbol = t === 0 ? symbol : this.transposeSymbol(symbol, t);
    return {
      lh,
      rh,
      all,
      pcs: fallback.allowedPcs,
      requiredPcs: fallback.requiredPcs,
      allowedPcs: fallback.allowedPcs,
      fallback,
      symbol: shiftedSymbol,
      roman,
    };
  }

  /** 按移调量重写和弦符号的根音与斜杠低音，品质后缀原样保留 */
  private transposeSymbol(symbol: string, semitones: number): string {
    const match = /^([A-G][#b]?)(.*?)(?:\/([A-G][#b]?))?$/.exec(symbol);
    if (!match) return symbol;
    const newRoot = pcName(mod12(nameToPc(match[1]) + semitones), !preferSharpRoot(match[1]));
    const suffix = match[2];
    const bass = match[3] ? `/${pcName(mod12(nameToPc(match[3]) + semitones))}` : '';
    return `${newRoot}${suffix}${bass}`;
  }

  private evaluate(): void {
    if (this.holdTimer) {
      clearTimeout(this.holdTimer);
      this.holdTimer = null;
    }
    const target = this.currentTarget();
    if (this.mode === 'free' || !target) return;

    const inWindow = !this.penaltyActive && this.inPostSuccessWindow();
    // 正在观察的经过音候选对聚合判定「透明」，不计入 extra / held 键数
    const judgedHeld = [...this.held].filter((m) => !this.passingCandidates.has(m));

    if (inWindow) {
      // 达标后收尾窗口：外音只保留正常按压反馈（撤掉红罩），不额外描边，避免即兴加花时满屏色框
      for (const m of [...this.held]) {
        if (this.isWrongNote(m) || !target.pcs.has(mod12(m))) {
          if (this.errored.delete(m)) this.keyboard.error(m, false);
        }
        this.keyboard.passing(m, false);
      }
      for (const m of [...this.errored]) {
        if (!this.held.has(m)) {
          this.errored.delete(m);
          this.keyboard.error(m, false);
        }
      }
      this.setChordMood('ok');
      // 意犹未尽多弹：达标收尾期间再完整按对一次目标键，仍记一次超额巩固；
      // 只认完整命中的目标和弦，夹着外音的即兴加花不计数。
      const extraHoldActive =
        this.mode === 'isolated'
          ? this.isoStreakTarget > 0 && this.isoStreak >= this.isoStreakTarget
          : this.mode === 'progression' && this.progFinishing;
      if (extraHoldActive && this.isTargetHeld(judgedHeld, target)) {
        this.holdTimer = setTimeout(() => this.onAchieved(), DETECTION_WINDOW.HOLD_MS);
      }
      return;
    }

    // 错误音标注：不在目标和弦音级内的按住音 → 红色警示（无弹窗、无音效）
    const extra = judgedHeld.filter((m) => !target.pcs.has(mod12(m)));
    for (const m of extra) {
      if (!this.errored.has(m)) {
        this.errored.add(m);
        this.keyboard.error(m, true);
      }
    }
    for (const m of [...this.errored]) {
      if (!judgedHeld.includes(m)) {
        this.errored.delete(m);
        this.keyboard.error(m, false);
      }
    }
    // 惩罚期：和弦达成判定挂起，只保留错音红块标注（分解序列判定在 noteOn 时序中逐音进行）
    if (this.penaltyActive) return;
    for (const m of extra) if (!this.wrongNotesCounted.has(m)) this.registerWrong(m);
    if (extra.length > 0) this.setChordMood('wrong');

    const strictMode = this.state.judgeMode !== 'lenient' && !this.strictForcedLoose;
    const achieved = this.isTargetHeld(judgedHeld, target);

    if (extra.length > 0) {
      this.setChordMood('wrong');
    } else if (achieved) {
      this.setChordMood('ok');
    } else if (judgedHeld.length === 0) {
      this.setChordMood(null);
    } else {
      const heldHit = strictMode
        ? judgedHeld.filter((m) => target.all.includes(m)).length
        : new Set(judgedHeld.filter((m) => target.pcs.has(mod12(m))).map(mod12)).size;
      const total = strictMode ? target.all.length : Math.max(1, target.requiredPcs.size);
      const progress = heldHit / total;
      if (heldHit > 0) this.setChordMood('partial', progress);
      else this.setChordMood('wrong');
    }

    if (achieved) {
      this.wrongRun = 0;
      this.wrongNotesCounted.clear();
      recordResult(this.currentUnitKey(), true);
      this.holdTimer = setTimeout(() => this.onAchieved(), DETECTION_WINDOW.HOLD_MS);
    }
  }

  /** 按住的音是否完整命中目标和弦（严格 / 变态按绝对音高；宽松按音级且不夹外音） */
  private isTargetHeld(judgedHeld: number[], target: Target): boolean {
    const strictMode = this.state.judgeMode !== 'lenient' && !this.strictForcedLoose;
    if (strictMode) {
      const a = [...judgedHeld].sort((x, y) => x - y);
      const b = [...target.all].sort((x, y) => x - y);
      return a.length === b.length && a.every((v, i) => v === b[i]);
    }
    if (judgedHeld.some((m) => !target.pcs.has(mod12(m)))) return false;
    const heldPcs = new Set(judgedHeld.map(mod12));
    const minKeys = target.fallback.kind === 'omitRoot' ? target.requiredPcs.size : target.all.length;
    return (
      judgedHeld.length >= minKeys &&
      judgedHeld.length <= target.all.length &&
      [...target.requiredPcs].every((pc) => heldPcs.has(pc))
    );
  }

  /** 统计采集的练习单元：当前目标和弦代号（如 Bb9），自由弹奏不采集 */
  private currentUnitKey(): string | null {
    if (this.mode === 'free') return null;
    const target = this.currentTarget();
    return target ? target.symbol : null;
  }

  /** 和弦代号文字状态色：null 清除（回到中性色）。
   *  partial 时 themeProgress = 已弹出的目标音级比例，主题色 alpha 随之趋近 1。 */
  /**
   * 判定色（错音红 / 部分正确主题色 / 弹对绿）与按住态该落在哪颗大字上。
   * 只认单和弦与自由弹奏的专属节点；进行视图的大字是轮播带里的一行，
   * 绝不能按「面板里第一颗 .chord-symbol」去抓 —— 那是带子头部复制行（上一个和弦），
   * 每次按键都往它身上切红/绿/按住态，看上去就是邻格光晕在有色与熄灭之间乱闪。
   */
  private moodSymbol(): HTMLElement | null {
    if (this.mode === 'isolated') return $('iso-symbol') as HTMLElement | null;
    if (this.mode === 'free') return $('free-symbol') as HTMLElement | null;
    return null;
  }

  private setChordMood(mood: 'ok' | 'partial' | 'wrong' | null, themeProgress = 0): void {
    const sym = this.moodSymbol();
    if (!sym) return;
    sym.classList.remove('state-ok', 'state-partial', 'state-wrong');
    if (mood) sym.classList.add(`state-${mood}`);
    if (mood === 'partial') {
      // 直接写百分比，避免 calc(var() * 100%) 在部分浏览器对无类型变量解析失败
      const alpha = Math.min(1, Math.max(0, themeProgress));
      const glowAlpha = alpha * 0.45;
      sym.style.setProperty('--theme-alpha', `${(alpha * 100).toFixed(1)}%`);
      sym.style.setProperty('--theme-glow-alpha', `${(glowAlpha * 100).toFixed(1)}%`);
      sym.style.setProperty('--theme-glow-size', `${10 + 12 * alpha}px`);
    } else {
      sym.style.removeProperty('--theme-alpha');
      sym.style.removeProperty('--theme-glow-alpha');
      sym.style.removeProperty('--theme-glow-size');
    }
  }

  /** 和弦文字按压呼吸：按住琴键收缩、松开借回弹曲线恢复 */
  /** MIDI 输入诊断日志（控制台）：惩罚期附加判定结果（✓ / ✗应弹X），排查判定问题用 */
  private logMidiInput(m: number, src: 'midi' | 'qwerty'): void {
    let mark = '';
    if (this.penaltyActive && this.penaltyNotes.length > 0) {
      const idx = Math.min(this.arpSeq, this.penaltyNotes.length - 1);
      const expect = this.penaltyNotes[idx];
      mark = mod12(m) === mod12(expect) ? ' ✓' : ` ✗应弹${midiToName(expect)}`;
    }
    console.debug(`[MIDI] ${midiToName(m)}(${m})${src === 'midi' ? '' : ' (键盘)'}${mark}`);
  }

  /** 当前显示和弦所属的色彩族：供按住瞬间辉光染色用；取不到时返回 null（回落主题色） */
  private currentChordFamily(): ColorFilterId | null {
    let quality: string | undefined;
    if (this.mode === 'isolated') quality = this.isoCurrentChord?.spec.quality;
    else if (this.mode === 'progression') quality = this.chords[this.chordIdx]?.spec.quality;
    else if (this.mode === 'free') quality = this.lastDetection?.quality;
    if (!quality) return null;
    return familyOfQuality(quality) ?? null;
  }

  private setChordPressing(on: boolean, intensity = 1): void {
    const sym = this.moodSymbol();
    if (sym) {
      sym.classList.toggle('pressing', on);
      if (on) {
        // 压感量与琴键同曲线（0.35~1.0）：重击压得更扁、辉光更亮
        sym.style.setProperty('--press-amount', String(0.35 + 0.65 * Math.min(1, Math.max(0, intensity))));
        // 按住瞬间辉光染上当前和弦的族色，松手移除即回落主题色；判定态绿/红由 state-* 类独立覆盖
        const fam = this.currentChordFamily();
        if (fam) sym.style.setProperty('--press-fam', `var(--fam-${fam})`);
      } else {
        sym.style.removeProperty('--press-amount');
        sym.style.removeProperty('--press-fam');
      }
    }
    this.updateStreakBounce(on, intensity);
    this.pulseSuccessCard();
  }

  /** 弹对态下每次按下 / 松开都让背景晕染向外推一圈 */
  private pulseSuccessCard(): void {
    if (!document.body.classList.contains('state-success')) return;
    this.pulseAura();
  }

  /** 重触发全屏晕染脉冲；双帧移除/添加，避免强制同步重排 */
  private pulseAura(): void {
    const body = document.body;
    body.classList.remove('aura-pulse');
    requestAnimationFrame(() => requestAnimationFrame(() => body.classList.add('aura-pulse')));
  }

  /** 惩罚前的错音：暖色短暂涌起再退去；连续三次后由常驻惩罚态接管 */
  private flashWrongAura(): void {
    const body = document.body;
    body.classList.add('state-penalty-flash');
    this.pulseAura();
    window.setTimeout(() => body.classList.remove('state-penalty-flash'), 560);
  }

  /**
   * 连对达标后的计数文字按压呼吸：随琴键按下/松开同步跳动（非定时脉冲）。
   * 恰好达标时小跳；超过达标次数后幅度更夸张，且随力度加重。
   */
  private updateStreakBounce(on: boolean, intensity: number): void {
    if (this.mode !== 'isolated') return;
    const text = document.querySelector('#iso-feedback .streak-text') as HTMLElement | null;
    if (!text) return;
    if (on && this.isoStreak >= this.isoStreakTarget) {
      const base = this.isoStreak > this.isoStreakTarget ? 0.24 : 0.12; // 意犹未尽·超额巩固：幅度夸张
      text.style.setProperty('--streak-bounce', String(base + 0.08 * Math.min(1, Math.max(0, intensity))));
    } else {
      text.style.setProperty('--streak-bounce', '0');
    }
  }

  /**
   * 和弦切换动效：只动文字层，并且用 Web Animations 在「内容写完的同一个任务」里接手。
   *
   * 旧写法是「先移除 .content-switch → 下一帧 rAF 再加回来 → 320ms 定长定时器移除」，
   * 这条链上有两个必然出现的毛病：
   * 1) 加回 class 发生在下一帧，中间那一帧是「新内容满不透明」的正常样式，
   *    动画随后再把文字拉回 0.35 透明度重放一遍——视觉上就是先闪一下再浮起来；
   * 2) 连切时定长定时器会和新的 rAF 互相踩：先到的定时器把 class 摘掉，
   *    动画在半途被掐断，元素停在位移中途，看起来像「内容没刷完」。
   *
   * 现在内容写完立刻 animate()：首帧即起始帧，没有「先满后淡」的空档；
   * 重入时先 cancel 上一轮（fill 只在 delay 段生效，结束后回到自然样式），
   * 同一帧接上新动画，不会停在中间态。只动 opacity / transform，
   * 不碰布局属性、不重建 DOM，避免玻璃容器整块重绘闪白。
   */
  private playChordSwap(panelId: 'iso-panel' | 'prog-panel', dir: 1 | -1 = 1): void {
    const panel = $(panelId);
    if (!panel) return;
    const previous = this.chordSwapAnims.get(panel);
    if (previous) {
      for (const anim of previous) anim.cancel();
      this.chordSwapAnims.delete(panel);
    }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // 页面在后台时不排动画：动画时钟不推进，起始态（opacity 0）会一直挂着，
    // 等窗口回到前台才补放一遍——那一下看起来就像内容迟迟没刷新
    if (document.hidden) return;
    // 主结果先落位、注释随后跟上：层次靠错峰，而不是整块一起动
    // 进行视图的「切换感」交给磁带带子自己滚（见 moveProgTape），
    // 这一层只在旁边轻轻托一下：带子说走到哪，常驻层说怎么弹，两层不同步才像切换
    const items: Array<{ el: HTMLElement; scale: number; rise: number }> =
      panelId === 'prog-panel'
        ? Array.from(panel.querySelectorAll<HTMLElement>('.prog-detail > *'), (el) => ({
            el,
            scale: 1,
            rise: 10 * dir,
          }))
        : Array.from(panel.children, (el) => ({ el: el as HTMLElement, scale: 1, rise: 16 * dir }));
    const anims = items.map(({ el, scale, rise }, i) =>
      el.animate(
        [
          { opacity: 0, transform: `translateY(${rise}px) scale(${scale})` },
          { opacity: 1, transform: 'translateY(0) scale(1)' },
        ],
        {
          duration: 300,
          // 22ms 一格、封顶 88ms：面板再长也不会拖出尾巴
          delay: Math.min(i * 22, 88),
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          // 必须 backwards：delay 段也要保持起始态，否则错峰的元素会先满不透明地闪一下
          fill: 'backwards',
        }
      )
    );
    // 轮盘上的当前胶囊顺势弹一下，把「走到哪」和文字切换绑成同一个动作
    const chip = $('chips').querySelector<HTMLElement>('.chip.current');
    if (chip) {
      anims.push(
        chip.animate([{ transform: 'scale(0.88)' }, { transform: 'scale(1)' }], {
          duration: 340,
          delay: 60,
          easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
        })
      );
    }
    // 兜底：动画时钟一旦不推进（窗口不可见、合成器不出帧、极端掉帧），
    // 起始态会一直停在 opacity 0，内容看起来就是「没刷出来」。
    // 超过理论总时长还没跑完的直接 finish() 跳到终态；已被新一轮取消的（idle）跳过。
    const span = 300 + Math.min(Math.max(items.length - 1, 0) * 22, 88);
    window.setTimeout(() => {
      for (const anim of anims) {
        if (anim.playState === 'running' || anim.playState === 'paused') anim.finish();
      }
    }, span + 120);
    this.chordSwapAnims.set(panel, anims);
  }

  private chordSwapAnims = new WeakMap<HTMLElement, Animation[]>();

  private lastSwapIndex = -1;

  /** 切换方向：往后走从下方滑入，往回走（含循环回开头）反向滑入，动效才有「流向」 */
  private chordSwapDir(index: number): 1 | -1 {
    const prev = this.lastSwapIndex;
    this.lastSwapIndex = index;
    if (prev < 0 || index === prev) return 1;
    return index > prev ? 1 : -1;
  }

  // ---------- 磁带式纵向带 ----------

  /** 带子上的行：与 chips 同一份显示组，保证带子和轮盘说的是同一件事 */
  private tapeRows: Array<{ symbol: string; roman: string; fam: string; tip: string; firstIndex: number }> = [];

  private tapeCell = 0;

  /** 上次做字宽适配时的格宽：格宽没变、行没重建就不用重复量 */
  private tapeFitWidth = 0;

  /** 当前停在带子第几格。首尾各有一份复制行，所以合法范围是 0..n+1 */
  private tapeSlot = 1;

  private tapeTimer = 0;

  private tapeAdvancing = false;

  private tapeGroupIndex(): number {
    return this.chipIndexFor[this.chordIdx] ?? 0;
  }

  /**
   * 画出整条带子：整首一次性建好，切换只改 transform 与 data-state，不重建 DOM。
   * 首尾各补一份复制行 —— 滚到尽头时先落到复制行，再静默换成同内容的真实行，
   * 于是「最后一格 → 第一格」也是朝前滚，不会突然往回倒。
   */
  private renderProgTape(): void {
    const track = $('prog-tape-track');
    if (!track) return;
    window.clearTimeout(this.tapeTimer);
    track.innerHTML = '';
    this.tapeFitWidth = 0; // 行重建：字宽要重新量
    if (!this.tapeRows.length) return;
    const seq = [this.tapeRows[this.tapeRows.length - 1], ...this.tapeRows, this.tapeRows[0]];
    seq.forEach((row, slot) => {
      const el = document.createElement('div');
      el.className = 'tape-row' + (row.fam ? ` fam-${row.fam}` : '');
      el.dataset.slot = String(slot);
      // 邻格可以点：看到的下一只和弦就是能直接跳过去的，带子既是显示也是入口
      el.addEventListener('click', () => {
        if (this.mode !== 'progression') return;
        this.chordIdx = row.firstIndex;
        this.applyProgTarget();
      });
      const roman = document.createElement('div');
      roman.className = 'tape-roman';
      roman.textContent = row.roman;
      const symbol = document.createElement('div');
      symbol.className = 'tape-symbol chord-symbol';
      symbol.textContent = row.symbol;
      if (row.tip) symbol.setAttribute('data-tip', row.tip);
      el.append(roman, symbol);
      track.appendChild(el);
    });
    const first = track.firstElementChild as HTMLElement | null;
    // 横向轮播后「一格」的跨度是格宽，不再是行高：这里取 offsetWidth。
    // 取 offsetHeight 会让位移按 92px 走、而格子实际按 272px 排，
    // 结果整条带子错位——当前和弦被推到边上，相邻和弦压在窗口边缘被裁。
    this.tapeCell = first?.offsetWidth ?? 0;
    this.tapeSlot = this.tapeGroupIndex() + 1;
    this.moveProgTape(this.tapeGroupIndex(), false);
  }

  /**
   * 带子滚到第 index 个显示组。animate=false 用于换曲、移调、窗口尺寸变化这类不需要动效的落位。
   * 单步前后才滚（280ms），跨格点击直接落位：点远处胶囊时不该拖着整条带子长途跋涉。
   */
  private moveProgTape(index: number, animate = true): void {
    const track = $('prog-tape-track') as HTMLElement | null;
    const win = $('prog-tape') as HTMLElement | null;
    const n = this.tapeRows.length;
    if (!track || !win) return;
    // 面板隐藏时量不到格宽（offsetWidth 为 0）：等下次可见再量，而不是把 0 缓存下来
    if (!this.tapeCell) {
      this.tapeCell = (track.firstElementChild as HTMLElement | null)?.offsetWidth ?? 0;
    }
    if (!n || !this.tapeCell) return;
    const cell = this.tapeCell;
    // 格宽变了（首屏 / 换窗口尺寸 / 媒体查询切档）才重新量字宽；
    // 面板隐藏时量不到宽度，此时不记格宽，等可见后再补
    if (this.tapeFitWidth !== cell && this.fitTapeSymbols()) this.tapeFitWidth = cell;
    // 横向轮播：窗口正好三格，当前格居中，左右各一整格是上一个 / 下一个
    const base = (win.clientWidth - cell) / 2;
    // 同一格在带子里可能有多个落点（真实行 / 首尾复制行），取离当前最近的那个，方向才不会忽然反了
    const candidates = [index + 1];
    if (index === n - 1) candidates.push(0);
    if (index === 0) candidates.push(n + 1);
    let slot = candidates[0];
    for (const c of candidates) {
      if (Math.abs(c - this.tapeSlot) < Math.abs(slot - this.tapeSlot)) slot = c;
    }
    const roll = animate && Math.abs(slot - this.tapeSlot) === 1;
    window.clearTimeout(this.tapeTimer);
    this.tapeSlot = slot;
    track.style.transition = roll ? 'transform 280ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none';
    track.style.transform = `translate3d(${base - slot * cell}px, 0, 0)`;
    this.paintTapeStates();
    if (!roll) return;
    // 停在复制格上时静默换成同内容的真实格：像素完全一致，看不出换过，
    // 下一格才能继续朝同一个方向滚（否则「最后一格 → 第一格」会倒着走）
    this.tapeTimer = window.setTimeout(() => {
      const s = this.tapeSlot;
      if (s !== 0 && s !== n + 1) return;
      const real = s === 0 ? n : 1;
      this.tapeSlot = real;
      const host = $('prog-tape') as HTMLElement | null;
      const b = host ? (host.clientWidth - this.tapeCell) / 2 : base;
      track.style.transition = 'none';
      track.style.transform = `translate3d(${b - real * this.tapeCell}px, 0, 0)`;
      this.paintTapeStates();
    }, 300);
  }

  /**
   * 按距离标状态：当前格 / 邻格 / 远处。
   * 字号与透明度全由 data-state 决定，格宽始终等于 --tape-cell，
   * 三格正好占满窗口，滚动只是位移，不引起任何布局变化。
   */
  private paintTapeStates(): void {
    const rows = $('prog-tape-track')?.children;
    if (!rows) return;
    for (let i = 0; i < rows.length; i++) {
      const el = rows[i] as HTMLElement;
      const d = Math.abs(i - this.tapeSlot);
      el.dataset.state = d === 0 ? 'current' : d === 1 ? 'near' : 'far';
      // 「马上轮到你」的预告只落在当前格后面那一格
      el.classList.toggle('is-advancing', this.tapeAdvancing && i === this.tapeSlot + 1);
    }
  }

  /**
   * 把每个格子里的和弦名收进格宽。
   * Ebmaj7(#11) 这种 11 个字符的名字，56px 时宽约 300px，三格布局放不下；
   * 以 100px 为基准量一次实际字宽，算出这格能容纳的字号，写进 --sym-fit，
   * 样式再用 min(设计字号, 能容纳的字号) 取小——短名字保持原样，长名字自动降一档。
   */
  private fitTapeSymbols(): boolean {
    const track = $('prog-tape-track');
    if (!track) return false;
    let measured = false;
    for (const row of Array.from(track.children) as HTMLElement[]) {
      const sym = row.querySelector('.tape-symbol') as HTMLElement | null;
      if (!sym) continue;
      const cell = row.clientWidth;
      // 面板隐藏时量不到宽度：留给下次可见时的落位再算
      if (!cell) continue;
      const prevFont = sym.style.fontSize;
      sym.style.display = 'inline-block';
      sym.style.whiteSpace = 'nowrap';
      sym.style.fontSize = '100px';
      const textW = sym.getBoundingClientRect().width;
      sym.style.fontSize = prevFont;
      sym.style.display = '';
      sym.style.whiteSpace = '';
      if (!textW) continue;
      // 左右各留 8px 呼吸，再按比例折算可用字号
      const fit = Math.floor(((cell - 16) * 100) / textW);
      row.style.setProperty('--sym-fit', `${Math.max(14, fit)}px`);
      measured = true;
    }
    return measured;
  }

  /** 命中空档期：把下一格提前点亮（不改尺寸，纯文字辉光） */
  private setProgNextReady(on: boolean): void {    this.tapeAdvancing = on;
    this.paintTapeStates();
  }

  private tapeRelayoutTimer = 0;

  /** 窗口尺寸变化后重新量行高并原地落位；这是布局变化，不播滚动 */
  private scheduleTapeRelayout(): void {
    window.clearTimeout(this.tapeRelayoutTimer);
    this.tapeRelayoutTimer = window.setTimeout(() => {
      if (!this.tapeRows.length) return;
      this.tapeCell = 0; // 强制重新量：--tape-cell 可能已被媒体查询改过
      this.tapeSlot = this.tapeGroupIndex() + 1;
      this.moveProgTape(this.tapeGroupIndex(), false);
    }, 120);
  }

  private vmHideTimer: ReturnType<typeof setTimeout> | null = null;

  /** 实时按键力度：右侧力度条弹出并刷新高度（主题色渐变） */
  private showVelocity(curved: number): void {
    const meter = $('velocity-meter');
    const fill = $('vm-fill');
    if (!meter || !fill) return;
    if (this.vmHideTimer) {
      clearTimeout(this.vmHideTimer);
      this.vmHideTimer = null;
    }
    meter.classList.remove('meter-hidden');
    fill.style.height = `${Math.round((curved / 127) * 100)}%`;
  }

  /** 全部琴键松开后延迟隐藏力度条（留出视觉余韵） */
  private scheduleVelocityHide(): void {
    if (this.vmHideTimer) clearTimeout(this.vmHideTimer);
    this.vmHideTimer = setTimeout(() => {
      $('velocity-meter').classList.add('meter-hidden');
      this.vmHideTimer = null;
    }, 550);
  }

  private onAchieved(): void {
    this.holdTimer = null;
    this.keyboard.setSuccess(true);
    if (this.mode === 'isolated') {
      // 弹对反馈面板：显示连对进度，用户可选择立即切换；
      // 达标后不再立即切换：等用户松开琴键（演奏收尾）才进入下一题
      this.isoStreak++;
      this.updateIsoFeedback();
      this.flashFamilyTag();
      this.maybeGuessProgression(); // 超过自动切换次数 +2：猜你喜欢，递台阶去和弦进行
      if (this.isoStreak >= this.isoStreakTarget) {
        // 达标后进入"演奏收尾"状态：手指仍按着等松键；已松开则启动空闲计时，
        // 意犹未尽模式：期间任何按键都会推迟切换，真正停下来才进入下一题
        if (this.isoAutoAdvanceTimer) clearTimeout(this.isoAutoAdvanceTimer);
        if (this.held.size > 0) {
          this.pendingReleaseAdvance = true;
        } else {
          this.startReleaseAdvanceTimer();
        }
      }
    } else if (this.mode === 'progression') {
      this.progStreak++;
      if (this.progFinishing) {
        // 意犹未尽：达标后继续弹对，只刷新字数和空闲计时，不重复进入预告、不提前切
        $('prog-hint').textContent = t('app.one-more-time-solid', this.progStreak);
        this.progPendingReleaseAdvance = true;
        if (this.held.size === 0) this.startProgReleaseAdvanceTimer();
        return;
      }
      if (this.progAchieved) return; // 已进入「等待切换」：不重复累计与刷新预告
      this.updateProgStreakHint();
      if (this.progStreak < this.progStreakRequired) return; // 重练计数未满：不推进
      // 命中达标：立即进入「准备切换」预告态——整卡绿光 + 下一和弦高亮 + 键盘提前铺位，
      // 空档期（无节拍器 400ms / 有节拍器等到拍点）不再静默，避免用户反应不及弹错
      this.progAchieved = true;
      this.syncSuccessVisual();
      this.markProgAdvanceReady();
      if (this.progStreakRequired > 1) {
        // 弹错导致的巩固：弹错已经打断连续性，达标后给用户意犹未尽的余地
        this.progFinishing = true;
        $('prog-hint').textContent = t('app.one-more-time-solid', this.progStreak);
        this.progPendingReleaseAdvance = true;
        if (this.held.size === 0) this.startProgReleaseAdvanceTimer();
        return;
      }
      if (!this.state.metronomeEnabled) {
        // 无节拍器：松键即切——手没抬就一直等，松开后空闲 600ms 再进下一和弦
        this.progPendingReleaseAdvance = true;
        if (this.held.size === 0) this.startProgReleaseAdvanceTimer();
      }
      // 节拍器开启时由 onChordBoundary 自动推进（同样受连对门槛约束）
    }
  }

  /**
   * 命中后的切换预告：下一和弦分块高亮 + 键盘提前铺下一手位（不必等最后一拍）+
   * 提示行告知切换时机，让「已弹对 → 即将切换」的空档有明确视觉节奏。
   */
  private markProgAdvanceReady(): void {
    this.setProgNextReady(true); // 下一格提前点亮
    this.syncProgNextPreview(); // 命中空档期：铺下一和弦虚线预告
    if (this.state.metronomeEnabled) {
      $('prog-hint').textContent = t('app.correct-next-chord');
    } else if (this.held.size > 0) {
      // 无节拍器：松键才切，明确告诉用户「抬手」这个动作
      $('prog-hint').textContent = t('app.correct-release-the-keys');
    } else {
      $('prog-hint').textContent = t('app.correct-advancing-soon-grey');
    }
  }

  /** 清除切换预告态（下一和弦生效 / 换曲 / 移调时调用） */
  private clearProgAdvanceReady(): void {
    this.progAchieved = false;
    this.syncSuccessVisual();
    this.setProgNextReady(false);
    this.syncProgNextPreview(); // 空档期结束：虚线随之撤下
  }

  /** 进行模式提示行：常态文案 / 弹错重练时显示连对进度 */
  /**
   * 一轮和弦循环完成：在当前模式提示行做短暂低噪声提示。
   * 用主题色柔光与轻上浮强调"完成"，文字给出下一步建议，不弹 toast 打断练习。
   */
  private showCycleCompleteHint(text: string): void {
    this.showFlowEasterEgg(); // 彩蛋：顺利完成一轮练习
    window.clearTimeout(this.cycleHintTimer);
    const el = $('cycle-complete-hint');
    el.textContent = text;
    el.classList.remove('hidden', 'cycle-flash', 'cycle-out');
    void el.offsetWidth;
    el.classList.add('cycle-flash');
    // 文案偏长，留 10 秒阅读时间；先播弹性淡出，结束后再真正移出布局
    this.cycleHintTimer = window.setTimeout(() => {
      el.classList.remove('cycle-flash');
      void el.offsetWidth;
      el.classList.add('cycle-out');
      this.cycleHintTimer = window.setTimeout(() => {
        el.classList.add('hidden');
        el.classList.remove('cycle-out');
        this.cycleHintTimer = 0;
      }, 460);
    }, 10000);
  }

  private updateProgStreakHint(): void {
    const el = $('prog-hint');
    if (this.progAchieved) return; // 命中空档期保留「已弹对 · 即将切换」文案
    if (this.progStreakRequired > 1) {
      el.textContent = t('app.retry-correct', this.progStreak, this.progStreakRequired);
    } else {
      el.textContent = t('app.advances-after-a-correct');
    }
  }

  /**
   * 首次进入进行模式：用一句低噪声文案邀请用户开启节拍器，把「按拍推进」这层能力亮出来。
   * 只提示一次、只改提示行，不替用户点播放、不弹窗、不改任何设置。
   */
  private maybeShowProgMetronomeHint(): void {
    if (this.mode !== 'progression') return;
    if (this.state.progressionMetronomeHintSeen) return;
    if (this.state.metronomeEnabled) return; // 已经在跟拍，不必多嘴
    if (this.progAchieved || this.penaltyActive || this.previewing) return;
    const hint = t('app.want-to-lock');
    const el = $('prog-hint');
    el.textContent = hint;
    this.state.progressionMetronomeHintSeen = true;
    this.persist();
    this.progMetronomeHintTimer = setTimeout(() => {
      this.progMetronomeHintTimer = null;
      if (this.mode !== 'progression' || this.progAchieved || this.penaltyActive) return;
      if (el.textContent !== hint) return; // 已被别的状态文案接管，不覆盖
      this.updateProgStreakHint();
    }, 9000);
  }

  private cancelTimers(): void {
    for (const t of [this.evaluateTimer, this.holdTimer, this.advanceTimer, this.isoAutoAdvanceTimer, this.progAutoAdvanceTimer, this.progMetronomeHintTimer, this.cycleHintTimer]) {
      if (t) clearTimeout(t);
    }
    this.evaluateTimer = this.holdTimer = this.advanceTimer = this.isoAutoAdvanceTimer = this.progAutoAdvanceTimer = this.progMetronomeHintTimer = null;
    this.cycleHintTimer = 0;
    $('cycle-complete-hint').classList.add('hidden');
    $('cycle-complete-hint').classList.remove('cycle-flash', 'cycle-out');
  }

  // ---------- 孤立和弦模式 ----------

  /**
   * 品质轮换：严格按池序推进。
   * 不读 isoCycle——⑤ 推进只管根音扫描顺序；此前同根音策略下 ⑤ 被禁用，
   * 但换根音里设过的「洗牌」会隐式把品质轮换变随机，界面却看不到任何控制。
   */
  /** 清空启动复习队列：练习范围（策略/难度/色彩族）变更后，旧范围的复习题不应再插队 */
  private clearReviewQueue(): void {
    this.reviewQueue = [];
    this.reviewQueueIdx = 0;
  }

  private nextIsoQuality(): void {
    const len = this.isoPool.length;
    this.isoQualityIdx = (this.isoQualityIdx + 1) % len;
  }

  /** 重置根音循环：顺序=半音阶，四度圈=纯五度链，随机=洗牌，均保证 12 音级各一次 */
  private rebuildRootCycle(): void {
    if (this.isoCycle === 'seq') {
      this.isoRootCycle = Array.from({ length: 12 }, (_, i) => i);
    } else if (this.isoCycle === 'circle4') {
      this.isoRootCycle = [0, 5, 10, 3, 8, 1, 6, 11, 4, 9, 2, 7];
    } else {
      const shuffled = Array.from({ length: 12 }, (_, i) => i);
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      this.isoRootCycle = shuffled;
    }
    this.isoRootCycleIdx = 0;
  }

  /** 推进到下一个根音；返回本轮 12 音级是否已完整覆盖 */
  private nextIsoRoot(): boolean {
    if (this.isoRootCycle.length === 0) {
      this.rebuildRootCycle();
      // 首个根音已作为起始题弹过（isoRootPc 默认 C），从 cycle 的第二项接着走，避免 C 连着出现两次
      if (this.isoRootCycle[0] === this.isoRootPc) this.isoRootCycleIdx = 1;
    }
    if (this.isoRootCycleIdx >= this.isoRootCycle.length) this.rebuildRootCycle();
    this.isoRootPc = this.isoRootCycle[this.isoRootCycleIdx++];
    return this.isoRootCycleIdx >= this.isoRootCycle.length;
  }

  private setNewIsoQuestion(first = false): void {
    // 用户通过切题 / 改配置重新掌舵：放弃「巩固插入题」的恢复，回到正常序列
    this.isoOneOff = null;
    this.wrongNotesCounted.clear();
    const pool = this.isoPool;
    // 新手教学：固定 C 的对比式序列（Cmaj → Cm → Cmaj → Csus4 → Cmaj），
    // 走完 C 后迁移到 G、F。仅新手档 + 同根音策略生效。
    if (this.teachIdx >= 0 && this.state.difficultyTier === 'beginner') {
      const step = teachingStepAt(this.teachIdx);
      const rootName = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'][step.rootPc];
      const spec: ChordSpec = {
        symbol: `${rootName}${QUALITY_LABEL[step.quality] ?? step.quality}`,
        roman: '', root: rootName, quality: step.quality,
        meter: { ...DEFAULT_METER }, beats: 4, rhythm: DEFAULT_RHYTHM,
      };
      const ch = resolveChord(spec, this.isoPrevRh, this.voicingRange());
      this.isoPrevRh = ch.rh;
      this.isoCurrentChord = ch;
      this.isoRootPc = step.rootPc;
      // 指型标签由实际解析出的和弦推导，教学标签与实时指法永远同源
      this.teachFingering = this.teachShapeLabel(ch);
      this.applyIsoTarget();
      return;
    }
    // 非教学路径：清除指型标签
    this.teachFingering = '';
    // 回归用户复习队列：启动时前 3 题来自薄弱项/遗忘项，之后回到策略
    if (this.reviewQueueIdx < this.reviewQueue.length && this.isoSubmode === 'sameRoot') {
      const item = this.reviewQueue[this.reviewQueueIdx++];
      const rootName = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'][item.rootPc];
      const spec: ChordSpec = {
        symbol: item.unit, roman: '', root: rootName, quality: item.quality,
        meter: { ...DEFAULT_METER }, beats: 4, rhythm: DEFAULT_RHYTHM,
      };
      const ch = resolveChord(spec, this.isoPrevRh, this.voicingRange());
      this.isoPrevRh = ch.rh;
      this.isoCurrentChord = ch;
      this.isoRootPc = item.rootPc;
      this.applyIsoTarget();
      return;
    }
    // 手型变换：固定当前根音与色彩，扫完所有手型后由 nextIsoQuestion 推进色彩
    if (this.isoSubmode === 'variantScan') {
      const quality = pool[this.isoQualityIdx % pool.length];
      const rootName = pcName(this.isoRootPc);
      const spec: ChordSpec = {
        symbol: `${rootName}${QUALITY_LABEL[quality] ?? quality}`,
        roman: '',
        root: rootName,
        quality,
        meter: { ...DEFAULT_METER },
        beats: 4,
        rhythm: DEFAULT_RHYTHM,
      };
      this.isoVariants = genVoicings(quality);
      const variant = this.isoVariants[this.isoVariantIdx % this.isoVariants.length];
      this.isoVariantLabel = variant.labelKey;
      const ch = resolveVariant(spec, variant, this.isoPrevRh, this.voicingRange());
      this.isoPrevRh = ch.rh;
      this.isoCurrentChord = ch;
      this.applyIsoTarget();
      return;
    }
    // 同根音 / 同色彩：池内顺序轮换（isoQualityIdx）；换根音·档内随机：每题随机抽色彩
    const quality =
      this.isoSubmode === 'fixedShape'
        ? pool[Math.floor(Math.random() * pool.length)]
        : pool[this.isoQualityIdx % pool.length];
    const rootPc = this.isoSubmode === 'sameRoot' ? this.isoRootPc : this.currentIsoRootPc();
    const rootName = pcName(rootPc);
    const spec: ChordSpec = {
      symbol: `${rootName}${QUALITY_LABEL[quality] ?? quality}`,
      roman: '',
      root: rootName,
      quality,
      meter: { ...DEFAULT_METER },
      beats: 4,
      rhythm: DEFAULT_RHYTHM,
    };
    // 斜杠和弦（仅换根音类子模式，约半数出题，保持手位体系不受干扰）：
    // 中等档 = 同和弦内转位（低音取根音/三音/五音）；专家档 = 任意低音（跨和弦低音）
    if (this.isoSubmode !== 'sameRoot' && Math.random() < 0.5) {
      const offsets = QUALITY_RH[quality] ?? [];
      const chordTones = [0, offsets[1] ?? 7, offsets[2] ?? 7].map((o) => mod12(rootPc + o));
      let bassPc: number;
      if (this.state.difficultyTier === 'expert') {
        bassPc = Math.floor(Math.random() * 11);
        bassPc = bassPc >= rootPc ? bassPc + 1 : bassPc; // 避开根音自身（同低音无意义）
      } else {
        bassPc = chordTones[Math.floor(Math.random() * chordTones.length)];
      }
      if (bassPc !== rootPc) {
        const bassName = pcName(bassPc);
        spec.bass = bassName;
        spec.symbol += `/${bassName}`;
      }
    }
    const ch = resolveChord(spec, this.isoPrevRh, this.voicingRange());
    this.isoPrevRh = ch.rh;
    this.isoCurrentChord = ch;
    this.applyIsoTarget();
  }

  /**
   * 把指定和弦锁定为单和弦练习目标（一次性插入题）：切到同根音策略、固定根音渲染该和弦。
   * 进入前暂存原序列到 isoOneOff，练完一题后由 nextIsoQuestion 原样恢复，不污染用户配置；
   * 若该品质在当前难度池内则对齐轮换游标，品质行高亮直接取自当前和弦（不在池内则不高亮，诚实不标错）。
   * 供自由弹奏「巩固这个和弦」入口调用。
   */
  private lockIsoTarget(rootPc: number, quality: string): void {
    // 暂存当前单和弦序列：插入题只占一题，练完后原样恢复，不冲掉用户配好的策略 / 根音 / 手型
    this.isoOneOff = {
      submode: this.isoSubmode,
      qualityIdx: this.isoQualityIdx,
      rootPc: this.isoRootPc,
      rootCycle: [...this.isoRootCycle],
      rootCycleIdx: this.isoRootCycleIdx,
      variants: this.isoVariants,
      variantIdx: this.isoVariantIdx,
      variantLabel: this.isoVariantLabel,
      prevVariantNotes: this.isoPrevVariantNotes ? [...this.isoPrevVariantNotes] : null,
      prevRh: this.isoPrevRh ? [...this.isoPrevRh] : null,
      teachIdx: this.teachIdx,
    };
    this.isoSubmode = 'sameRoot';
    this.isoRootPc = mod12(rootPc);
    this.isoPrevRh = null;
    this.teachFingering = ''; // 插入题不沿用教学指型标签，恢复正常度数行
    const poolIdx = this.isoPool.indexOf(quality);
    if (poolIdx >= 0) this.isoQualityIdx = poolIdx;
    const rootName = pcName(this.isoRootPc);
    const spec: ChordSpec = {
      symbol: `${rootName}${QUALITY_LABEL[quality] ?? quality}`,
      roman: '',
      root: rootName,
      quality,
      meter: { ...DEFAULT_METER },
      beats: 4,
      rhythm: DEFAULT_RHYTHM,
    };
    const ch = resolveChord(spec, null, this.voicingRange());
    this.isoPrevRh = ch.rh;
    this.isoCurrentChord = ch;
    this.applyIsoTarget();
    this.syncIsoSelects();
  }

  /**
   * 指法 / 声部以 61 键为基准；更窄的控制器不改指法算法，只换一份音域档案。
   * 88 键完整覆盖基准音域，同样沿用 RANGE_61。
   */
  private voicingRange(): VoicingRange {
    switch (this.state.keyboardSize) {
      case 25:
        return RANGE_25;
      case 37:
        return RANGE_37;
      case 49:
        return RANGE_49;
      default:
        return RANGE_61;
    }
  }

  private currentIsoRootPc(): number {
    // 固定手型模式：根音由内部序列控制，但 UI 下拉同步展示
    return this.isoRootPc;
  }

  /** 单和弦提示行文案：意犹未尽模式的巩固次数来自用户设置（⑥ 巩固），教学态与手型扫描各有一套说明 */
  private syncIsoHint(): void {
    const el = $('iso-hint');
    const hintText = this.teachIdx >= 0
      ? t('mode.listen-first-then-play')
      : this.isoSubmode === 'variantScan'
        ? t('app.hold-steadily-clean-holds', String(this.isoStreakTarget))
        : t('app.hold-the-chord-steadily', String(this.isoStreakTarget));
    if (el.textContent !== hintText) {
      el.textContent = hintText;
    }
  }

  private applyIsoTarget(): void {
    this.cancelTimers();
    this.resetPenalty();
    this.setChordMood(null);
    $('iso-hint').classList.remove('hint-penalty');
    this.syncIsoHint();
    if (this.isoAutoAdvanceTimer) {
      clearTimeout(this.isoAutoAdvanceTimer);
      this.isoAutoAdvanceTimer = null;
    }
    this.pendingReleaseAdvance = false;
    this.passingBudget = PASSING_TONE_BUDGET_PER_CHORD;
    this.clearPassingCandidates();
    this.isoStreak = 0;
    this.isoGuessShown = false; // 新题重新计数「猜你喜欢」
    if (this.guessAction === 'progression') this.hideArpeggioGuess(); // 换题即收起去进行的提示
    this.updateIsoFeedback();
    // 手型变换：旧手型的目标键做淡出残影（250ms 渐隐），强化"同和弦不同形状"对比
    if (this.isoSubmode === 'variantScan' && this.isoPrevVariantNotes) {
      const fade = document.querySelectorAll('.key.t-rh, .key.t-lh');
      fade.forEach((el) => {
        el.classList.add('fade-out');
        setTimeout(() => el.classList.remove('fade-out'), 300);
      });
    }
    this.keyboard.clearAllMarks();
    this.errored.clear();
    // 兜底：任何路径（旧数据、未知品质、异常分支）导致无目标和弦时，
    // 回退到默认 Cmaj，绝不让首屏停留在空符号「—」
    let ch = this.isoCurrentChord;
    if (!ch) {
      const spec: ChordSpec = {
        symbol: 'C', roman: '', root: 'C', quality: 'maj',
        meter: { ...DEFAULT_METER }, beats: 4, rhythm: DEFAULT_RHYTHM,
      };
      ch = resolveChord(spec, null, this.voicingRange());
      this.isoCurrentChord = ch;
      this.isoRootPc = 0;
    }
    const target = this.currentTarget()!;
    this.updateVariantUi(target.rh);
    const fing = fingeringFor(ch);
    const showFingers = this.state.showFingering && !this.state.blindEarMode;
    if (this.state.blindEarMode) {
      // 盲听：隐藏键位提示，仅显示和弦代号，自动播放一遍示范音
      this.keyboard.setTarget(null, null);
      $('blind-hint').classList.remove('hidden');
    } else {
      this.keyboard.setTarget(
        target.lh,
        target.rh,
        showFingers ? fing.lh : undefined,
        showFingers ? fing.rh : undefined,
        showFingers ? fing.rhPositions : undefined
      );
      $('blind-hint').classList.add('hidden');
    }
    $('iso-symbol').textContent = target.symbol;
    // 教学态在度数行标注当前指型分组，让用户明确"这一组练的是同一种手型"
    $('iso-roman').textContent = this.teachFingering
      ? `${t('app.shape')}${this.teachFingering}`
      : `${t('app.intervals')}${ch.intervals.join(' - ')}`;
    this.renderNoteRow('iso-notes', target.lh, target.rh, showFingers ? fing : null, target.fallback);
    this.engine.setMeter(DEFAULT_METER);
    this.engine.setBeats(4);
    this.renderBeatDots(DEFAULT_METER);
    this.syncPreviewOctave();
    this.syncStrictForced();
    // 内容全部落位后才起动画：同一任务内接手，不会出现「先满不透明再淡入」的空档
    this.playChordSwap('iso-panel');
    // 快反应：新题上屏即起表（内部会判断策略 / 惩罚 / 教学 / 盲听 / 前台）
    this.armReactionClock();
  }

  /** 当前音号集是否全部落在键盘视图音域内（窄视图下和弦可能部分超出可弹范围） */
  private targetWithinView(all: number[]): boolean {
    const { low, high } = KEYBOARD_RANGES[this.state.keyboardSize];
    return all.every((m) => m >= low && m <= high);
  }

  /**
   * 强制宽松判定：和弦存在视图内弹不出的音号时，严格判定永远无法达成，
   * 自动切换宽松（比对音级与键数）并禁用用户开关
   */
  private syncStrictForced(): void {
    let forced = false;
    if (this.mode === 'isolated') {
      const t = this.currentTarget();
      forced = !!t && !this.targetWithinView([...t.all]);
    } else if (this.mode === 'progression') {
      // 用兜底后的目标判断：折叠已把音移进音域时无需强制宽松
      forced = this.chords.some((c) => {
        const t = this.makeTarget(
          c.lh, c.rh, c.spec.symbol, c.spec.roman,
          nameToPc(c.spec.root), c.spec.bass ? nameToPc(c.spec.bass) : null
        );
        return !this.targetWithinView([...t.all]);
      });
    }
    this.strictForcedLoose = forced;
    this.syncSettingItem('judge-mode');
    this.syncSettingItem('ornament-tolerance');
  }

  private strictForcedLoose = false;

  /** 教学指型标签：形状取自 fingeringFor，左右手文案走语言包，换把处自带 ↷ 标记 */
  private teachShapeLabel(ch: ResolvedChord): string {
    const shape = fingeringShape(fingeringFor(ch));
    return t('app.l-r', shape.lh, shape.rh);
  }

  /** 单声部内联单元格：C3(5) G3(1)（无指法时只给音名）；每音单独成节点以便惩罚态逐步着色 */
  private fingerCell(
    notes: number[],
    fingers: number[] | null,
    positions: number[] | null = null
  ): string {
    return notes
      .map((m, i) => {
        const name = midiToName(m);
        const f = fingers?.[i];
        // 换把处插入标记：同一把位内指号严格递增，跨把位才允许指号回落
        const shift =
          positions && i > 0 && positions[i] !== positions[i - 1]
            ? `<span class="nf-shift" data-tip="${t('app.shift-position')}">↷</span>`
            : '';
        return `${shift}<span class="nf-note" data-midi="${m}">${name}${f ? `<b>(${f})</b>` : ''}</span>`;
      })
      .join(' ');
  }

  /**
   * 浮岛辅助信息行：音名与指法合并为单行内联（C3(5) G3(1) · E4(1) B4(3) D5(5)），
   * 换把提示收入悬浮气泡，浮岛因此少一个纵向区块。
   */
  private renderNoteRow(
    id: string,
    lh: number[],
    rh: number[],
    fing: Fingering | null,
    fallback?: FallbackResult
  ): void {
    const el = $(id);
    const fbActive = !!fallback && fallback.kind !== 'none';
    const badge = fbActive
      ? `<span class="nf-fallback" data-tip="${t(FALLBACK_NOTE_KEY[fallback!.kind])}">${t('app.root-adaptation-enabled')}</span>`
      : '';
    el.innerHTML =
      `<span class="nf-lh">${this.fingerCell(lh, fing?.lh ?? null)}</span>` +
      `<span class="nf-sep">·</span>` +
      `<span class="nf-rh">${this.fingerCell(rh, fing?.rh ?? null, fing?.rhPositions ?? null)}</span>` +
      badge;
    const tips = [fing?.hintKey, fbActive ? FALLBACK_NOTE_KEY[fallback!.kind] : null].filter(Boolean) as string[];
    el.setAttribute('data-tip', tips.length ? tips.map((k) => t(k)).join(' · ') : t('app.notes-fingering-1-thumb'));
  }

  /** 意犹未尽模式的巩固目标：用户自定义（0-8，0 = 弹对即切），手型扫排列同样遵循该节奏 */
  private get isoStreakTarget(): number {
    return this.state.isoStreakTarget;
  }

  private updateIsoFeedback(): void {
    const panel = $('iso-feedback');
    if (this.mode !== 'isolated') {
      panel.classList.add('hidden');
      this.syncSuccessVisual();
      return;
    }
    const target = this.isoStreakTarget;
    const switching = this.isoSubmode === 'variantScan';
    $('iso-streak').textContent = String(this.isoStreak);
    $('iso-streak-target').textContent = String(target);
    panel.classList.toggle('hidden', this.isoStreak === 0);
    const text = panel.querySelector('.streak-text') as HTMLElement;
    // 意犹未尽：超过达标次数后继续按对，深绿跳动动画表示"超额巩固中"（0 = 弹对即切，无超额概念）
    text.classList.toggle('streak-bonus', target > 0 && this.isoStreak > target);
    const hint = panel.querySelector('.streak-hint') as HTMLElement;
    const nextHint = this.isoStreak >= target
      ? t('app.streak-release-keys')
      : switching
        ? t('app.auto-scan-next-voicing', target)
        : t('app.auto-advance-after-correct', target);
    if (hint.textContent !== nextHint) {
      // 提示文案长度变化会推挤同一行里的按钮与连对文字：用 FLIP 让它们滑到新位置，而不是瞬移。
      const siblings = [
        panel.querySelector('.streak-text'),
        $('iso-next-btn'),
        $('iso-stay-btn'),
      ].filter((el): el is HTMLElement => el instanceof HTMLElement);
      const visible = this.isoStreak > 0 && !panel.classList.contains('hidden');
      const before = new Map<HTMLElement, DOMRect>();
      if (visible) {
        for (const el of siblings) {
          for (const anim of el.getAnimations()) {
            if (anim.id === 'iso-feedback-shift') anim.cancel();
          }
          before.set(el, el.getBoundingClientRect());
        }
      }
      hint.textContent = nextHint;
      if (before.size > 0 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        for (const el of siblings) {
          const prev = before.get(el);
          if (!prev) continue;
          const now = el.getBoundingClientRect();
          const dx = prev.left - now.left;
          const dy = prev.top - now.top;
          if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
          el.animate(
            [{ translate: `${dx}px ${dy}px` }, { translate: '0px 0px' }],
            { duration: 280, easing: 'cubic-bezier(0.32, 0.72, 0, 1)', id: 'iso-feedback-shift' },
          );
        }
      }
    }
    this.syncSuccessVisual();
  }

  private nextIsoQuestion(): void {
    if (this.isoAutoAdvanceTimer) {
      clearTimeout(this.isoAutoAdvanceTimer);
      this.isoAutoAdvanceTimer = null;
    }
    this.keyboard.setSuccess(false);
    // 刚练完「巩固这个和弦」插入题：原样恢复进入前的单和弦序列，再继续下一题
    if (this.isoOneOff) {
      const s = this.isoOneOff;
      this.isoSubmode = s.submode;
      this.isoQualityIdx = s.qualityIdx;
      this.isoRootPc = s.rootPc;
      this.isoRootCycle = [...s.rootCycle];
      this.isoRootCycleIdx = s.rootCycleIdx;
      this.isoVariants = s.variants;
      this.isoVariantIdx = s.variantIdx;
      this.isoVariantLabel = s.variantLabel;
      this.isoPrevVariantNotes = s.prevVariantNotes ? [...s.prevVariantNotes] : null;
      this.isoPrevRh = s.prevRh ? [...s.prevRh] : null;
      this.teachIdx = s.teachIdx;
      this.isoOneOff = null;
      this.syncIsoSelects();
      this.setNewIsoQuestion();
      return;
    }
    if (this.teachIdx >= 0 && this.state.difficultyTier === 'beginner') {
      // 每完成一题推进教学游标；一轮走完时提示升档，但不自动改档（尊重用户选择）
      const roundCompleted = this.teachIdx === TEACHING_TOTAL_STEPS - 1;
      this.teachIdx = (this.teachIdx + 1) % TEACHING_TOTAL_STEPS;
      this.syncIsoSelects();
      this.setNewIsoQuestion();
      if (roundCompleted) {
        this.showCycleCompleteHint(
          t('pod.round-finished-tip')
        );
      }
      return;
    }
    if (this.isoSubmode === 'variantScan') {
      // 手型变换：扫完当前和弦所有手型才推进到下一个色彩，根音保持不变
      if (this.isoVariants && this.isoVariantIdx < this.isoVariants.length - 1) {
        this.isoVariantIdx++;
      } else {
        this.isoVariantIdx = 0;
        this.nextIsoQuality();
      }
    } else if (this.isoSubmode === 'sameRoot') {
      this.nextIsoQuality();
    } else if (this.isoSubmode === 'fixedQuality') {
      // 同色彩换根音：每个根音把选中族（品质）依次弹一遍，走完才换下一个根音。
      // 单选族时池里只有一个品质，退化为原来的「一音一题」；多选族形成明暗/结构对比。
      if (this.isoQualityIdx + 1 < this.isoPool.length) {
        this.isoQualityIdx++;
      } else {
        this.isoQualityIdx = 0;
        this.nextIsoRoot();
        this.isoRootSteps++;
      }
    } else {
      // 换根音·随机：每题随机品质，根音按 cycle 覆盖十二调，避免随机重复导致色彩漏扫
      this.nextIsoRoot();
      this.isoRootSteps++;
    }
    this.syncIsoSelects();
    this.setNewIsoQuestion();
  }

  /**
   * 同步两层控制台：策略胶囊高亮 + 层级范围（池 ⊃ 色彩族 ⊃ 品质 / 根音 / 推进）。
   * 层级联动：策略决定哪些范围维度生效；色彩族决定品质子列表；
   * 换根音策略下根音退为只读进度（显示当前扫到的调），同根音/手型策略下可选起点。
   */
  private syncIsoSelects(): void {
    const submode = this.isoSubmode;
    // 序列层完全由系统主导：品质在所有策略下都按池序轮换，仅同根音/手型策略的根音
    // 可由用户指定起点。控件一律禁用，避免出现点了没反应的假选项；
    // 用户对色彩的自主权收敛在 ② 色彩族（范围层），而非逐题点选（序列层）。
    const rootChangeable = submode === 'sameRoot' || submode === 'variantScan';
    const usesCycle = submode === 'fixedQuality' || submode === 'fixedShape';
    // 教学态由序列主导品质，色彩族选择无效，控件置灰避免"点了没反应"
    const inTeaching = this.teachIdx >= 0 && this.state.difficultyTier === 'beginner';
    const usesFamily = !inTeaching && (
      submode === 'fixedQuality' || submode === 'sameRoot' || submode === 'fixedShape'
    );

    // 第一层：策略胶囊；新手教学态只允许当前同根音策略，其余禁用
    document.querySelectorAll<HTMLButtonElement>('#iso-strategy .strategy-chip').forEach((el) => {
      el.classList.toggle('on', el.dataset.submode === submode);
      el.disabled = inTeaching && el.dataset.submode !== 'sameRoot';
    });

    // ① 难度池
    document.querySelectorAll('#iso-tier-chips .range-chip').forEach((el) => {
      el.classList.toggle('on', (el as HTMLElement).dataset.tier === this.state.difficultyTier);
    });

    // ② 色彩族：颜色编码由 CSS 类承担；多选只切 on，不新增角标，保持视觉噪音低
    document.querySelectorAll('#iso-family-chips .family-chip').forEach((el) => {
      el.classList.toggle(
        'on',
        this.state.isoColorFamilies.includes((el as HTMLElement).dataset.family as ColorFilterId)
      );
    });
    const familyTier = document.querySelector('#iso-family-chips')?.closest('.range-tier');
    familyTier?.classList.toggle('dim', !usesFamily);

    // ③ 品质：按 选中族 ∩ 池 生成；每个品质继承自己所属族的颜色
    const qualityRow = $('iso-quality-chips');
    if (qualityRow) {
      qualityRow.innerHTML = '';
      const currentQuality =
        this.isoCurrentChord?.spec.quality ??
        this.isoPool[this.isoQualityIdx % Math.max(1, this.isoPool.length)];
      const qualities = this.isoPool;
      for (const q of qualities) {
        const b = document.createElement('button');
        b.type = 'button';
        const fam = familyOfQuality(q);
        // 带上族类：主色 / 霓虹光晕 / 激活态文字色三件套由 CSS 的 .fam-* 统一提供
        b.className = 'quality-chip' + (fam ? ` fam-${fam}` : '') + (q === currentQuality ? ' on' : '');
        b.textContent = q;
        b.disabled = true;
        setI18nAttr(
          b,
          'data-tip',
          q === currentQuality ? 'app.current-quality-auto-advances' : 'app.auto-cycles-through'
        );
        qualityRow.appendChild(b);
      }
    }
    document.querySelector('#iso-quality-tier')?.classList.toggle('dim', !usesFamily);
    // 明确告知品质由系统主导轮换，用户的色彩自主权收敛在 ② 色彩族
    $('iso-quality-note').textContent = t(
      submode === 'sameRoot'
        ? 'app.auto-cycles-through-2'
        : submode === 'fixedQuality'
          ? this.state.isoColorFamilies.length > 1 && !this.state.isoColorFamilies.includes('all')
            ? 'app.play-every-selected-colour'
            : 'app.quality-changes-after-all'
          : submode === 'fixedShape'
            ? 'app.quality-is-randomized-each'
            : 'app.quality-fixed'
    );

    // ④ 根音格：同根音/手型可选起点；换根音策略下只读显示当前进度 X/12
    const rootRow = $('iso-root-chips');
    if (rootRow) {
      rootRow.innerHTML = '';
      for (let pc = 0; pc < 12; pc++) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'root-chip' + (pc === this.isoRootPc ? ' on' : '') + (rootChangeable ? '' : ' readonly');
        b.textContent = pcName(pc);
        b.disabled = !rootChangeable || this.inTeaching;
        setI18nAttr(b, 'data-tip', rootChangeable ? 'app.click-to-set-as' : 'app.auto-advanced-by');
        if (rootChangeable) {
          b.addEventListener('click', () => {
            this.isoRootPc = pc;
            this.isoPrevRh = null;
            this.syncIsoSelects();
            this.setNewIsoQuestion(true);
          });
        }
        rootRow.appendChild(b);
      }
    }
    const rootNote = $('iso-root-note');
    if (rootNote) {
      rootNote.textContent = rootChangeable
        ? t('mode.pick-a-starting-root')
        : t('app.now-12-auto-advance', String(this.isoRootPc + 1));
    }

    // ⑤ 推进方式：仅换根音策略生效
    document.querySelectorAll('#iso-cycle-chips .range-chip').forEach((el) => {
      el.classList.toggle('on', (el as HTMLElement).dataset.cycle === this.isoCycle);
    });
    document.querySelector('#iso-cycle-tier')?.classList.toggle('dim', !usesCycle);

    // 范围摘要（浮层内 + 顶栏触发条同步）
    const tierLabel = t(
      this.state.difficultyTier === 'beginner'
        ? 'mode.beginner'
        : this.state.difficultyTier === 'expert'
          ? 'mode.expert'
          : 'mode.intermediate'
    );
    const familyLabel = this.state.isoColorFamilies.includes('all')
      ? t('mode.all')
      : this.state.isoColorFamilies
          .map((id) => (COLOR_FAMILY_KEY[id] ? t(COLOR_FAMILY_KEY[id]) : t('mode.all')))
          .join(' / ');
    $('iso-range-summary').textContent = `${tierLabel} · ${familyLabel}`;
    const strategyLabel = t(
      submode === 'sameRoot'
        ? 'mode.pin-the-root-swap'
        : submode === 'fixedQuality'
          ? 'mode.hold-the-colour-walk'
          : submode === 'fixedShape'
            ? 'mode.random-draw-quick-reply'
            : 'mode.one-chord-new-shapes'
    );
    const innerFrames = captureInnerOptionFrames();
    $('iso-console-summary').textContent = `${strategyLabel} · ${tierLabel}`;
    this.syncStreakStepper();
    playLayoutFrames(innerFrames);
    this.schedulePodShellHeightSync();
  }

  /** 教学态：和弦类型/难度/策略等点选不得改变指型分组顺序 */
  private get inTeaching(): boolean {
    return this.teachIdx >= 0 && this.state.difficultyTier === 'beginner';
  }

  /** 意犹未尽模式的巩固次数步进器：label 显示当前值，说明随值更新到 tooltip */
  private syncStreakStepper(): void {
    const target = this.state.isoStreakTarget;
    $('iso-streak-label').textContent = t('app.text-4', String(target));
    $('iso-streak-stepper').setAttribute(
      'data-tip',
      target === 0 ? t('app.instant-advance') : t('app.holds-to-advance', String(target))
    );
  }

  /** 开合单和弦统一控制台浮层（统一走浮层控制器，保证外部点击 / Esc / 互斥一致） */
  private toggleIsoConsole(open?: boolean): void {
    const pop = $('iso-console-pop');
    if (open === undefined) this.popovers.toggle(pop);
    else if (open) this.popovers.open(pop);
    else this.popovers.close(pop);
  }

  /**
   * 色彩族展示色：从 CSS 根变量 --fam-* 读取，避免与 .fam-* 胶囊色两处硬编码漂移。
   * 色值的乐理—色彩心理学推导见 chordCatalog.ts 顶部注释；'all' 借用挂留/开放族色表示不偏向任何族。
   */
  private familyColor(family: ColorFilterId): string {
    const key = family === 'all' ? 'sus' : family;
    return `var(--fam-${key})`;
  }

  /**
   * 进行页环境光：把当前和弦的色彩族主色写进 --prog-aura-family，
   * 让背景径向光晕随和声色彩变化。透明度取 12%~18%，按族色的明度微调，
   * 避免亮金黄把背景冲淡。切换和弦时 CSS 侧有 300ms 过渡。
   * quality 省略时取当前进度上的和弦；演示聚焦时显式传入，避免改动进度索引。
   */
  private syncProgAura(quality?: string): void {
    const q = quality ?? this.chords[this.chordIdx]?.spec.quality;
    const fam = q ? familyOfQuality(q) : undefined;
    const stage = document.getElementById('stage');
    if (!stage) return;
    if (!fam) {
      stage.style.removeProperty('--prog-aura-family');
      return;
    }
    stage.style.setProperty('--prog-aura-family', `var(--fam-${fam})`);
    // 亮色族（金黄 / 鲜绿）压低一点，深色族（电紫 / 莓红）抬高一点，保持画面层次
    const alpha = fam === 'major' || fam === 'sus' ? 12 : fam === 'minor' ? 16 : 18;
    stage.style.setProperty('--prog-aura-alpha', `${alpha}%`);
  }

  /** 手型变换 UI：琥珀类型胶囊 + 扫型进度点 + 最小迁移提示 */
  private updateVariantUi(newRh: number[]): void {
    const badge = $('iso-variant');
    const dots = $('variant-dots');
    const move = $('iso-move');
    if (this.isoSubmode !== 'variantScan' || !this.isoVariants) {
      badge.classList.add('hidden');
      dots.classList.add('hidden');
      move.classList.add('hidden');
      return;
    }
    badge.textContent = this.isoVariantLabel ? t(this.isoVariantLabel) : '';
    badge.classList.remove('hidden');
    dots.classList.remove('hidden');
    dots.innerHTML = '';
    this.isoVariants.forEach((v, i) => {
      const d = document.createElement('span');
      d.className = 'v-dot' + (i === this.isoVariantIdx ? ' on' : '');
      d.title = t(v.labelKey);
      dots.appendChild(d);
    });
    // 最小迁移提示：与上一手型逐位比较，统计需要移动的键数
    const prev = this.isoPrevVariantNotes;
    if (prev) {
      const a = [...prev].sort((x, y) => x - y);
      const b = [...newRh].sort((x, y) => x - y);
      const moved = b.filter((n, i) => a[i] !== n).length;
      if (moved > 0) {
        this.lastVariantMoved = moved;
        move.textContent = t('app.voicing-shift-keys', moved);
        move.classList.remove('hidden');
      } else {
        move.classList.add('hidden');
      }
    } else {
      move.classList.add('hidden');
    }
    this.isoPrevVariantNotes = [...newRh];
  }

  // ---------- 进行循环模式 ----------

  private setProgression(p: Progression, startIndex = 0, silent = false): void {
    if (this.previewing) this.stopProgressionPreview(); // 换曲终止演示
    this.progression = p;
    // 单一事实源：下拉框必须与实际加载的进行同步，否则从「猜」跳转会出现「下拉是 A、内容是 B」
    const sel = $('library-select') as HTMLSelectElement | null;
    if (sel && [...sel.options].some((o) => o.value === p.id)) sel.value = p.id;
    if (this.state.lastProgressionId !== p.id) {
      this.state.lastProgressionId = p.id; // 记忆选曲：恢复进行模式界面时一并还原
      this.persist();
    }
    this.editorView.updateLibrarySelectTip();
    // 「猜」入口可指定从匹配的和弦那一拍开始，而不是每次从头弹
    this.chordIdx = Math.min(Math.max(0, startIndex), Math.max(0, p.chords.length - 1));
    this.cleanCycles = 0;
    this.cycleDirty = false;
    this.wrongNotesCounted.clear();
    this.chords = [];
    let prevRh: number[] | null = null;
    for (const spec of p.chords) {
      const ch = resolveChord(spec, prevRh, this.voicingRange());
      this.chords.push(ch);
      prevRh = ch.rh;
    }
    // 全局速度优先：换曲不改变当前 BPM，仅提示该曲的推荐/上次速度
    this.buildChips();
    this.applyProgTarget();
    // 从「猜」跳转时静默：避免用系统口吻打断，改由过渡文案说明去处
    // 切换胶囊只留最有决策价值的两项：推荐 BPM + 当前是否正按推荐播放。
    // 「是否按推荐」直接比对当前全局 BPM 与该曲推荐值——换曲不改 BPM，
    // 这才是用户此刻真实听到的速度；上次练习记忆值不再占据胶囊篇幅。
    if (!silent) {
      const atRecommended = this.state.bpm === p.defaultBpm;
      this.showToast(
        atRecommended ? 'app.now-will-play' : 'app.not-at-recommended-bpm',
        p.defaultBpm
      );
    }
  }

  /**
   * 统一 BPM 设置入口：同步引擎与 UI、持久化；
   * 进行模式下同时写入该曲的速度记忆（换曲/重启后自动恢复）。
   * 用户手动改速度时暂停节拍，需重新点 ▶ 才继续——避免速度已变而节拍仍按旧拍网格走。
   * 自动提速（autoRamp）传 fromUser=false，不打断当前节拍。
   */
  private setBpmValue(v: number, fromUser = true): void {
    const next = clampBpm(v);
    if (next === this.state.bpm) return;
    this.state.bpm = next;
    this.engine.setBpm(this.state.bpm);
    this.keyboard.setTempo(this.state.bpm); // 先按顶栏 BPM 写；跟弹绑节拍时 syncTempo 会再按 activeBpm 覆盖
    this.followView?.syncTempo();
    this.updateBpmUi();
    if (this.mode === 'progression' && this.progression) {
      this.state.bpmMemory[this.progression.id] = this.state.bpm;
    }
    this.persist();
    if (fromUser && this.state.metronomeEnabled) {
      this.setMetronome(false);
      this.showToast('app.tempo-changed-beat-paused');
    }
  }

  private buildChips(): void {
    const box = $('chips');
    box.innerHTML = '';
    this.chipIndexFor = [];
    if (!this.progression) {
      this.tapeRows = [];
      this.renderProgTape();
      this.syncChipsShiftNote();
      return;
    }
    const shift = this.state.transposeSemitones;
    // 先算好每个分段的显示身份，再把相邻相同和弦折叠成一个胶囊：
    // 底层分段、拍子与逐段判定都不动，只把重复出现合并为一个视觉单位
    const displayItems = this.progression.chords.map((c) => {
      const fam = familyOfQuality(c.quality) ?? '';
      const shiftedSymbol = shift === 0 ? c.symbol : this.transposeSymbol(c.symbol, shift);
      const hasRoman = !!c.roman;
      // 级数可能带教学注释（如「Imaj7（由 V7sus4 解决）」），紧凑显示只取级数本身，
      // 完整注释留在悬停提示里
      const roman = hasRoman ? c.roman.replace(/[（(].*?[）)]/g, '').trim() : '';
      let label: string;
      if (hasRoman) {
        // 根音也要跟移调一致：大字显示的是移调后的真实发声和弦
        const shiftedRoot = shift === 0 ? c.root : pcName(mod12(nameToPc(c.root) + shift));
        label = `${shiftedRoot} ${romanText(roman)}`;
      } else {
        // 自建 / 导入的进行可能没有级数，此时回退显示完整字母
        label = shiftedSymbol;
      }
      return {
        label,
        // 磁带行与胶囊同源：一行一只和弦，级数在上、字母在下
        symbol: shiftedSymbol,
        roman: hasRoman ? romanText(roman) : '',
        fam,
        beats: c.beats,
        dynLevel: c.dynamics?.level ?? null,
        transposed: shift !== 0,
        // 悬停提示给出完整级数（含教学注释）与移调后的完整字母
        tip: hasRoman ? `${c.roman} · ${shiftedSymbol}` : shiftedSymbol,
      };
    });
    const { groups, indexToGroup } = collapseAdjacent(displayItems, (d) => `${d.label}|${d.fam}`);
    this.chipIndexFor = indexToGroup;
    const baseDyn = this.progression.dynamics?.base ?? 'mf';
    groups.forEach((group) => {
      const first = group.items[0];
      const chip = document.createElement('span');
      // 给每个 chip 标注所属色彩族：当前和弦高亮时直接用族色，强化和声色彩的视觉语义
      chip.className = 'chip' + (first.fam ? ` fam-${first.fam}` : '') + (first.transposed ? ' transposed' : '');
      chip.textContent = first.label;
      const beats = group.items.reduce((sum, d) => sum + d.beats, 0);
      // 合并胶囊的悬停提示补上合计拍数；若组内分段力度不同，并列展示真实力度记号
      const levels = [...new Set(group.items.map((d) => d.dynLevel ?? baseDyn))];
      const dynText = levels.length > 1 ? ` · ${levels.join(' / ')}` : '';
      chip.setAttribute('data-tip', group.items.length > 1 && beats > 0
        ? `${first.tip} · ${beats} ${t('editor.beats')}${dynText}`
        : first.tip);
      chip.addEventListener('click', () => {
        this.chordIdx = group.firstIndex;
        this.applyProgTarget();
      });
      box.appendChild(chip);
    });
    // 磁带行：与胶囊同一份显示组（相邻同和弦合并后），带子上不会出现重复的同一只和弦
    this.tapeRows = groups.map((group) => {
      const first = group.items[0];
      return {
        symbol: first.symbol,
        roman: first.roman,
        fam: first.fam,
        tip: first.tip,
        firstIndex: group.firstIndex,
      };
    });
    this.renderProgTape();
    this.syncChipsShiftNote();
  }

  /** 环形找下一个显示组不同的和弦；整首都是同一和弦时回退到下一分段 */
  private nextDistinctChordIndex(i: number): number {
    const group = this.chipIndexFor[i];
    const count = this.chords.length;
    for (let step = 1; step <= count; step++) {
      const j = (i + step) % count;
      if (this.chipIndexFor[j] !== group) return j;
    }
    return (i + 1) % count;
  }

  /** 移调说明：轮盘上的符号与实际发声一致，用琥珀点提示当前正在移调 */
  private syncChipsShiftNote(): void {
    const el = $('chips-shift-note');
    const shift = this.state.transposeSemitones;
    el.classList.toggle('hidden', shift === 0);
    if (shift !== 0) {
      el.textContent = t('app.transpose-wheel-shows-sounding', shift > 0 ? `+${shift}` : String(shift));
    }
  }

  private applyProgTarget(): void {
    this.cancelTimers();
    this.resetPenalty();
    this.setChordMood(null);
    this.syncProgAura(); // 环境光跟随当前和弦的族色
    this.cancelProgFinishing(); // 新和弦生效：收起命中绿光与切换预告，并退出意犹未尽收尾态
    this.passingBudget = PASSING_TONE_BUDGET_PER_CHORD;
    this.clearPassingCandidates();
    // 新和弦恢复常态门槛：弹对 1 次即流转；弹错才进入 3 连对重练，达标后同样进入意犹未尽收尾
    this.progStreak = 0;
    this.progStreakRequired = 1;
    $('prog-hint').classList.remove('hint-penalty');
    this.updateProgStreakHint();
    this.keyboard.clearAllMarks();
    this.errored.clear();
    this.keyboard.setSuccess(false);
    const ch = this.chords[this.chordIdx];
    if (!ch) return;
    const target = this.currentTarget()!;
    const fing = fingeringFor(ch);
    const show = this.state.showFingering;
    this.keyboard.setTarget(
      target.lh,
      target.rh,
      show ? fing.lh : undefined,
      show ? fing.rh : undefined,
      show ? fing.rhPositions : undefined
    );
    const progFb = target.fallback;
    const progTips = [fing.hintKey, progFb.kind !== 'none' ? FALLBACK_NOTE_KEY[progFb.kind] : null].filter(Boolean) as string[];
    $('prog-notes').setAttribute(
      'data-tip',
      progTips.length ? progTips.map((k) => t(k)).join(' · ') : t('app.notes-fingering-1-thumb')
    );
    // 当前和弦的大字与级数由磁带承担（moveProgTape 按显示组滚到对应一格），
    // 这里不再写 #prog-symbol：带的每一行在 buildChips 时就已经写好文本与提示
    this.syncProgDynamics();
    // 音名与指法合并为单行内联，减少浮岛纵向区块
    const fbBadge = progFb.kind !== 'none'
      ? `<span class="nf-fallback" data-tip="${t(FALLBACK_NOTE_KEY[progFb.kind])}">${t('app.root-adaptation-enabled')}</span>`
      : '';
    $('prog-lh').innerHTML = this.fingerCell(target.lh, show ? fing.lh : null);
    $('prog-rh').innerHTML =
      this.fingerCell(target.rh, show ? fing.rh : null, show ? fing.rhPositions : null) + fbBadge;
    // 下一和弦不再是单独一张卡片：带子下面那一格就是它，
    // 起来与否由 setProgNextReady 控制（命中空档期点亮下一格）
    // 新和弦生效：常态不铺虚线，只在弹对空档 / 节拍器最后一拍由 syncProgNextPreview 铺
    this.syncProgNextPreview();

    const chipBox = $('chips');
    const activeGroup = this.chipIndexFor[this.chordIdx] ?? 0;
    // 带子滚一格：这是整个切换动作的主体位移，和轮盘高亮、环境光在同一帧落定
    this.moveProgTape(activeGroup);
    chipBox.querySelectorAll('.chip').forEach((el, k) => {
      el.classList.toggle('current', k === activeGroup);
      el.classList.toggle('done', k < activeGroup);
    });
    // 跑马灯是居中的换行布局：当前胶囊的高亮本身就是「现在」，不需要再动滚动位置。
    this.engine.setMeter(ch.spec.meter);
    this.engine.setBeats(ch.spec.beats);
    this.engine.resetChordPhase();
    this.renderBeatDots(ch.spec.meter);
    this.syncPreviewOctave();
    this.syncStrictForced();
    // 所有字段（大字 / 力度 / 左右手音名 / 下一和弦 / 轮盘高亮）都写完之后再动：
    // 动画不再抢在内容前面，也就不会出现「动画已过半、内容还是上一个和弦」的半成品状态
    this.playChordSwap('prog-panel', this.chordSwapDir(this.chordIdx));
  }

  /** 刷新指定分段的力度记号 / 情感 / 轮廓显示（练习与演示共用，按真实分段取值） */
  private syncProgDynamics(index = this.chordIdx): void {
    const ch = this.chords[index];
    if (!ch) {
      $('prog-dynamics').classList.add('hidden');
      return;
    }
    const dyn = ch.spec.dynamics;
    const dynLevel = dyn?.level ?? this.progression?.dynamics?.base ?? 'mf';
    const dynMood = this.progression?.dynamics?.mood;
    const dynContour = this.progression?.dynamics?.contour;
    const dynBox = $('prog-dynamics');
    dynBox.classList.toggle('hidden', !dyn && !dynMood);
    // 只写 pp 两个字母会被误读成半截文字；带上力度名，让这一行自解释。
    // 这三处都是空 span 起步（无 firstChild），必须用 textContent 直写；
    // setI18nText 只在已有文本节点时生效，这里用它反而会把描述清空。
    $('prog-dyn-level').textContent = t('app.dynamics-2', `${dynLevel} ${t(DYNAMICS_LEVEL_KEY[dynLevel])}`);
    $('prog-dyn-level').setAttribute('data-tip', t('app.dynamics', `${dynLevel} ${t(DYNAMICS_LEVEL_KEY[dynLevel])}`));
    $('prog-dyn-mood').textContent = dynMood ? t(DYNAMICS_MOOD_KEY[dynMood]) : '';
    $('prog-dyn-contour').textContent = dynContour ? t(DYNAMICS_CONTOUR_KEY[dynContour]) : '';
  }

  private nextChord(): void {
    if (!this.progression || this.chords.length === 0) return;
    this.keyboard.setSuccess(false);
    const last = this.chordIdx === this.chords.length - 1;
    if (last) {
      // 完成一遍循环：无错误循环计入渐进加速
      if (!this.cycleDirty) {
        this.cleanCycles++;
        if (this.state.autoRampBpm && this.cleanCycles % 4 === 0 && this.state.bpm < BPM_LIMIT.MAX) {
          this.setBpmValue(this.state.bpm + 2, false); // 自动提速不打断当前节拍
        }
      }
      this.cycleDirty = false;
    }
    this.wrongNotesCounted.clear();
    this.chordIdx = (this.chordIdx + 1) % this.chords.length;
    // 宽限期：用户手上还按着上一个和弦的键，这段时间内不把残音判成弹错
    this.progSwitchGraceUntil = performance.now() + Trainer.PROG_SWITCH_GRACE_MS;
    this.applyProgTarget();
    if (last) {
      this.showCycleCompleteHint(
        t('app.one-round-down-try')
      );
    }
  }

  // ---------- 学谱模式（L1 单音识谱） ----------

  /** 识谱默认提示：小节重复开启时说明锁定与切换规则，否则按节奏读谱档位给提示 */
  private scoreDefaultHint(): string {
    const target = this.state.scoreMeasureRepeatTarget;
    if (target > 0) {
      return this.state.scoreMeasureLenient
        ? t('app.measure-repeat-forgiving-replay',
            String(target)
          )
        : t('app.measure-repeat-error-free',
            String(target)
          );
    }
    return this.scoreTimingMode
      ? t('app.rhythm-reading-hold-each')
      : t('score.read-and-play-pressing');
  }

  /** 同步节奏读谱开关文案与提示 */
  private syncScoreTimingToggle(): void {
    this.syncSettingItem('score-timing-toggle');
    $('score-beat-hint').classList.toggle('hidden', !this.scoreTimingMode);
    $('score-hint').textContent = this.scoreDefaultHint();
    this.scoreNoteOnIdx = -1;
    this.scoreView?.stopFill();
  }

  /** 两处配置（顶栏浮层 + 识谱主界面内联）共用同一份 schema，单项同步要一起发 */
  private syncSettingItem(id: string): void {
    this.settingsPanel?.syncItem(id);
    this.scoreSettings?.syncItem(id);
  }

  /** 全量同步两处配置面板 */
  private syncAllSettings(): void {
    this.settingsPanel?.syncAll();
    this.scoreSettings?.syncAll();
  }

  /** 配置页开关：同时更新运行时模式、文案与持久化偏好 */
  private setScoreTiming(enabled: boolean): void {
    this.state.scoreTimingEnabled = enabled;
    this.scoreTimingMode = enabled;
    this.syncScoreTimingToggle();
    this.persist();
  }

  /** 内置示例曲名按语言包显示；导入的谱面保留原曲名 */
  private scoreTitle(title: string): string {
    if (title === '示例1') return t('app.example1');
    if (title === '示例2') return t('app.example2');
    return title;
  }

  /** 加载谱例并重置进度 */
  private loadScoreExercise(ex: ScoreExercise): void {
    this.scoreExercise = ex;
    this.scoreIndex = 0;
    this.scorePassed.clear();
    this.scoreRepeatCount = 0;
    this.scoreMeasureDirty = false;
    this.scoreErrorIndex = -1;
    this.scoreNoteOnIdx = -1;
    window.clearTimeout(this.scoreRollbackTimer);
    this.scoreRollingBack = false;
    this.scoreOverdueMarked = false;
    if (!this.scoreView) {
      this.scoreView = new ScoreView($('score-sheet'));
    }
    this.scoreView.setExercise(ex);
    this.updateScoreUI();
    setI18nText($('score-title'), this.scoreTitle(ex.title));
    $('score-hint').textContent = this.scoreDefaultHint();
  }

  /** 重置当前谱例进度 */
  private resetScoreProgress(): void {
    if (!this.scoreExercise) return;
    this.scoreIndex = 0;
    this.scorePassed.clear();
    this.scoreRepeatCount = 0;
    this.scoreMeasureDirty = false;
    this.scoreErrorIndex = -1;
    this.scoreNoteOnIdx = -1;
    window.clearTimeout(this.scoreRollbackTimer);
    this.scoreRollingBack = false;
    this.scoreOverdueMarked = false;
    this.scoreView?.stopFill();
    this.updateScoreUI();
    $('score-hint').textContent = this.scoreDefaultHint();
  }

  /** 前后翻题：只移动高亮索引，不改变已弹对记录；小节检测下禁止手动向前跨出未达标小节 */
  private stepScore(delta: number): void {
    if (!this.scoreExercise) return;
    const playable = this.scoreExercise.notes.map((n, i) => ({ n, i })).filter((x) => !x.n.rest);
    const pos = playable.findIndex((x) => x.i === this.scoreIndex);
    const nextPos = Math.min(playable.length - 1, Math.max(0, (pos < 0 ? 0 : pos) + delta));
    const nextIndex = playable[nextPos]?.i ?? 0;

    if (delta > 0 && this.state.scoreMeasureRepeatTarget > 0) {
      const curMeasure = this.scoreMeasureOf(this.scoreIndex);
      if (this.scoreMeasureOf(nextIndex) > curMeasure) {
        $('score-hint').textContent = this.state.scoreMeasureLenient
          ? t('app.advance-locked-until')
          : t('app.advance-locked-until-2');
        return;
      }
    }

    this.scoreRepeatCount = 0; // 手动翻题后重新累计小节遍数
    this.scoreMeasureDirty = false;
    this.scoreIndex = nextIndex;
    this.updateScoreUI();
  }

  /** 弹错提示：小节重复的严格/容错两档，其余模式走原本的具体反馈 */
  private scoreWrongHint(fallback: string): string {
    if (this.state.scoreMeasureRepeatTarget <= 0) return fallback;
    return this.state.scoreMeasureLenient
      ? t('app.wrong-note-play')
      : t('app.mistake-in-this-measure');
  }

  /** 当前待弹音符的 MIDI（跳过休止符） */
  private scoreTargetMidi(): number | null {
    if (!this.scoreExercise) return null;
    const notes = this.scoreExercise.notes;
    for (let i = this.scoreIndex; i < notes.length; i++) {
      if (!notes[i].rest) return notes[i].midi;
    }
    return null;
  }

  /**
   * 弹错回滚：视口平滑拉回出错音符并停住；回滚期间不再接受新判定。
   * 小节重复开启且未启用容错时，本遍作废并把回滚目标改为本节开头——整节必须从零错误重来；
   * 容错模式下只回到出错音符，重弹对即可继续往下走。
   * 连续弹错时重置计时器，只有一段完整回滚结束后才恢复正常判定。
   */
  private beginScoreRollback(index: number): void {
    const strictMeasure = this.state.scoreMeasureRepeatTarget > 0
      && !this.state.scoreMeasureLenient
      && this.scoreExercise;
    const target = strictMeasure ? this.scoreMeasureFirstPlayable(index) : index;
    this.scoreView?.rollbackTo(target);
    this.scoreRollingBack = true;
    window.clearTimeout(this.scoreRollbackTimer);
    this.scoreRollbackTimer = window.setTimeout(() => {
      this.scoreRollingBack = false;
    }, 420);
  }

  /** 小节检测：把索引所在小节的第一个可弹音符索引取出（跳过前导休止符） */
  private scoreMeasureFirstPlayable(index: number): number {
    const ex = this.scoreExercise!;
    const measure = this.scoreMeasureOf(index);
    const { start, end } = this.scoreMeasureRange(measure);
    let first = start;
    while (first <= end && ex.notes[first].rest) first++;
    return first <= end ? first : index;
  }

  /** 小节重复：整节作废重来——清掉本小节的通过标记、回到开头、重置本遍错误态；容错模式跳过 */
  private invalidateScoreMeasure(index: number): void {
    if (this.state.scoreMeasureRepeatTarget <= 0 || this.state.scoreMeasureLenient || !this.scoreExercise) return;
    this.scoreMeasureDirty = true;
    const measure = this.scoreMeasureOf(index);
    const { start, end } = this.scoreMeasureRange(measure);
    for (let i = start; i <= end; i++) this.scorePassed.delete(i);
    this.scoreIndex = this.scoreMeasureFirstPlayable(index);
    // 作废时清掉按住判定现场，避免松手回调拿旧音符再做一次判定
    this.scoreNoteOnIdx = -1;
    this.scoreOverdueMarked = false;
    this.updateScoreUI();
  }

  /** 识谱练习逐音判定：命中当前目标则前进，否则闪红。任意八度均可（L1 只判音级）。 */
  private checkScoreNote(midi: number): void {
    if (!this.scoreExercise || this.mode !== 'score') return;
    // 回滚进行中：吞掉新输入，避免连续弹错让视口在多个音符间来回抖动
    if (this.scoreRollingBack) return;
    const target = this.scoreTargetMidi();
    if (target === null) return;
    if (mod12(midi) !== mod12(target)) {
      const wrongIdx = this.scoreIndex;
      // 按下即给红色光带，让任何琴键输入都有即时反馈
      this.scoreView?.startFill(wrongIdx, 400, () => {}, () => {}, {
        error: true,
        confirmOnly: true,
      });
      this.scoreErrorIndex = wrongIdx;
      if (this.timerRunning) this.sessionWrong++;
      this.keyboard.error(midi, true);
      this.beginScoreRollback(wrongIdx);
      this.invalidateScoreMeasure(wrongIdx);
      $('score-hint').textContent = this.scoreWrongHint(t('app.wrong-pitch-play'));
      window.clearTimeout(this.scoreErrorTimer);
      this.scoreErrorTimer = window.setTimeout(() => {
        this.keyboard.error(midi, false);
        this.scoreErrorIndex = -1;
        this.updateScoreUI();
      }, 420);
      return;
    }
    // 音高命中：清除上一次判错残留，让光带反馈不被红色覆盖
    if (this.scoreErrorIndex === this.scoreIndex) {
      this.scoreErrorIndex = -1;
      window.clearTimeout(this.scoreErrorTimer);
      this.updateScoreUI();
    }
    if (this.scoreTimingMode) {
      // L2：按下只记时，不立即前进；松开时按实际按住时长判定
      this.scoreNoteOnAt = performance.now();
      this.scoreNoteOnIdx = this.scoreIndex;
      this.scoreNoteOnMidi = midi;
      this.scoreOverdueMarked = false;
      const note = this.scoreExercise.notes[this.scoreIndex];
      const targetMs = durationMs(note.duration, this.state.bpm, this.scoreExercise.time[1]);
      $('score-hint').textContent = t('app.hold', DURATION_LABEL[note.duration][0]);
      this.scoreView?.startFill(
        this.scoreIndex,
        targetMs,
        () => { $('score-hint').textContent = t('app.release-now'); },
        () => {
          // 超时瞬间即时标记：不等松手就给出错误态与回滚，松手回调只做幂等结算
          this.scoreOverdueMarked = true;
          if (this.timerRunning) this.sessionWrong++; // 时值弹错也计入本轮正确率
          const overIdx = this.scoreIndex;
          this.scoreErrorIndex = overIdx;
          // 严格档先标记本遍作废；真正的回开头与状态清理留到松手时统一处理，
          // 这样超时光带仍能变红淡出，松手回调也不会被提前清空。容错档只当普通错误处理。
          if (this.state.scoreMeasureRepeatTarget > 0 && !this.state.scoreMeasureLenient) {
            this.scoreMeasureDirty = true;
          }
          this.beginScoreRollback(overIdx);
          $('score-hint').textContent = this.scoreWrongHint(t('app.too-long-release-now'));
          this.updateScoreUI();
        }
      );
    } else {
      // L1：保留"弹对自动前进"，但在原音符位置给出短确认光带
      this.scoreView?.startFill(this.scoreIndex, 400, () => {}, () => {}, {
        confirmOnly: true,
      });
      this.advanceScore();
    }
  }

  /** L2：松开琴键时判定按住时长。容差 −19% / +35%（下限收紧，避免光带刚过半就判合格）。 */
  private checkScoreDuration(midi: number): void {
    if (!this.scoreTimingMode || this.mode !== 'score') return;
    if (this.scoreNoteOnIdx < 0 || midi !== this.scoreNoteOnMidi) return;
    const ex = this.scoreExercise;
    if (!ex) return;
    const note = ex.notes[this.scoreNoteOnIdx];
    const heldMs = performance.now() - this.scoreNoteOnAt;
    const targetMs = durationMs(note.duration, this.state.bpm, ex.time[1]);
    const ratio = heldMs / targetMs;
    const judgedIdx = this.scoreNoteOnIdx;
    this.scoreNoteOnIdx = -1; // 本次判定已消费

    if (ratio < 0.81 || ratio > 1.35) {
      // 最终结算：光带转红淡出。超时若已在按住期间即时标记，这里只补做未做的部分
      this.scoreView?.finishFill(false);
      const alreadyMarked = this.scoreOverdueMarked && ratio > 1.35;
      this.invalidateScoreMeasure(judgedIdx);
      if (!alreadyMarked) {
        this.beginScoreRollback(judgedIdx);
        this.scoreErrorIndex = judgedIdx;
        $('score-hint').textContent = this.scoreWrongHint(
          t('app.timing-held-ms-target',
            ratio < 0.65 ? 'app.too-short' : 'app.too-long',
            String(Math.round(heldMs)),
            String(Math.round(targetMs)),
            t(DURATION_KEY[note.duration])
          )
        );
        this.updateScoreUI();
      }
      window.clearTimeout(this.scoreErrorTimer);
      this.scoreErrorTimer = window.setTimeout(() => {
        this.scoreErrorIndex = -1;
        this.updateScoreUI(); // 红色限时消除，否则重试时错误态残留、光带反馈被掩盖
      }, 500);
      return;
    }
    // 时值合格（容差内）：光带转绿淡出，随后前进
    this.scoreOverdueMarked = false;
    this.scoreView?.finishFill(true);
    this.advanceScore();
  }

  /**
   * 求音符索引所属小节号：按音符起始拍累加时值，起始拍落在 [m*beats, (m+1)*beats) 即第 m 小节。
   * 与 ScoreView.render / scrollToCurrent 的小节划分保持一致。
   */
  private scoreMeasureOf(index: number): number {
    const ex = this.scoreExercise!;
    const beats = ex.time[0];
    let acc = 0;
    for (let i = 0; i < index && i < ex.notes.length; i++) {
      acc += DURATION_BEATS[ex.notes[i].duration];
    }
    return Math.floor(acc / beats);
  }

  /** 求第 measure 小节的首尾音符索引（含休止符），边界与 ScoreView 渲染一致 */
  private scoreMeasureRange(measure: number): { start: number; end: number } {
    const ex = this.scoreExercise!;
    const beats = ex.time[0];
    let acc = 0;
    let start = 0;
    let end = ex.notes.length - 1;
    let found = false;
    for (let i = 0; i < ex.notes.length; i++) {
      const noteStart = acc;
      acc += DURATION_BEATS[ex.notes[i].duration];
      if (Math.floor(noteStart / beats) === measure) {
        if (!found) { start = i; found = true; }
        end = i;
      }
    }
    return { start, end };
  }

  /**
   * 学谱前进：小节重复开启时，严格档要求整节零错误走完才算一遍；容错档允许弹错后重弹该音继续。
   * 累计 N 遍后才解锁下一小节。严格档本遍一旦弹错即由 invalidateScoreMeasure 作废，不在此处计遍。
   */
  private advanceScore(): void {
    if (!this.scoreExercise) return;
    const notes = this.scoreExercise.notes;
    const repeatTarget = this.state.scoreMeasureRepeatTarget;

    if (repeatTarget > 0) {
      const measure = this.scoreMeasureOf(this.scoreIndex);
      const { start, end } = this.scoreMeasureRange(measure);
      // 从本节第一个可弹音弹起，视为新的一遍开始，清掉上一遍的错误标记
      if (this.scoreIndex === this.scoreMeasureFirstPlayable(this.scoreIndex)) {
        this.scoreMeasureDirty = false;
      }
      // 本小节最后一个可弹音符：跨过尾部休止符，避免把休止符当成一遍的终点
      let lastPlayable = end;
      while (lastPlayable >= start && notes[lastPlayable].rest) lastPlayable--;
      if (this.scoreIndex === lastPlayable) {
        // 走到本节末尾：本遍有错则不计数，整节作废从头来
        if (this.scoreMeasureDirty) {
          this.invalidateScoreMeasure(this.scoreIndex);
          $('score-hint').textContent = t('app.mistake-in-this-measure');
          return;
        }
        this.scorePassed.add(this.scoreIndex);
        this.scoreRepeatCount++;
        const lenient = this.state.scoreMeasureLenient;
        if (this.scoreRepeatCount < repeatTarget) {
          // 完成一遍但未满次数：清掉本节通过标记，重新弹一遍
          for (let i = start; i <= end; i++) this.scorePassed.delete(i);
          this.scoreIndex = this.scoreMeasureFirstPlayable(this.scoreIndex);
          $('score-hint').textContent = lenient
            ? t('app.pass-done-one-more',
                String(this.scoreRepeatCount),
                String(repeatTarget)
              )
            : t('app.pass-clean-one-more',
                String(this.scoreRepeatCount),
                String(repeatTarget)
              );
          this.updateScoreUI();
          return;
        }
        // 满 N 遍：解锁下一小节
        this.scoreRepeatCount = 0;
        this.scoreMeasureDirty = false;
        this.keyboard.setSuccess(true);
        window.setTimeout(() => this.keyboard.setSuccess(false), 220);
        $('score-hint').textContent = lenient
          ? t('app.measure-done-next-measure')
          : t('app.measure-clean-next-measure');
      } else {
        this.scorePassed.add(this.scoreIndex);
      }
    } else {
      this.scorePassed.add(this.scoreIndex);
    }

    let next = this.scoreIndex + 1;
    while (next < notes.length && notes[next].rest) next++;
    this.scoreIndex = next;
    if (next >= notes.length) {
      this.keyboard.setSuccess(true);
      window.setTimeout(() => this.keyboard.setSuccess(false), 220);
    }
    this.updateScoreUI();
    if (next >= notes.length) {
      this.scoreHintCompleted();
    }
  }

  private scoreHintCompleted(): void {
    if (this.state.scoreMeasureRepeatTarget > 0) {
      $('score-hint').textContent = this.state.scoreMeasureLenient
        ? t('app.whole-score-done-reset')
        : t('app.whole-score-zero-errors');
      return;
    }
    $('score-hint').textContent = this.scoreTimingMode
      ? t('app.score-complete-pitch')
      : t('app.score-complete-reset');
  }

  /** 同步谱面高亮、琴键目标与进度文本 */
  private updateScoreUI(): void {
    if (!this.scoreExercise) return;
    const target = this.scoreTargetMidi();
    this.keyboard.setTarget(target === null ? null : [target], target === null ? null : []);
    this.scoreView?.updateHighlights({
      currentIndex: this.scoreIndex,
      passedIndices: this.scorePassed,
      errorIndex: this.scoreErrorIndex,
    });
    const total = this.scoreExercise.notes.filter((n) => !n.rest).length;
    const repeatTarget = this.state.scoreMeasureRepeatTarget;
    if (repeatTarget > 0) {
      const state = this.scoreMeasureDirty
        ? t('app.restarting-measure')
        : t('app.measure', String(this.scoreRepeatCount), String(repeatTarget));
      $('score-progress').textContent = t('app.text-2', String(this.scorePassed.size), String(total), state);
    } else {
      $('score-progress').textContent = `${this.scorePassed.size} / ${total}`;
    }
  }

  // ---------- 模式与控件 ----------

  private setMode(mode: Mode, opts: { skipProgMetronomeHint?: boolean; skipProgSwitchToast?: boolean } = {}): void {
    const oldPodHeight = $('control-pod').offsetHeight;
    const frames = captureLayoutFrames(); // 切换前先记录共享控件的旧位置
    if (this.previewing) this.stopProgressionPreview(); // 切模式终止演示
    this.followView?.stop();
    this.releaseAllNotes(); // 切模式时清空延音，避免旧按键跨模式残留
    this.mode = mode;
    // 切回非跟弹模式：换和弦动效回到顶栏 BPM 的拍长（跟弹分支 open() 会按自己的基准 BPM 覆盖）
    this.keyboard.setTempo(this.state.bpm);
    // 自由弹奏才有「根音浓 / 其余淡 / 按住久光晕浓」的按压配色，训练与跟弹沿用原反馈
    this.keyboard.setTint(mode === 'free');
    this.hideFamilyHint();
    this.resetArpeggioGuess(); // 切模式收起智能猜和弦提示并清空连续弹奏缓冲
    this.lastFamilyHintKey = '';
    this.updatePreviewBtn();
    this.resetPenalty();
    this.cancelTimers();
    // 清掉两种模式的达标收尾态：否则残留的收尾计时会在别的模式下误切题。
    this.pendingReleaseAdvance = false;
    this.cancelProgFinishing();
    this.clearPassingCandidates();
    this.scoreRepeatCount = 0; // 识谱小节检测计数跨模式不保留
    this.scoreMeasureDirty = false;
    this.keyboard.clearAllMarks();
    this.errored.clear();
    this.applyModeVisibility();
    // 检测显示随模式切换：离开跟弹/自由时收起检测小字，进入时从空开始，避免沿用旧和弦
    this.lastDetection = null;
    $('follow-detected').classList.add('hidden');
    $('follow-detected').textContent = '';
    document.querySelectorAll('#mode-group .capsule').forEach((el) => {
      el.classList.toggle('active', (el as HTMLElement).dataset.mode === mode);
    });
    syncModeThumb(true);
    if (mode === 'free') {
      this.lastDetection = null;
      this.updateFreeDetection();
      this.roll.reset();
      this.roll.setRunning(true); // 钢琴卷帘随自由模式启停
    } else if (mode === 'isolated') {
      this.roll.setRunning(false);
      this.isoPrevRh = null;
      this.setNewIsoQuestion(true);
    } else if (mode === 'score') {
      this.roll.setRunning(false);
      // 点击模式按钮的 pointerdown 可能已装填启动音乐，这里显式抑制并静默解锁
      this.engine.suppressJingle();
      void this.engine.unlock(false);
      if (!this.scoreExercise) this.loadScoreExercise(BUILTIN_SCORES[0]);
      else this.updateScoreUI();
      this.syncScoreTimingToggle();
    } else if (mode === 'follow') {
      this.roll.setRunning(false);
      this.engine.suppressJingle();
      void this.engine.unlock(false);
      this.followView?.open();
    } else if (mode === 'progression') {
      this.roll.setRunning(false);
      if (!this.progression) {
        const sel = $('library-select') as HTMLSelectElement;
        // 恢复上次选的进行（含自定义与 Neo-Soul 包）；被调性筛掉时回落到下拉当前选中项
        const all = [...BUILTIN_PROGRESSIONS, ...NEO_SOUL_PACK, ...this.state.customProgressions];
        const wanted = all.find((x) => x.id === this.state.lastProgressionId);
        const inList = wanted && [...sel.options].some((o) => o.value === wanted.id);
        const fallback = all.find((x) => x.id === sel.options[0]?.value) ?? BUILTIN_PROGRESSIONS[0];
        const p = inList ? wanted : fallback;
        sel.value = p.id;
        // 启动恢复（skipProgSwitchToast）时静默：避免在 setLocale 之前弹出带中文曲名的「已切换」toast
        this.setProgression(p, 0, opts.skipProgSwitchToast === true);
      } else {
        this.applyProgTarget();
      }
      // 首次进来先用一句话把「可以跟拍」说清楚；从「猜」跳转时让过渡文案优先
      if (!opts.skipProgMetronomeHint) this.maybeShowProgMetronomeHint();
    }
    this.updateUsableHighlight(); // 训练模式聚光手位；自由模式全亮
    this.state.lastMode = mode; // 记忆停留界面：下次启动直接回到这里
    this.persist();
    playLayoutFrames(frames); // 共享控件从旧位置滑到新位置
    animatePodHeight(oldPodHeight, $('control-pod').offsetHeight); // 底板高度与行级位移一起过渡
    // 模式切换会改变选项行高度：固定控制舱时同步外壳高度，并在过渡结束后二次校准
    window.requestAnimationFrame(() => this.schedulePodShellHeightSync());
  }

  private applyModeVisibility(): void {
    $('iso-panel').classList.toggle('hidden', this.mode !== 'isolated');
    $('prog-panel').classList.toggle('hidden', this.mode !== 'progression');
    $('free-panel').classList.toggle('hidden', this.mode !== 'free');
    $('score-panel').classList.toggle('hidden', this.mode !== 'score');
    $('follow-panel').classList.toggle('hidden', this.mode !== 'follow');
    // 进行模式点亮族色环境光；离开时收回，避免残留光晕干扰其它模式
    document.body.classList.toggle('mode-progression', this.mode === 'progression');
    if (this.mode !== 'isolated') $('iso-feedback').classList.add('hidden');
    this.syncSuccessVisual(); // 切模式立即收起弹对绿光
    // 自由弹奏下"听示范音"没有目标可示范——隐藏按钮，改由浮岛呈现实时识别结果
    $('preview-btn').classList.toggle('hidden', this.mode === 'free' || this.mode === 'follow');
    // 循环次数只对整条进行演示有意义
    $('preview-loop').classList.toggle('hidden', this.mode !== 'progression');
    // 「听听这首」是固定品牌欢迎曲，只在单和弦模式出现；进行模式已有「演示整条进行」，
    // 两者并列会让用户误以为同一功能，且欢迎曲与当前进行无关。
    $('full-jingle-btn').classList.toggle('hidden', this.mode !== 'isolated');
    $('isolated-options').classList.toggle('hidden', this.mode !== 'isolated');
    $('progression-options').classList.toggle('hidden', this.mode !== 'progression');
    $('score-options').classList.toggle('hidden', this.mode !== 'score');
    $('blind-hint').classList.toggle('hidden', !(this.mode === 'isolated' && this.state.blindEarMode));
    $('beat-dots').classList.toggle('hidden', !this.state.metronomeEnabled);
    this.syncPreviewOctave();
  }

  private initControls(): void {
    // 配置面板：结构、绑定与同步全部由 schema + panel 接管；
    // 识谱练习那组已搬到主界面控制舱第二行，这里不再重复出现在浮层里
    this.settingsPanel = mountSettingsPanel($('kb-settings-body'), this, { exclude: ['score'] });
    this.scoreSettings = mountSettingsPanel($('score-config'), this, { groups: ['score'], flat: true });
    this.popovers.blurOnChange($('kb-size') as HTMLSelectElement);
    // 「更多」下拉栏底部的版本行：标签走 i18n，版本号与构建日期是构建期常量、语言无关
    setI18nText($('more-version-label'), 'pod.version');
    $('more-version-value').textContent = `v${__APP_VERSION__} · ${__BUILD_TIME__}`;
    // 彩蛋弹层：点任意处 / Esc 收起
    $('flow-easter-egg').addEventListener('click', () => this.hideFlowEasterEgg());
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.hideFlowEasterEgg();
    });
    // 学谱：填充内置谱例按钮（文案走 i18n DOM 捕获）
    $('score-presets').replaceChildren(
      ...BUILTIN_SCORES.map((ex) => {
        const b = document.createElement('button');
        b.className = 'btn small seg';
        b.dataset.scoreId = ex.id;
        const title = this.scoreTitle(ex.title);
        b.textContent = title;
        b.title = title;
        return b;
      })
    );
    // 模式胶囊
    document.querySelectorAll('#mode-group .capsule').forEach((el) => {
      el.addEventListener('click', () => this.setMode((el as HTMLElement).dataset.mode as Mode));
    });
    // 自由弹奏·智能猜和弦：点此巩固这个和弦
    $('arpeggio-guess-btn').addEventListener('click', () => this.onGuessActionClick());
    // 低噪关闭入口：右端小 × 或 Esc；走 data-tip 自定义气泡，不用浏览器原生 title 黑框。
    // 不做「点外部关闭」，避免弹琴点键时误关。
    setI18nAttr($('arpeggio-guess-close'), 'data-tip', 'app.dismiss-hint');
    setI18nAttr($('arpeggio-guess-close'), 'aria-label', 'app.dismiss-hint');
    $('arpeggio-guess-close').addEventListener('click', () => this.dismissGuessHint());
    // 悬停暂停收起倒计时：用户腾手去点按钮时提示不会自己消失
    $('arpeggio-guess').addEventListener('pointerenter', () => this.pauseGuessHide());
    $('arpeggio-guess').addEventListener('pointerleave', () => this.resumeGuessHide());
    $('arpeggio-guess').addEventListener('pointercancel', () => this.resumeGuessHide());
    // 键盘用户走 Tab 到按钮上时同样冻结倒计时（焦点在提示内部移动不当作离开）
    $('arpeggio-guess').addEventListener('focusin', () => this.pauseGuessHide());
    $('arpeggio-guess').addEventListener('focusout', (e) => {
      const next = (e as FocusEvent).relatedTarget;
      if (next && $('arpeggio-guess').contains(next as Node)) return;
      this.resumeGuessHide();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('arpeggio-guess').classList.contains('hidden')) {
        this.dismissGuessHint();
      }
    });

    // 学谱：内置谱例切换
    document.querySelectorAll('#score-presets button').forEach((el) => {
      el.addEventListener('click', () => {
        const id = (el as HTMLElement).dataset.scoreId;
        const ex = BUILTIN_SCORES.find((s) => s.id === id);
        if (ex) this.loadScoreExercise(ex);
      });
    });
    // 学谱：导入 MusicXML
    $('score-import').addEventListener('change', async () => {
      const input = $('score-import') as HTMLInputElement;
      const file = input.files?.[0];
      if (!file) return;
      try {
        const ex = parseMusicXML(await file.text());
        // 导入的谱例带明确时值，自动进入节奏读谱，让"状态条→松开"反馈立即生效
        this.setScoreTiming(true);
        this.loadScoreExercise(ex);
        $('score-hint').textContent = t('app.imported-rhythm-reading', this.scoreTitle(ex.title));
      } catch (err) {
        $('score-hint').textContent = t('app.import-failed', err instanceof Error ? err.message : '未知错误');
      }
      input.value = '';
    });
    $('score-reset').addEventListener('click', () => this.resetScoreProgress());
    $('score-prev').addEventListener('click', () => this.stepScore(-1));
    $('score-next').addEventListener('click', () => this.stepScore(1));

    // 单和弦统一控制台：走通用浮层控制器（外部点击 / Esc / 与其它浮层互斥自动收起）
    this.popovers.register({
      el: $('iso-console-pop'),
      triggers: [$('iso-console-toggle')],
      onOpen: () => {
        $('iso-console-toggle').classList.add('on');
        // 展开控制台 = 人正在挑策略/难度：当失焦处理，收起之前一直不起表
        this.holdReactionClock();
      },
      onClose: () => {
        $('iso-console-toggle').classList.remove('on');
        // 收起给一拍收尾节拍再重新起表，免得手指还停在键上就被开表
        this.reactHoldUntil = Math.max(this.reactHoldUntil, performance.now() + 400);
        if (this.reactionClockEligible()) this.deferReactionClock();
      },
    });

    // 控制舱内的点击（切模式、切练习类型、翻页）算"操作控制区"：期间不出表也不再计时。
    // 悬停展开只对未固定的控制舱算数——固定时鼠标掠过不该反复打断计时。
    const podShell = document.getElementById('pod-shell');
    if (podShell) {
      podShell.addEventListener('pointerdown', () => this.holdReactionClock(), true);
      podShell.addEventListener(
        'pointerenter',
        () => {
          if (!this.state.podPinned) this.holdReactionClock();
        },
        true
      );
    }

    // 单和弦两层控制台：策略层
    $('iso-strategy').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('.strategy-chip') as HTMLElement | null;
      if (!btn) return;
      if (this.inTeaching) return; // 教学指型分组顺序不受策略点选干扰
      const next = btn.dataset.submode as IsoSubmode;
      if (next === this.isoSubmode) return;
      this.isoSubmode = next;
      this.state.isoSubmode = next; // 记忆策略：下次启动直接回到这里，不再退回同根音
      this.isoPrevRh = null;
      this.isoRootSteps = 0;
      this.isoRootCycle = [];
      this.isoVariants = null;
      this.isoVariantIdx = 0;
      this.isoPrevVariantNotes = null;
      if (next !== 'sameRoot' && next !== 'variantScan') {
        this.isoRootPc = 0;
        this.isoQualityIdx = 0;
      }
      this.clearReviewQueue(); // 范围变了，旧范围的复习题不应再插队
      this.persist();
      this.syncIsoSelects();
      this.setNewIsoQuestion(true);
    });

    // 第二层 ① 难度池
    $('iso-tier-chips').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('.range-chip') as HTMLElement | null;
      if (!btn) return;
      this.state.difficultyTier = btn.dataset.tier as typeof this.state.difficultyTier;
      this.syncFreeDetectWindow();
      this.settingsPanel?.syncItem('ornament-tolerance');
      // 手动切到中等 / 专家视为主动离开新手教学，解除教学态及所有点选限制
      if (this.state.difficultyTier !== 'beginner') {
        this.teachIdx = -1;
        this.teachFingering = '';
      } else if (this.teachIdx < 0) {
        this.teachIdx = 0;
      }
      this.isoQualityIdx = 0;
      this.isoRootCycle = [];
      if (this.isoSubmode !== 'sameRoot') this.isoRootPc = 0;
      this.isoPrevRh = null;
      this.clearReviewQueue(); // 范围变了，旧范围的复习题不应再插队
      this.persist();
      this.syncIsoSelects();
      this.setNewIsoQuestion(true);
    });

    // 第二层 ② 色彩族：多选；点「全部」清空为全选，点具体族则加入/移出选择集
    $('iso-family-chips').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('.family-chip') as HTMLElement | null;
      if (!btn || this.inTeaching) return; // 教学期锁定色彩族，指型分组不被打乱
      const id = btn.dataset.family as ColorFilterId;
      const current = this.state.isoColorFamilies;
      if (id === 'all') {
        this.state.isoColorFamilies = ['all'];
      } else if (current.includes('all')) {
        this.state.isoColorFamilies = [id];
      } else if (current.includes(id)) {
        // 至少保留一个族；取消到空则回落「全部」，避免出现无池可选
        this.state.isoColorFamilies = current.length === 1 ? ['all'] : current.filter((f) => f !== id);
      } else {
        this.state.isoColorFamilies = [...current, id];
      }
      this.isoQualityIdx = 0;
      this.isoRootPc = 0;
      this.isoRootCycle = [];
      this.isoPrevRh = null;
      this.clearReviewQueue(); // 范围变了，旧范围的复习题不应再插队
      this.persist();
      this.syncIsoSelects();
      this.setNewIsoQuestion(true);
    });

    // 第二层 ⑤ 推进方式
    $('iso-cycle-chips').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('.range-chip') as HTMLElement | null;
      if (!btn || this.inTeaching) return; // 教学期锁定推进方式
      this.isoCycle = btn.dataset.cycle as IsoCycle;
      this.state.isoCycle = this.isoCycle; // 与策略一起记忆
      this.isoRootSteps = 0;
      this.isoRootCycle = [];
      this.isoQualityIdx = 0;
      if (this.isoSubmode !== 'sameRoot') this.isoRootPc = 0;
      this.isoPrevRh = null;
      this.syncIsoSelects();
      this.persist();
      this.setNewIsoQuestion(true);
    });

    // 第二层 ⑥ 意犹未尽模式的巩固次数：达标后等松开再切，期间继续弹算超额巩固（0-8，0 = 弹对即切）
    const nudgeIsoStreak = (d: number) => {
      const next = Math.min(8, Math.max(0, this.state.isoStreakTarget + d));
      if (next === this.state.isoStreakTarget) return;
      this.state.isoStreakTarget = next;
      this.persist();
      this.syncStreakStepper();
      this.updateIsoFeedback();
      this.syncIsoHint();
    };
    $('iso-streak-down').addEventListener('click', () => nudgeIsoStreak(-1));
    $('iso-streak-up').addEventListener('click', () => nudgeIsoStreak(1));

    $('blind-toggle').addEventListener('click', () => {
      this.state.blindEarMode = !this.state.blindEarMode;
      this.updateBlindToggle();
      this.persist();
      if (this.mode === 'isolated') this.setNewIsoQuestion();
    });

    // 进行模式调性筛选：改变筛选后重建曲库下拉，并切换到筛选结果的首套
    const applyKeyFilter = () => {
      const frames: LayoutFrame[] = captureLayoutFrames();
      this.editorView.buildLibrarySelect();
      const sel = $('library-select') as HTMLSelectElement;
      const p = [...BUILTIN_PROGRESSIONS, ...NEO_SOUL_PACK, ...this.state.customProgressions].find(
        (x) => x.id === sel.value
      );
      if (p) this.setProgression(p);
      playLayoutFrames(frames); // 筛选重建后让选曲栏与播放控件平滑让位
    };
    $('prog-key-tonic').addEventListener('change', (e) => {
      this.state.progKeyTonic = Number((e.target as HTMLSelectElement).value);
      this.persist();
      applyKeyFilter();
    });
    $('prog-key-mode').addEventListener('change', (e) => {
      this.state.progKeyMode = (e.target as HTMLSelectElement).value as typeof this.state.progKeyMode;
      this.persist();
      applyKeyFilter();
    });

    // 进行循环选项
    $('library-select').addEventListener('change', (e) => {
      const sel = e.target as HTMLSelectElement;
      const all = [...BUILTIN_PROGRESSIONS, ...NEO_SOUL_PACK, ...this.state.customProgressions];
      const p = all.find((x) => x.id === sel.value);
      if (p) this.setProgression(p);
    });
    // 剩余原生下拉统一在选定后失焦；曲库已改为自定义菜单，由 popover 管理焦点
    for (const id of ['prog-key-tonic', 'prog-key-mode', 'metro-style']) {
      this.popovers.blurOnChange($(id));
    }
    $('preview-octave-down').addEventListener('click', () => this.adjustPreviewOctave(-1));
    $('preview-octave-up').addEventListener('click', () => this.adjustPreviewOctave(1));
    $('ramp-toggle').addEventListener('click', () => {
      this.state.autoRampBpm = !this.state.autoRampBpm;
      this.updateRampToggle();
      this.persist();
    });

    // 单和弦反馈面板：立即切换 / 留在此题
    $('iso-next-btn').addEventListener('click', () => {
      if (this.mode === 'isolated') this.nextIsoQuestion();
    });
    $('iso-stay-btn').addEventListener('click', () => {
      this.isoStreak = 0;
      this.updateIsoFeedback();
      this.keyboard.setSuccess(false);
    });

    // 音色 / 力度感应 / 鼓组音量 / 语言 / 界面缩放 / 控制舱显示：均由配置面板 schema 接管

    // 弹层显隐 / 外部点击 / Esc 统一交给浮层控制器
    this.popovers.register({
      el: $('kb-settings-panel'),
      triggers: [$('kb-settings-btn'), $('kb-settings-fixed')],
      // 固定配置入口在控制舱收起时触发，面板必须脱离收起态的 opacity/pointer-events
      onClose: () => document.documentElement.classList.remove('config-fixed-open'),
    });
    $('kb-settings-fixed').addEventListener('click', () => {
      // 监听在浮层控制器之后执行，此时 hidden 状态已更新
      document.documentElement.classList.toggle(
        'config-fixed-open',
        !$('kb-settings-panel').classList.contains('hidden')
      );
    });
    this.popovers.register({
      el: $('midi-menu'),
      triggers: [$('midi-status')],
      canOpen: () => $('midi-status').classList.contains('ok'),
      onOpen: () => this.renderMidiMenu(),
    });
    this.popovers.register({
      el: $('more-menu'),
      triggers: [$('more-btn')],
    });
    $('more-menu').addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      if (target.closest('#report-open, #editor-open')) this.popovers.close($('more-menu'));
    });
    this.setupPodSelectHold();

    // BPM 数字点击直接编辑
    $('bpm-value').addEventListener('click', () => this.startBpmEdit());

    // ▶ 是顶部唯一常驻的「开始」按钮：同时启动 / 暂停计时与节拍，避免点了开始但时间不走
    $('metro-play').addEventListener('click', () => {
      this.toggleTimer();
      void this.toggleMetronome();
    });
    ($('metro-style') as HTMLSelectElement).addEventListener('change', (e) => {
      this.setMetronomeStyle((e.target as HTMLSelectElement).value as MetronomeStyle);
    });
    $('bpm-slider').addEventListener('input', (e) => {
      this.setBpmValue(Number((e.target as HTMLInputElement).value));
    });
    $('bpm-down').addEventListener('click', () => this.nudgeBpm(-1));
    $('bpm-up').addEventListener('click', () => this.nudgeBpm(1));

    // 键盘 / 八度 / 移调 / 判定
    $('transpose-down').addEventListener('click', () => this.nudgeTranspose(-1));
    $('transpose-up').addEventListener('click', () => this.nudgeTranspose(1));

    // 试听
    $('preview-btn').addEventListener('click', () => this.previewCurrent());
    // loop 后的数字就地编辑：点击/聚焦即全选，失焦或回车提交，Esc 撤销
    const previewLoopInput = $('preview-loop-input') as HTMLInputElement;
    const selectLoopNumber = () => {
      if (!this.previewing) previewLoopInput.select();
    };
    previewLoopInput.addEventListener('click', selectLoopNumber);
    previewLoopInput.addEventListener('focus', selectLoopNumber);
    // 输入过程中实时放宽，避免两位数被 1ch 宽度裁切而误以为改不了
    previewLoopInput.addEventListener('input', () => this.resizePreviewLoopInput());
    previewLoopInput.addEventListener('blur', () => this.commitPreviewLoops());
    previewLoopInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        this.commitPreviewLoops();
        previewLoopInput.blur();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        previewLoopInput.value = String(this.previewLoops);
        previewLoopInput.blur();
      }
    });
    $('audio-activate').addEventListener('click', () => {
      // 不立即隐藏：由 syncStarterGuide 在 audioStatus 变为 ready 时统一收起；
      // 解锁失败（error）或服务不在（offline）则保留引导并允许重试，不用等冷却。
      if (this.engine.isAudioActive() && (this.lastAudioStatus === 'offline' || this.lastAudioStatus === 'error')) {
        this.engine.retrySamples();
        return;
      }
      void this.engine.unlock(true);
    });
    $('full-jingle-btn').addEventListener('click', () => {
      void this.engine.unlock().then(() => this.engine.playFullJingle());
    });

    // 计时器：数字本身即触发器，悬停显示当前状态对应的隐性操作
    $('timer-trigger').addEventListener('click', () => this.toggleTimer());
    // 刷新 / 关闭标签页或切到后台时立即保存当天精确进度
    const flushTimerProgress = () => {
      this.syncTimerState();
      this.persist();
    };
    window.addEventListener('pagehide', flushTimerProgress);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushTimerProgress();
    });

    // 编辑器弹窗：显隐交给浮层控制器，内容渲染与保存交给编辑器视图
    this.popovers.register({
      el: $('editor-modal'),
      triggers: [$('editor-open'), $('editor-close')],
      onOpen: () => this.editorView.open(),
      onClose: () => this.editorView.close(),
    });
    $('editor-add').addEventListener('click', () => this.editorView.add());
    $('editor-preview').addEventListener('click', () => this.editorView.previewAll());
    $('editor-save').addEventListener('click', () => this.editorView.save());
    this.editorView.bindSavedList(); // 我的进行：逐条导出 / 删除

    // 曲库导入 / 导出
    $('share-export').addEventListener('click', () => void this.editorView.exportLibrary());
    $('share-import-btn').addEventListener('click', () => {
      $('share-import-panel').classList.toggle('hidden');
    });
    $('share-import-confirm').addEventListener('click', () => void this.editorView.importLibrary());

    // 今日练习报告弹窗
    this.popovers.register({
      el: $('report-modal'),
      triggers: [$('report-open'), $('report-close')],
      onOpen: () => {
        this.renderSessionSummary();
        this.reportView.render();
      },
    });
    // 启动时解锁真源同步：打卡日期 ≥3 天而标记未置位（如跨设备/清缓存）则补解锁
    if (statsSnapshot().streak.days.length >= 3 && !this.state.neoSoulUnlocked) {
      this.state.neoSoulUnlocked = true;
      this.persist();
    }
    this.renderStreak();

    // 同步开关文案
    this.updateBlindToggle();
    ($('prog-key-tonic') as HTMLSelectElement).value = String(this.state.progKeyTonic);
    ($('prog-key-mode') as HTMLSelectElement).value = this.state.progKeyMode;
    this.syncIsoSelects();
    this.updateRampToggle();
    // 配置面板的全部状态文案由 schema 驱动，一次全量同步即可
    this.syncAllSettings();
    this.syncScoreTimingToggle();
    this.syncLocaleButtons();
    ($('bpm-slider') as HTMLInputElement).value = String(this.state.bpm);
    $('bpm-value').textContent = String(this.state.bpm);
    this.syncPreviewOctave();
    $('transpose-value').textContent = String(this.state.transposeSemitones);

    this.engine.setMetronomeCallbacks({
      onBeat: (beat) => this.onBeatPulse(beat),
      onFirstBeat: () => $('metro-align-hint').classList.add('hidden'),
      onChordBoundary: () => {
        // 节拍器按拍推进同样受弹错重练门槛约束；意犹未尽收尾期间挂起，等用户松手再切
        if (
          !this.previewing &&
          this.mode === 'progression' &&
          this.state.metronomeEnabled &&
          !this.progFinishing &&
          this.progStreak >= this.progStreakRequired
        ) {
          this.nextChord();
        }
      },
      onChordApproach: () => {
        // 倒数第二拍就铺下一和弦虚线：跟拍换和弦的准备时间从一拍拉到两拍，
        // 看清灰蓝虚线再挪手，不用在最后一拍里边找边抬手。
        // 惩罚期 / 演示中由 syncProgNextPreview 统一抑制，这里不另判。
        this.syncProgNextPreview(true);
        if (!this.progAchieved && !this.penaltyActive && this.mode === 'progression') {
          $('prog-hint').textContent = t('app.grey-blue-dashed-keys');
        }
      },
      onLastBeatOfChord: () => {
        // 节拍器最后一拍铺下一和弦虚线；惩罚期由 syncProgNextPreview 统一抑制
        this.syncProgNextPreview(true);
        if (!this.progAchieved && !this.penaltyActive && this.mode === 'progression') {
          $('prog-hint').textContent = t('app.grey-blue-dashed-keys');
        }
      },
    });
  }

  /**
   * ▶ 播放按钮：节拍类型与播放解耦——选择器只决定「打什么」，按钮决定「是否打」。
   * - 未选类型（off）时点击，提示先选类型，不发声；
   * - 播放中点击暂停；暂停后点击（已选类型）重启；
   * - 首次播放把点击当作音频激活手势，先解锁上下文再起拍；解锁失败保留重试引导。
   */
  private async toggleMetronome(): Promise<void> {
    if (this.metroStarting) return;
    if (this.state.metronomeEnabled) {
      this.setMetronome(false);
      return;
    }
    if (this.state.metronomeStyle === 'off') {
      this.showToast('app.pick-a-beat-type-2');
      return;
    }
    this.engine.suppressJingle(); // ▶ 起拍是明确音频意图，跳过启动引导音乐
    this.metroStarting = true;
    this.updateMetroPlay();
    await this.engine.unlock();
    this.metroStarting = false;
    if (!this.engine.isAudioActive()) {
      this.showToast('app.audio-not-activated-click');
      this.updateMetroPlay();
      return;
    }
    this.setMetronome(true);
    // 演示中起拍：首拍落到下一个预览拍点才发声，等待期间给出低噪声提示
    if (this.previewing && this.engine.isMetronomeAligning()) {
      $('metro-align-hint').textContent = t('app.aligning-to-the-next');
      $('metro-align-hint').classList.remove('hidden');
    }
  }

  private setMetronome(on: boolean): void {
    // 关档永不起拍：选择 off 时强制视为停止
    const effective = on && this.state.metronomeStyle !== 'off';
    if (!effective) $('metro-align-hint').classList.add('hidden');
    this.state.metronomeEnabled = effective;
    this.updateMetroPlay();
    const meter = this.chords[this.chordIdx]?.spec.meter ?? DEFAULT_METER;
    this.renderBeatDots(meter);
    $('beat-dots').classList.toggle('hidden', !effective);
    this.engine.setBpm(this.state.bpm);
    this.engine.setEnabled(effective);
    // 全局节拍器播放期间：跟弹强制跟随并锁定；停止后恢复用户原选择
    this.followView?.setMetronomeRunning(effective);
    this.persist();
    if (this.mode === 'progression') this.applyProgTarget();
  }

  /** 切换节拍类型：写状态 → 下发引擎；选 off 立即停拍，其余仅切换律动不影响播放态 */
  private setMetronomeStyle(style: MetronomeStyle): void {
    if (style === this.state.metronomeStyle) return;
    this.state.metronomeStyle = style;
    this.engine.setMetronomeStyle(style);
    if (style === 'off') {
      // 关档立即停拍（引擎侧也会掐掉鼓组余音）
      this.setMetronome(false);
    }
    this.syncMetroStyleSelect();
    this.persist();
  }

  /** 下拉显示值与 data-tip 跟随当前音色（切换档位 / 语言切换时调用） */
  private syncMetroStyleSelect(): void {
    const sel = $('metro-style') as HTMLSelectElement;
    if (!sel) return;
    sel.value = this.state.metronomeStyle;
    setI18nAttr(sel, 'data-tip', METRONOME_STYLE_KEY[this.state.metronomeStyle]);
  }

  private nudgeBpm(d: number): void {
    this.setBpmValue(this.state.bpm + d);
  }

  private updateBpmUi(): void {
    const slider = $('bpm-slider') as HTMLInputElement;
    // 硬限制以冻结常量为准，运行时同步到控件，避免 HTML 与代码各写一份上限
    slider.min = String(BPM_LIMIT.MIN);
    slider.max = String(BPM_LIMIT.MAX);
    slider.value = String(this.state.bpm);
    const input = document.getElementById('bpm-input') as HTMLInputElement | null;
    if (input) input.value = String(this.state.bpm);
    else $('bpm-value').textContent = String(this.state.bpm);
  }

  /** 音频输出设备快照（与 MIDI 菜单同款胶囊菜单的数据源） */
  private audioOutputs: MediaDeviceInfo[] = [];

  /** 当前输出设备在胶囊上的短标签 */
  private audioOutputLabel(): string {
    if (!this.state.audioOutputId) return t('pod.system-default');
    const idx = this.audioOutputs.findIndex((d) => d.deviceId === this.state.audioOutputId);
    if (idx < 0) return t('pod.system-default');
    return this.audioOutputs[idx].label || t('app.output-device', String(idx + 1));
  }

  /** 音频输出设备：状态胶囊 + 与 MIDI 同构的菜单；不支持 setSinkId 时隐藏 */
  private initAudioOutput(): void {
    const pill = $('audio-output-status');
    const menu = $('audio-output-menu');
    if (!pill || !menu) return;
    const md = navigator.mediaDevices as MediaDevices | undefined;
    const canSetSink = typeof (AudioContext.prototype as { setSinkId?: unknown }).setSinkId === 'function';
    if (!md || typeof md.enumerateDevices !== 'function' || !canSetSink) {
      pill.classList.add('hidden');
      menu.classList.add('hidden');
      return;
    }
    this.popovers.register({
      el: menu,
      triggers: [pill],
      onOpen: () => this.renderAudioOutputMenu(),
    });
    md.addEventListener?.('devicechange', () => void this.refreshAudioOutputs());
    void this.refreshAudioOutputs();
  }

  /** 输出设备菜单：圆点 + 名称 + 勾选，结构复用 MIDI 设备菜单样式 */
  private renderAudioOutputMenu(): void {
    const menu = $('audio-output-menu');
    const defActive = !this.state.audioOutputId;
    const rows = this.audioOutputs
      .map((d, i) => {
        const active = d.deviceId === this.state.audioOutputId;
        const name = d.label || t('app.output-device', String(i + 1));
        return `<button class="midi-item ${active ? 'active' : ''}" data-output="${d.deviceId}" data-tip="${name}">
          <span class="midi-dot ${active ? 'on' : ''}"></span>
          <span class="midi-name">${name}</span>
          <span class="midi-check">${active ? '✓' : ''}</span>
        </button>`;
      })
      .join('');
    menu.innerHTML =
      `<div class="midi-menu-title">${t('app.audio-output-device-click')}</div>` +
      `<button class="midi-item ${defActive ? 'active' : ''}" data-output="">
        <span class="midi-dot ${defActive ? 'on' : ''}"></span>
        <span class="midi-name">${t('pod.system-default')}</span>
        <span class="midi-check">${defActive ? '✓' : ''}</span>
      </button>` +
      rows;
    menu.querySelectorAll<HTMLElement>('.midi-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        void this.applyAudioOutput(btn.dataset.output ?? '');
        this.popovers.close(menu);
      });
    });
  }

  /** 枚举 audiooutput；已保存设备离线时回退系统默认，并同步胶囊 / 已开菜单 */
  private async refreshAudioOutputs(): Promise<void> {
    const pill = $('audio-output-status');
    try {
      this.audioOutputs = (await navigator.mediaDevices.enumerateDevices()).filter(
        (d) => d.kind === 'audiooutput' && !!d.deviceId
      );
      const wanted = this.state.audioOutputId;
      if (wanted && !this.audioOutputs.some((d) => d.deviceId === wanted)) {
        this.state.audioOutputId = '';
        this.persist();
      }
      this.syncAudioOutputPill();
      if (this.popovers.isOpen($('audio-output-menu'))) this.renderAudioOutputMenu();
      if (wanted && this.state.audioOutputId === wanted) void this.applyAudioOutput(wanted, false);
    } catch {
      pill.classList.add('hidden');
      $('audio-output-menu').classList.add('hidden');
    }
  }

  /** 胶囊只显示短标签，完整说明收入 tooltip（与 MIDI 状态胶囊一致） */
  private syncAudioOutputPill(): void {
    this.setPillText('audio-output-status', this.audioOutputLabel());
    this.setPillTip('audio-output-status', t('app.click-to-switch-audio', this.audioOutputLabel()));
    $('audio-output-status').classList.add('ok');
  }

  /** 下发 setSinkId 并持久化成功的选择；失败时提示并保持原选择 */
  private async applyAudioOutput(deviceId: string, notify = true): Promise<void> {
    const ok = await this.engine.setAudioOutput(deviceId);
    if (!ok) {
      if (notify) this.showToast('app.audio-output-switch-failed');
      return;
    }
    this.state.audioOutputId = deviceId;
    this.persist();
    this.syncAudioOutputPill();
    if (notify) this.showToast('app.audio-output-switched', this.audioOutputLabel());
  }

  /**
   * 语言按钮由配置面板按已注册语言包动态生成（显示名取自各包自身的 meta.name），
   * 这里只负责固定态入口的文案重绘。
   */
  private syncLocaleButtons(): void {
    this.settingsPanel?.syncItem('locale');
    $('kb-settings-fixed').textContent = t('pod.config');
  }

  /** 导入自定义语言包：解析 → 注册 → 持久化 → 立即切换到该语言 */
  async importLocalePack(file: File): Promise<void> {
    try {
      const text = await file.text();
      const pack = parseLocalePack(text);
      registerLocale(pack);
      saveCustomLocales();
      this.syncLocaleButtons();
      this.state.locale = pack.meta.code;
      setLocale(pack.meta.code);
      this.persist();
      this.showToast('app.language-pack-imported', pack.meta.name);
    } catch (err) {
      this.showToast('app.language-pack-import-failed', err instanceof Error ? err.message : String(err));
    }
  }

  /** 导出语言包模板：列出全部界面文案（译值留空），供用户翻译后导入 */
  exportLocaleTemplate(): void {
    const blob = new Blob([buildLocaleTemplate()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'chordflow-locale-template.json';
    a.click();
    URL.revokeObjectURL(url);
    this.showToast('app.language-pack-template-exported');
  }

  /** 开关按钮文案集中入口（i18n，语言切换时统一重绘） */
  private updateBlindToggle(): void {
    $('blind-toggle').textContent = t(this.state.blindEarMode ? 'app.ear-training' : 'pod.ear-training-off');
    $('blind-toggle').classList.toggle('on', this.state.blindEarMode);
  }

  private updateRampToggle(): void {
    $('ramp-toggle').textContent = t(this.state.autoRampBpm ? 'app.auto-tempo' : 'app.auto-tempo-off');
    $('ramp-toggle').classList.toggle('on', this.state.autoRampBpm);
  }

  /**
   * 播放按钮仅用图标表达：停止态显示 ▶，播放中显示 ■。
   * data-tip 负责说明当前状态（待激活 / 已选类型 / 播放中），常驻不占顶栏宽度。
   */
  private updateMetroPlay(): void {
    const on = this.state.metronomeEnabled;
    const btn = $('metro-play');
    btn.classList.toggle('on', on);
    const tip = on
      ? 'app.timer-and-beat-running'
      : this.metroStarting
        ? 'app.activating-audio-and-starting'
        : this.state.metronomeStyle === 'off'
          ? 'app.pick-a-beat-type'
          : this.previewing
            ? 'app.wait-for-the-next'
            : 'app.press-to-start-sound';
    setI18nAttr(btn, 'data-tip', tip);
    setI18nAttr(btn, 'aria-label', on ? 'app.pause-timer-and-beat' : 'app.start-timer-and-beat');
  }

  private updateTimerToggle(): void {
    const trigger = $('timer-trigger');
    // 运行中 → 暂停；自动闲置暂停 → 弹奏继续；手动暂停且已走过时间 → 恢复；初始态 → 弹奏自动计时
    const paused = !this.timerRunning && this.timerRemaining < 1800;
    const tip = this.timerRunning
      ? 'app.click-to-pause'
      : this.timerAutoPaused
        ? 'app.paused-play-to-resume'
        : paused
          ? 'app.click-to-resume'
          : 'app.playing-starts-the-timer';
    setI18nAttr(trigger, 'data-tip', tip);
    setI18nAttr(trigger, 'aria-label', tip);
    trigger.classList.toggle('on', this.timerRunning);
    trigger.classList.toggle('resuming', paused);
    trigger.classList.toggle('auto-paused', this.timerAutoPaused);
  }

  /** 音色切换（配置面板入口）：下发引擎并刷新状态胶囊文案 */
  applyTimbre(timbre: Timbre): void {
    // 重复点击同一音色不重启乐器，避免掐断正在发声的音
    if (this.engine.getTimbre() === timbre) return;
    this.engine.setTimbre(timbre);
    this.updateAudioStatus(this.lastAudioStatus); // 状态胶囊跟随音色改名
  }

  /** 点击 BPM 数字后原位切换为输入框，Enter / 失焦提交，Esc 取消 */
  private startBpmEdit(): void {
    if (document.getElementById('bpm-input')) return;
    const span = $('bpm-value');
    const input = document.createElement('input');
    input.id = 'bpm-input';
    input.type = 'number';
    input.min = String(BPM_LIMIT.MIN);
    input.max = String(BPM_LIMIT.MAX);
    input.step = '1';
    input.value = String(this.state.bpm);
    span.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const commit = () => {
      if (done) return;
      done = true;
      const v = Math.round(Number(input.value));
      if (!Number.isNaN(v)) {
        this.setBpmValue(v);
      }
      if (input.isConnected) input.replaceWith(span);
      this.updateBpmUi();
    };
    const cancel = () => {
      if (done) return;
      done = true;
      input.removeEventListener('blur', onBlur);
      if (input.isConnected) input.replaceWith(span);
      this.updateBpmUi();
    };
    const onBlur = () => commit();
    input.addEventListener('blur', onBlur);
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        commit();
      } else if (e.key === 'Escape') {
        cancel();
      }
    });
  }

  private nudgeTranspose(d: number): void {
    this.state.transposeSemitones = Math.min(6, Math.max(-6, this.state.transposeSemitones + d));
    $('transpose-value').textContent = String(this.state.transposeSemitones);
    this.persist();
    this.reapplyTarget();
  }

  private reapplyTarget(): void {
    // 键盘规格变化后按新可弹范围重解析当前目标（左手声部自适应）
    if (this.mode === 'isolated' && this.isoCurrentChord) {
      const ch = resolveChord(this.isoCurrentChord.spec, this.isoCurrentChord.rh, this.voicingRange());
      this.isoCurrentChord = ch;
    } else if (this.mode === 'progression' && this.progression) {
      let prevRh: number[] | null = null;
      this.chords = this.progression.chords.map((s) => {
        const ch = resolveChord(s, prevRh, this.voicingRange());
        prevRh = ch.rh;
        return ch;
      });
      this.buildChips(); // 移调变化后同步轮盘符号与说明
    }
    if (this.mode === 'isolated') this.applyIsoTarget();
    else if (this.mode === 'progression') this.applyProgTarget();
    this.updateUsableHighlight();
  }

  /**
   * 训练手位聚光：大规格键盘视图下把训练可达音域（voicing 区间 ± 一个八度
   * 余量）之外的琴键淡显，一眼锁定"弹这里"；自由弹奏模式全亮
   */
  private updateUsableHighlight(): void {
    if (this.mode === 'free') {
      this.keyboard.setUsableRange(null, null);
      return;
    }
    const r = this.voicingRange();
    // 前后各留两个八度余量：61 视图基本全亮，88 视图只淡显最两端，避免大键盘上大面积灰键
    this.keyboard.setUsableRange(r.lhLow - 24, RH_HIGH + 24);
  }

  private previewing = false;
  /** 进行演示的整条循环次数，默认 1，上限 64 */
  private previewLoops = 1;
  /** 解锁异步期间重复点击的令牌：只让最后一次意图生效，避免重复起演 */
  private previewLaunchToken = 0;

  /** 示范按钮文案：随模式与演示态切换（i18n 集中入口） */
  private updatePreviewBtn(): void {
    $('preview-btn').textContent = this.previewing
      ? t('app.stop-demo-space')
      : this.mode === 'progression'
        ? t('app.play-progression-space')
        : t('app.play-demo-space');
    this.syncPreviewLoopControl();
    this.updateMetroPlay(); // 演示态改变时同步 ▶ 的对齐说明
  }

  /** loop + 可编辑数字：始终显示同一文字，数字宽度随位数变化 */
  private syncPreviewLoopControl(): void {
    const input = $('preview-loop-input') as HTMLInputElement;
    setI18nAttr($('preview-loop'), 'data-tip', 'app.preview-loop-count');
    setI18nAttr(input, 'aria-label', 'app.preview-loop-count');
    input.value = String(this.previewLoops);
    this.resizePreviewLoopInput();
    input.disabled = this.previewing;
    if (!this.previewing) $('preview-loop-progress').classList.add('hidden');
  }

  /** 演示中显示当前轮次：loop: 总数 - 当前/总数 */
  private updateLoopProgress(loopIndex: number, total: number): void {
    const el = $('preview-loop-progress');
    el.textContent = ` - ${loopIndex + 1}/${total}`;
    el.classList.remove('hidden');
  }

  /** 输入框宽度随实际字符数变化，输入两位数时也能即时看清 */
  private resizePreviewLoopInput(): void {
    const input = $('preview-loop-input') as HTMLInputElement;
    input.style.width = `${Math.max(1, input.value.length)}ch`;
  }

  /** 提交输入值：非数字回退 1，超出范围夹到 1–64 */
  private commitPreviewLoops(): void {
    const input = $('preview-loop-input') as HTMLInputElement;
    const parsed = Number.parseInt(input.value.trim(), 10);
    this.previewLoops = Number.isFinite(parsed) ? Math.min(64, Math.max(1, parsed)) : 1;
    this.syncPreviewLoopControl();
  }

  private previewCurrent(): void {
    if (this.mode === 'progression' && this.progression) {
      this.toggleProgressionPreview();
      return;
    }
    // 学谱模式：示范当前待弹音符（L2 按谱面时值时长），不推进判定进度
    if (this.mode === 'score') {
      const midi = this.scoreTargetMidi();
      const ex = this.scoreExercise;
      if (midi === null || !ex) {
        $('score-hint').textContent = t('app.score-complete-no-note');
        return;
      }
      const note = ex.notes[this.scoreIndex];
      const secs = this.scoreTimingMode
        ? durationMs(note.duration, this.state.bpm, ex.time[1]) / 1000
        : 0.4;
      this.engine.suppressJingle();
      void this.engine.unlock().then(() => {
        this.engine.previewSingleNote(midi + this.state.previewOctaveShift * 12, secs);
      });
      $('score-hint').textContent = t('app.demo', midiToName(midi));
      return;
    }
    const target = this.currentTarget();
    const spec = this.mode === 'isolated' ? this.isoCurrentChord?.spec : this.chords[this.chordIdx]?.spec;
    if (!target) return;
    this.engine.suppressJingle(); // 明确试听，跳过启动引导音乐
    void this.engine.unlock().then(() => {
      if (this.mode === 'isolated') {
        // 单和弦要整组同时按住才算过：示范下扫弦接柱式和弦，不示范分解
        this.engine.previewChordAsStrumBlock(target.all, this.state.previewOctaveShift);
        return;
      }
      this.engine.previewChord(target.all, spec, this.state.previewOctaveShift);
    });
  }

  /**
   * 进行模式：按每和弦拍号准备预备拍，再依各自拍数与节奏型演示整条进行；
   * UI 焦点与拍点跟随，再按一次（按钮/Space）停止。
   */
  private toggleProgressionPreview(): void {
    if (this.previewing) {
      this.stopProgressionPreview();
      return;
    }
    if (this.chords.length === 0) return;
    // 演示必须与全局移调后的目标音一致，否则界面显示移调符号、耳朵听到的却是原调
    const shift = this.state.transposeSemitones;
    const items: PreviewChord[] = this.chords.map((c) => ({
      notes: [...c.lh, ...c.rh].map((n) => n + shift),
      spec: c.spec,
    }));
    const token = ++this.previewLaunchToken;
    this.engine.suppressJingle(); // 明确试听，跳过启动引导音乐
    void this.engine.unlock().then(() => {
      if (token !== this.previewLaunchToken) return;
      this.startProgressionPreview(items);
    });
  }

  /** 音频解锁完成后才真正排程演示，避免采样未加载时静音返回 */
  private startProgressionPreview(items: PreviewChord[]): void {
    if (this.previewing || this.chords.length === 0) return;
    this.renderBeatDots(items[0].spec.meter);
    const ok = this.engine.previewProgression(
      items,
      this.state.bpm,
      (i, loopIndex) => {
        this.previewFocusChord(i);
        if (loopIndex !== undefined) this.updateLoopProgress(loopIndex, this.previewLoops);
      },
      () => this.stopProgressionPreview(),
      (b, chordIndex) => {
        const meter = chordIndex < 0
          ? items[0].spec.meter
          : items[chordIndex]?.spec.meter ?? DEFAULT_METER;
        this.renderBeatDots(meter);
        this.onBeatPulse(b);
      },
      this.state.previewOctaveShift,
      this.previewLoops,
      this.progression?.dynamics
    );
    if (!ok) return; // 引擎未就绪（音频未激活/采样未加载）：不进入预览态
    this.previewing = true;
    this.updatePreviewBtn();
    this.updateLoopProgress(0, this.previewLoops); // 预备拍阶段即显示第 1 轮
    $('beat-dots').classList.remove('hidden');
  }

  /** 演示焦点跟随：chips 高亮 + 浮岛切换动画 + 键位染色，"走到哪演到哪" */
  private previewFocusChord(i: number): void {
    const ch = this.chords[i];
    if (!ch) return;
    // 演示聚焦到的和弦同样驱动环境光：直接传品质，不动进度索引
    this.syncProgAura(ch.spec.quality);
    const activeGroup = this.chipIndexFor[i] ?? 0;
    // 演示焦点也走带子：滚到对应一格，和轮盘高亮同步
    this.moveProgTape(activeGroup);
    $('chips').querySelectorAll('.chip').forEach((el, k) => {
      el.classList.toggle('current', k === activeGroup);
      el.classList.toggle('done', k < activeGroup);
    });
    // 相邻同和弦合并显示时，演示焦点也要按真实分段展示各自的力度记号
    this.syncProgDynamics(i);
    this.setChordMood(null);
    this.keyboard.clearAllMarks();
    const fing = fingeringFor(ch);
    const show = this.state.showFingering;
    this.keyboard.setTarget(
      ch.lh,
      ch.rh,
      show ? fing.lh : undefined,
      show ? fing.rh : undefined,
      show ? fing.rhPositions : undefined
    );
    // 与浮岛一致：音名与指法合并为单行内联
    $('prog-lh').innerHTML = this.fingerCell(ch.lh, show ? fing.lh : null);
    $('prog-rh').innerHTML =
      this.fingerCell(ch.rh, show ? fing.rh : null, show ? fing.rhPositions : null);
    this.syncPreviewOctave();
    // 演示走到哪个和弦就切哪个：动画同样在内容写完后接手，跟拍推进时不闪、不半截
    this.playChordSwap('prog-panel', this.chordSwapDir(i));
  }

  private stopProgressionPreview(): void {
    this.previewLaunchToken++; // 使解锁中的起演回调失效
    if (!this.previewing) return;
    this.previewing = false;
    this.engine.cancelPreview();
    this.updatePreviewBtn();
    $('metro-align-hint').classList.add('hidden');
    $('beat-dots').classList.toggle('hidden', !this.state.metronomeEnabled);
    this.applyProgTarget(); // 恢复当前练习焦点与 chips 状态
  }

  private beatMeterKey = '';

  /** 拍点数量随拍号变化；仅在拍号改变时重建，避免每拍重置动画 */
  private renderBeatDots(meter: Meter): void {
    const key = meterKey(meter);
    const box = $('beat-dots');
    if (key === this.beatMeterKey && box.childElementCount > 0) return;
    this.beatMeterKey = key;
    box.innerHTML = '';
    for (let i = 0; i < meter.numerator; i++) {
      const dot = document.createElement('span');
      dot.className = 'beat-dot';
      dot.dataset.beat = String(i);
      box.appendChild(dot);
    }
  }

  private onBeatPulse(beat: number): void {
    const dots = $('beat-dots').querySelectorAll('.beat-dot');
    dots.forEach((el, i) => el.classList.toggle('on', i === beat));
  }

  /** 演示八度步进：以当前和弦根音的 C3 基准音显示，范围 -2 ~ +2 */
  private previewRootMidi(): number {
    const spec = this.mode === 'progression'
      ? this.chords[this.chordIdx]?.spec
      : this.isoCurrentChord?.spec;
    const rootPc = spec ? nameToPc(spec.root) : 0;
    const base = 48 + mod12(rootPc - 48); // C3 ~ B3
    return Math.min(108, Math.max(24, base + this.state.previewOctaveShift * 12));
  }

  private syncPreviewOctave(): void {
    $('preview-octave-label').textContent = t('app.current-root-2', midiToName(this.previewRootMidi()));
  }

  private adjustPreviewOctave(delta: number): void {
    const next = Math.min(2, Math.max(-2, this.state.previewOctaveShift + delta));
    if (next === this.state.previewOctaveShift) return;
    this.state.previewOctaveShift = next;
    this.persist();
    this.syncPreviewOctave();
  }

  // ---------- 30 分钟计时器（弹奏自动启动，闲置自动暂停） ----------

  /** 有效弹奏入口：刷新活动时刻；计时没在走就自动启动（手动暂停后再弹同样重新计时） */
  private notePracticeActivity(): void {
    this.lastPracticeActivityAt = performance.now();
    if (!this.timerRunning && this.timerRemaining > 0) this.startTimer(true);
  }

  private restoreTimerProgress(): void {
    const day = today();
    this.timerRunning = false;
    this.timerAutoPaused = false;
    if (this.state.timerDay !== day) {
      // 日期翻页：昨日进度作废，回到完整 30:00
      this.timerRemaining = 1800;
      this.state.timerDay = day;
      this.state.timerRemaining = 1800;
      this.state.timerRunning = false;
      this.state.timerAutoPaused = false;
      return;
    }
    const saved = this.state.timerRemaining;
    if (!(saved > 0 && saved <= 1800)) {
      this.timerRemaining = 1800;
      this.state.timerRemaining = 1800;
      this.state.timerRunning = false;
      this.state.timerAutoPaused = false;
      return;
    }
    this.timerRemaining = Math.round(saved);
    this.timerAutoPaused = this.state.timerAutoPaused && this.timerRemaining < 1800;
    if (this.state.timerRunning) {
      // 刷新前正在倒计时：从保存的剩余秒数继续走，而不是重置成 30:00
      this.timerRunning = true;
      this.timerAutoPaused = false;
      this.lastPracticeActivityAt = performance.now();
      if (this.timerInterval) clearInterval(this.timerInterval);
      this.timerInterval = setInterval(() => this.tickTimer(), 1000);
    }
  }

  /** 把倒计时当前进度写进状态，刷新或次日重启后按日期恢复/重置 */
  private syncTimerState(): void {
    this.state.timerDay = today();
    this.state.timerRemaining = this.timerRemaining;
    this.state.timerRunning = this.timerRunning;
    this.state.timerAutoPaused = this.timerAutoPaused;
  }

  private startTimer(auto: boolean): void {
    const day = today();
    if (this.state.timerDay !== day) {
      // 跨日后第一次起表：清掉昨日进度，从完整 30:00 重新开始
      this.timerRemaining = 1800;
      this.sessionNotes = 0;
      this.sessionWrong = 0;
      this.updateTimerDisplay();
    }
    this.timerRunning = true;
    this.timerAutoPaused = false;
    if (this.timerInterval) clearInterval(this.timerInterval);
    this.timerInterval = setInterval(() => this.tickTimer(), 1000);
    if (auto) this.flashTimerDisplay();
    this.syncTimerState();
    this.persist();
    this.updateTimerToggle();
  }

  private pauseTimer(auto: boolean): void {
    this.timerRunning = false;
    this.timerAutoPaused = auto;
    if (this.timerInterval) clearInterval(this.timerInterval);
    this.timerInterval = null;
    this.syncTimerState();
    this.persist();
    this.updateTimerToggle();
  }

  /** 琴键触发计时的低噪反馈：数字轻闪两下，不用 toast/弹窗 */
  private flashTimerDisplay(): void {
    const el = $('timer-display');
    el.classList.remove('timer-flash');
    void el.offsetWidth;
    el.classList.add('timer-flash');
    setTimeout(() => el.classList.remove('timer-flash'), 800);
  }

  private toggleTimer(): void {
    if (this.timerRunning) this.pauseTimer(false);
    else this.startTimer(false);
  }

  private resetTimer(): void {
    this.timerRunning = false;
    this.timerAutoPaused = false;
    if (this.timerInterval) clearInterval(this.timerInterval);
    this.timerInterval = null;
    this.timerRemaining = 1800;
    this.sessionNotes = 0;
    this.sessionWrong = 0;
    this.syncTimerState();
    this.persist();
    this.updateTimerDisplay();
    this.updateTimerToggle();
  }

  private tickTimer(): void {
    // 页面跨过零点仍开着：日期翻页后自动重置为新的一天
    if (this.state.timerDay !== today()) {
      this.resetTimer();
      return;
    }
    // 连续闲置自动暂停：还有键按着（长音）不算闲置；松键/踏板已在各处刷新活动时刻
    if (
      this.held.size === 0 &&
      performance.now() - this.lastPracticeActivityAt >= Trainer.PRACTICE_IDLE_PAUSE_MS
    ) {
      this.pauseTimer(true);
      return;
    }
    this.timerRemaining--;
    addPracticeSecond();
    this.state.timerRemaining = this.timerRemaining;
    // 每 5 秒落一次本地存档；刷新/关闭页面时还会在 pagehide 里补一次精确值
    if (this.timerRemaining % 5 === 0) this.persist();
    this.updateTimerDisplay();
    if (this.timerRemaining <= 0) {
      // 结算本轮粗略正确率，随报告模态窗一起展示
      this.sessionSummary = { notes: this.sessionNotes, wrong: this.sessionWrong };
      // 完成 30 分钟：打卡（当日去重）→ 若连胜达到 3 天且尚未解锁，弹解锁提示
      const firstToday = checkIn();
      const unlocked = statsSnapshot().streak.days.length >= 3;
      this.renderStreak();
      if (firstToday && unlocked && !this.state.neoSoulUnlocked) {
        this.state.neoSoulUnlocked = true;
        this.persist();
        this.editorView.buildLibrarySelect();
        $('rp-unlock').textContent =
          t('app.streak-unlocked-the-contemporary');
        $('rp-unlock').classList.remove('hidden');
      }
      this.popovers.open($('report-modal'));
      this.resetTimer();
    }
  }

  /** 报告模态窗顶部：本轮正确率卡片；全对且练习量足够时给绿色鼓励卡 */
  private renderSessionSummary(): void {
    const el = $('session-summary');
    const s = this.sessionSummary;
    if (!s || s.notes === 0) {
      el.classList.add('hidden');
      el.classList.remove('perfect');
      return;
    }
    const acc = Math.max(0, Math.min(100, Math.round((1 - s.wrong / s.notes) * 100)));
    const perfect = acc === 100 && s.notes >= 10;
    el.classList.remove('hidden');
    el.classList.toggle('perfect', perfect);
    el.textContent = perfect
      ? t('app.flawless-round')
      : t('app.accuracy-this-round', acc);
  }

  /** 连胜徽章：🔥 N（本周 ≥5 天打卡即周目标达成高亮） */
  private renderStreak(): void {
    const s = statsSnapshot();
    const badge = $('streak-badge');
    badge.textContent = `🔥 ${s.streak.count}`;
    badge.classList.toggle('goal-hit', weekCheckIns(s) >= 5);
  }

  private updateTimerDisplay(): void {
    const m = Math.floor(this.timerRemaining / 60);
    const s = this.timerRemaining % 60;
    $('timer-display').textContent = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    const elapsed = 1800 - this.timerRemaining;
    $('phase-fill').style.width = `${(elapsed / 1800) * 100}%`;
    const phase = elapsed < 300 ? 0 : elapsed < 1200 ? 1 : 2;
    document.querySelectorAll('.phase-label').forEach((el) => {
      el.classList.toggle('on', Number((el as HTMLElement).dataset.phase) === phase);
    });
  }

  /**
   * 语言切换后统一重绘由代码生成的动态文案。
   * 静态 DOM 文案由 i18n.applyI18n 负责；此处只更新状态驱动的文案，不重启状态机。
   */
  private refreshI18n(): void {
    if (this.onboardingStep >= 0) this.renderOnboarding();
    this.syncIsoSelects();
    this.updateBlindToggle();
    this.updateRampToggle();
    this.updateMetroPlay();
    if (!$('metro-align-hint').classList.contains('hidden')) {
      $('metro-align-hint').textContent = t('app.aligning-to-the-next');
    }
    this.syncMetroStyleSelect();
    this.updateTimerToggle();
    this.updatePreviewBtn();
    // 配置面板的全部状态文案由 schema 驱动，一次全量同步即可
    this.syncAllSettings();
    if (!$('audio-output-status').classList.contains('hidden')) {
      this.syncAudioOutputPill();
      if (this.popovers.isOpen($('audio-output-menu'))) this.renderAudioOutputMenu();
    }
    this.syncPreviewOctave();
    this.updateAudioStatus(this.lastAudioStatus);
    if (this.lastMidiArgs) {
      const [name, supported, detected, raw] = this.lastMidiArgs;
      this.updateMidiStatus(name, supported, detected, raw, true);
    }
    if (this.popovers.isOpen($('midi-menu'))) this.renderMidiMenu();

    if (this.penaltyActive) {
      this.updatePenaltyHint();
    } else if (this.mode === 'isolated') {
      this.syncIsoHint();
      const ch = this.isoCurrentChord;
      if (ch) {
        const target = this.currentTarget();
        $('iso-roman').textContent = `${t('app.intervals')}${ch.intervals.join(' - ')}`;
        const fing = fingeringFor(ch);
        const showFingers = this.state.showFingering && !this.state.blindEarMode;
        if (target) this.renderNoteRow('iso-notes', target.lh, target.rh, showFingers ? fing : null, target.fallback);
      }
      this.updateIsoFeedback();
      const variantTarget = this.currentTarget();
      if (variantTarget) this.updateVariantUi(variantTarget.rh);
      if (this.lastVariantMoved !== null && this.isoSubmode === 'variantScan') {
        $('iso-move').textContent = t('app.voicing-shift-keys', this.lastVariantMoved);
      }
    } else if (this.mode === 'progression') {
      this.updateProgStreakHint();
      this.syncProgDynamics();
      const ch = this.chords[this.chordIdx];
      const target = this.currentTarget();
      if (ch && target) {
        const fing = fingeringFor(ch);
        const show = this.state.showFingering;
        $('prog-lh').innerHTML = this.fingerCell(target.lh, show ? fing.lh : null);
        $('prog-rh').innerHTML =
          this.fingerCell(target.rh, show ? fing.rh : null, show ? fing.rhPositions : null);
        $('prog-notes').setAttribute('data-tip', fing.hintKey ? t(fing.hintKey) : t('app.notes-fingering-1-thumb'));
      }
    }

    this.syncStarterGuide(this.lastAudioStatus); // 引导按钮文案随语言刷新
    this.updatePreviewBtn(); // 演示按钮与循环次数标签随语言刷新
    this.syncChipsShiftNote(); // 移调说明随语言刷新
    this.syncPenaltyNoteRow(); // 语言切换会重建音名行，需重新套用惩罚态着色
    this.editorView.buildLibrarySelect();
    this.editorView.refreshI18n();
    document.querySelectorAll('#score-presets button').forEach((el) => {
      const ex = BUILTIN_SCORES.find((s) => s.id === (el as HTMLElement).dataset.scoreId);
      if (!ex) return;
      const title = this.scoreTitle(ex.title);
      (el as HTMLElement).textContent = title;
      (el as HTMLElement).title = title;
    });
    if (this.scoreExercise) {
      setI18nText($('score-title'), this.scoreTitle(this.scoreExercise.title));
    }
    if (this.lastToast && this.toast.isOpen()) {
      // 用 repaint 而非 showToast：只换文案，不重置倒计时（否则切语言会让提示重新计时）
      this.toast.repaint(t(this.lastToast.key, ...this.lastToast.args));
    }
    if (this.reportView.isOpen()) this.reportView.render();
    this.schedulePodShellHeightSync();
  }
}

export function bootTrainer(): void {
  const app = new Trainer();
  // 调试钩子：控制台可访问应用实例（运行时可观察内部状态，便于排查）
  (globalThis as unknown as Record<string, unknown>).__trainer = app;
}
