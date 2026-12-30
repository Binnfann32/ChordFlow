/**
 * MIDI 跟弹视图。
 *
 * 定位：导入用户自己的 MIDI，按音频时钟前瞻排程，钢琴卷帘 + 键盘高亮跟弹。
 * 不做五线谱、不做严格评分；A/B 循环、选轨、自动/自定义分手、预备拍、变速先跑通。
 */

import type { AudioEngine } from '../audio';
import { familyOfQuality } from '../chordCatalog';
import { detectPlayed } from '../chordDetect';
import { onLocaleChange, setI18nAttr, setI18nText, t } from '../i18n';
import type { I18nKey } from '../i18n/locales/chs';
import { DEMO_KEY } from '../i18n/keys';
import type { Keyboard } from '../keyboard';
import { convertSegmentToProgression, type ConvertResult } from '../midiToProgression';
import { planFingering } from '../voicing';
import {
  beatAtSeconds,
  parseMidiFile,
  secondsAtBeat,
  timeSignatureAt,
  type MidiNote,
  type MidiSong,
} from './midiSong';

interface FollowDeps {
  engine: AudioEngine;
  keyboard: Keyboard;
  /** 顶栏节拍器 BPM：跟弹播放速度以它为基准，MIDI 内部速度变化按比例保留 */
  bpmSource?: () => number;
  /** 当前全局移调半音数；转换时按此移调，保证生成结果与实际发声一致 */
  transposeSemitones?: () => number;
  /** 全局「指法参考」开关：开启时在琴键上标左右手指号 */
  showFingering?: () => boolean;
  /** 把转换结果交给编辑器打开（生成草稿 → 用户改名保存） */
  onConverted?: (result: ConvertResult) => void;
  /** 轻提示 */
  showToast?: (key: I18nKey, ...args: Array<string | number>) => void;
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** 「转成进行」的最大区间：小节数上限。超出时提示用户缩短区间。 */
const MAX_CONVERT_BARS = 16;

/** 内置原创示例《冬日絮语》：作者本人作品的前八小节（开篇段） */
const BUILTIN_DEMO_URL = '/examples/whispering-from-december-1-8.mid';
const BUILTIN_DEMO_FILE_NAME = 'whispering-from-december-1-8.mid';
const BUILTIN_DEMO_FILE_NAME_KEY = DEMO_KEY.fileName;
const BUILTIN_DEMO_TITLE_NAME_KEY = DEMO_KEY.title;

/** 跟弹能接受的最高实际速度：判定窗口与快反应用同一套固定毫秒口径 */
const FOLLOW_MAX_BPM = 160;

/** 允许略提前弹下一个音（拍） */
const JUDGE_EARLY_BEATS = 0.45;
/** 音符结束后仍允许补弹的宽限（拍）；长和弦在发声期间始终可匹配 */
const JUDGE_RELEASE_GRACE_BEATS = 0.35;
/** 回溯扫描上限（拍），覆盖长和弦余音，避免每帧全量扫描 */
const JUDGE_LOOKBACK_BEATS = 8;
/** 黄→绿渐变时长（ms） */
const HIT_TWEEN_MS = 170;
/** 弹错时当前和弦红闪时长（ms） */
const WRONG_FLASH_MS = 320;

/** 自动分手：一个纯五度以上的空档才足以让双手分工 */
const AUTO_SPLIT_GAP = 7;
/** 单手同时按住的音数上限（与教学指法口径一致） */
const AUTO_HAND_MAX_NOTES = 5;
/** 单手可覆盖的跨度上限（八度） */
const AUTO_HAND_MAX_SPAN = 12;
/** 整簇只落一只手时的音区分界：G3 以下归左手 */
const AUTO_LH_CEILING = 55;

/**
 * 自动分手：只按「此刻正在响的这一簇音」判断，不看和弦名。
 * MIDI 里常有经过音、省略音、旋律叠在织体上，单靠和弦识别会把同一只手拆散；
 * 音高间距则是物理事实——空档够大就分，够一只手就不分。
 */
function autoSplit(midis: number[]): { lh: number[]; rh: number[] } {
  const sorted = [...new Set(midis)].sort((a, b) => a - b);
  const lh: number[] = [];
  const rh: number[] = [];
  if (sorted.length === 0) return { lh, rh };
  if (sorted.length === 1) {
    (sorted[0] <= AUTO_LH_CEILING ? lh : rh).push(sorted[0]);
    return { lh, rh };
  }
  let widest = 0;
  let widestCut = 0;
  for (let i = 1; i < sorted.length; i++) {
    const d = sorted[i] - sorted[i - 1];
    if (d > widest) {
      widest = d;
      widestCut = i;
    }
  }
  const span = sorted[sorted.length - 1] - sorted[0];
  const fitsOneHand = sorted.length <= AUTO_HAND_MAX_NOTES && span <= AUTO_HAND_MAX_SPAN;
  if (fitsOneHand && widest < AUTO_SPLIT_GAP) {
    (sorted[0] <= AUTO_LH_CEILING ? lh : rh).push(...sorted);
    return { lh, rh };
  }
  // 需要分两只手：在「两边各自都能被单手按住」的切口里挑空档最大的那个，
  // 避免只按最大间隙切出一只单手、另一只手却要跨越两个八度
  let cut = -1;
  let cutGap = -1;
  for (let i = 1; i < sorted.length; i++) {
    const leftOk = i <= AUTO_HAND_MAX_NOTES && sorted[i - 1] - sorted[0] <= AUTO_HAND_MAX_SPAN;
    const rightOk =
      sorted.length - i <= AUTO_HAND_MAX_NOTES &&
      sorted[sorted.length - 1] - sorted[i] <= AUTO_HAND_MAX_SPAN;
    if (!leftOk || !rightOk) continue;
    const gap = sorted[i] - sorted[i - 1];
    if (gap > cutGap) {
      cutGap = gap;
      cut = i;
    }
  }
  // 没有能让两边都舒适的位置（音簇本身过宽）时退回均分
  if (cut < 0) cut = Math.max(1, Math.round(sorted.length / 2));
  lh.push(...sorted.slice(0, cut));
  rh.push(...sorted.slice(cut));
  return { lh, rh };
}

const COLOR_PENDING: [number, number, number] = [242, 193, 78];
const COLOR_HIT: [number, number, number] = [34, 197, 94];
const COLOR_WRONG: [number, number, number] = [248, 113, 113];

function mixRgb(a: [number, number, number], b: [number, number, number], t: number): string {
  const k = Math.max(0, Math.min(1, t));
  const r = Math.round(a[0] + (b[0] - a[0]) * k);
  const g = Math.round(a[1] + (b[1] - a[1]) * k);
  const bl = Math.round(a[2] + (b[2] - a[2]) * k);
  return `rgb(${r},${g},${bl})`;
}

export class FollowView {
  private readonly engine: AudioEngine;
  private readonly keyboard: Keyboard;
  private readonly bpmSource?: () => number;
  /** 当前全局移调半音数；转换时按此移调，保证生成结果与实际发声一致 */
  private readonly transposeSemitones?: () => number;
  /** 全局「指法参考」开关 */
  private readonly showFingering?: () => boolean;
  /** 把转换结果交给编辑器打开（生成草稿 → 用户改名保存） */
  private readonly onConverted?: (result: ConvertResult) => void;
  /** 轻提示 */
  private readonly showToast?: (key: I18nKey, ...args: Array<string | number>) => void;

  private song: MidiSong | null = null;
  /** 当前生效的基准 BPM（来自顶栏节拍器；未提供时退回 MIDI 初始速度） */
  private activeBpm = 120;
  /** 全选模式 = 所有轨道合并；自选模式至少两条轨道 */
  private allTracks = true;
  private readonly selectedTracks = new Set<number>();
  /** 左右手分配：自动按当前和弦/音簇判断，或按固定分界音切 */
  private splitMode: 'auto' | 'custom' = 'auto';
  private splitMidi = 60;
  /** 音符下标 → 归属手；自动模式在载入时一次性算好，卷帘与琴键共用 */
  private readonly handOf = new Map<number, 'lh' | 'rh'>();
  private loopEnabled = false;
  private aBeat = 0;
  private bBeat = 0;
  private countInBars = 1;
  private speed = 1;
  /** 勾选“节拍”后跟随软件节拍器 BPM，并锁定速度滑块 */
  private bindTempo = false;
  /** 全局节拍器强制锁定前的用户选择；null = 当前未处于强制态 */
  private tempoForcedFrom: boolean | null = null;

  private playing = false;
  private starting = false;
  private startToken = 0;
  private timer = 0;
  private raf = 0;
  /** 传输控件状态：idle 待播放 / starting 启动中 / playing 播放中 / paused 已暂停 */
  private transport: 'idle' | 'starting' | 'playing' | 'paused' = 'idle';
  /** 暂停时冻结的播放位置，▶ 从这里接着走 */
  private pausedBeat = 0;
  private cycleStart = 0;
  private cycleEnd = 0;
  private cycleOrigin = 0;
  /** 视觉播放时钟：用 performance.now 补帧，再缓慢贴回音频时钟，避免音频回调块让卷帘一顿一顿 */
  private visualAudioTime = 0;
  private lastVisualPerf = 0;
  /** 预备拍起点：全局节拍器在响时会先对齐到它的下一拍 */
  private countInStart = 0;
  /** 预备拍拍长：对齐节拍器时取节拍器 BPM，否则取跟弹自身速度 */
  private countInSpb = 0.5;
  /** 本次起播是否对齐了全局节拍器拍点 */
  private alignToMetronome = false;
  private nextEvent = 0;
  private previewBeat = 0;

  /** 已弹对的音符（notes 数组下标 → 命中时刻 performance.now） */
  private readonly hitNotes = new Map<number, number>();
  /** 最近一次错音时刻；当前待弹和弦在短时间内整体红闪 */
  private wrongFlashUntil = 0;
  /** 当前载入的是否为内置示例（语言切换时恢复对应标题） */
  private builtinDemo = false;
  /** 文件栏显示名（内置示例使用可读的虚拟文件名） */
  private fileLabel = '';

  private notes: MidiNote[] = [];
  private windowStart = 0;
  private windowBeats = 16;
  private lastActiveSignature = '';
  /** 全曲音域与最长时值：载入/换轨时算一次，避免逐帧对整首曲子做 Math.min/max 和全量回扫 */
  private minNoteMidi = 21;
  private maxNoteMidi = 108;
  private maxNoteDurationBeats = 0;
  /** 画布 CSS 尺寸缓存：只在 ResizeObserver 触发时更新，逐帧绘制不再读 clientWidth/clientHeight 触发布局 */
  private canvasW = 0;
  private canvasH = 0;
  /** 顶部拍点文字的刷新节流：文字不是逐帧动画，10Hz 已足够跟手，避免每帧改文本触发布局 */
  private lastProgressPaint = 0;
  /** 覆盖层（播放头 / 循环边界）的重绘签名：内容没变就不清空重画整张画布 */
  private overlaySig = '';

  private readonly roll: HTMLCanvasElement;
  private readonly overlay: HTMLCanvasElement;
  private readonly rollCtx: CanvasRenderingContext2D;
  private readonly overlayCtx: CanvasRenderingContext2D;
  private readonly resizeObserver: ResizeObserver;

  constructor(deps: FollowDeps) {
    this.engine = deps.engine;
    this.keyboard = deps.keyboard;
    this.bpmSource = deps.bpmSource;
    this.transposeSemitones = deps.transposeSemitones;
    this.showFingering = deps.showFingering;
    this.onConverted = deps.onConverted;
    this.showToast = deps.showToast;
    this.roll = $<HTMLCanvasElement>('follow-roll');
    this.overlay = $<HTMLCanvasElement>('follow-overlay');
    this.rollCtx = this.roll.getContext('2d')!;
    this.overlayCtx = this.overlay.getContext('2d')!;
    this.resizeObserver = new ResizeObserver(() => {
      this.measureCanvas();
      this.draw();
    });
    this.resizeObserver.observe($('follow-canvas-wrap'));
    this.bindControls();
    this.syncSplitUI();
    this.syncLoopUI();
    this.syncTempoLock();
    // 播放/暂停/停止的状态文案是代码写的动态内容，语言切换时由本视图自行重绘
    onLocaleChange(() => {
      this.setTransport(this.transport);
      this.syncStaticI18n();
      this.syncFileLabel();
      this.syncTitle();
      this.updateText();
    });
    this.syncStaticI18n();
    this.setTransport('idle');
    this.renderEmpty();
  }

  /**
   * 视图内静态文案的语言绑定：控制区所有固定文字与 tooltip 都在这里接管，
   * 避免英文界面里跟弹面板一半中文一半英文。
   */
  private syncStaticI18n(): void {
    const btn = $('follow-convert').querySelector('span');
    if (btn) setI18nText(btn, 'follow.turn-into-progression');
    setI18nAttr($('follow-convert'), 'data-tip', 'follow.turn-the-current');

    // 传输键：▶ / ⏸ 是同一颗键，图标与文案随状态在 setTransport 里换
    const text = (selector: string, source: string): void => {
      const el = document.querySelector(selector);
      if (el) setI18nText(el, source);
    };
    text('#follow-stop .fc-btn-text', 'follow.stop');
    setI18nAttr($('follow-stop'), 'data-tip', 'follow.stop-and-rewind');

    // 主控行：速度 / 跟随节拍器
    const speedRow = $('follow-speed').closest('.fc-speed');
    if (speedRow) {
      const label = speedRow.querySelector('.fc-label');
      if (label) setI18nText(label, 'follow.speed');
      setI18nAttr(
        speedRow as HTMLElement,
        'data-tip',
        this.maxSpeedPercent() < 125 ? 'app.speed-is-capped' : 'app.playback-speed'
      );
    }
    const clickRow = $('follow-click').closest('.fc-toggle');
    if (clickRow) {
      const span = clickRow.querySelector('span');
      if (span) setI18nText(span, 'follow.metronome');
      setI18nAttr(
        clickRow as HTMLElement,
        'data-tip',
        'follow.follow-the-app-metronome'
      );
    }

    // 设置行：三组分组名 + 组内控件
    const groups = document.querySelectorAll('#follow-panel .fc-group-label');
    ['follow.source', 'follow.b-loop', 'follow.hands'].forEach((key, i) => {
      if (groups[i]) setI18nText(groups[i], key);
    });
    text('#follow-import-label', 'follow.import');
    setI18nAttr($('follow-import').closest('.fc-import') as HTMLElement, 'data-tip', 'follow.import-midi-mid-midi');
    text('#follow-demo', 'follow.demo');
    setI18nAttr($('follow-demo'), 'data-tip', 'follow.load-an-excerpt');
    setI18nAttr($('follow-track-button'), 'data-tip', 'follow.choose-tracks-to-follow');

    const loopRow = $('follow-loop').closest('.fc-toggle');
    if (loopRow) {
      setI18nAttr(loopRow as HTMLElement, 'data-tip', 'follow.repeat-only-between-bars');
      setI18nAttr($('follow-loop'), 'aria-label', 'follow.b-loop-2');
    }

    const labels = document.querySelectorAll('#follow-panel .follow-range-label');
    if (labels[0]) labels[0].textContent = 'A';
    if (labels[1]) labels[1].textContent = 'B';
    setI18nAttr($('follow-loop-a'), 'aria-label', 'follow.loop-start-bar');
    setI18nAttr($('follow-loop-b'), 'aria-label', 'follow.loop-end-bar');
    const range = document.querySelector('#follow-panel .follow-range');
    if (range) setI18nAttr(range, 'data-tip', 'follow.loop-start-and-end');

    const countInRow = $('follow-countin').closest('.fc-field');
    if (countInRow) {
      const label = countInRow.querySelector('.fc-label');
      if (label) setI18nText(label, 'follow.count');
      setI18nAttr(countInRow as HTMLElement, 'data-tip', 'follow.count-in-before-playback');
    }
    setI18nAttr($('follow-split-mode'), 'data-tip', 'follow.hand-split-detect');
    setI18nAttr($('follow-split-point'), 'data-tip', 'follow.hand-split-note');
  }

  /** 进入跟弹模式时调用；不自动播放 */
  open(): void {
    this.activeBpm = this.baseBpm();
    this.syncKeyboardTempo();
    if (this.song) {
      this.draw();
      this.updateText();
    }
  }

  /** 离开跟弹 / 切模式：停止播放并清掉目标高亮 */
  stop(): void {
    this.startToken++;
    this.starting = false;
    this.stopPlayback();
  }

  /**
   * 空格与主控▶ 共用入口：播放中→暂停，暂停中→继续，其余→从头（或 A 小节）开始。
   * 暂停位置冻结在 pausedBeat，继续时不再走预备拍。
   */
  toggleTransport(): void {
    if (this.transport === 'paused') this.resume();
    else if (this.transport === 'playing') this.pause();
    else if (!this.starting) void this.start();
  }

  private pause(): void {
    if (!this.playing || this.starting) return;
    this.pausedBeat = this.currentBeat();
    this.previewBeat = this.pausedBeat;
    // 暂停 = 停在这一拍的音频上，但目标琴键和判定进度都留着，
    // 用户可以把和弦按着慢慢过；再点 ▶ 从同一个位置继续走。
    this.haltAudio();
    this.setTransport('paused');
    this.lastActiveSignature = '';
    this.draw();
    this.syncKeyboard();
  }

  private resume(): void {
    if (this.playing || this.starting) return;
    void this.start(this.pausedBeat, false);
  }

  /** 传输控件的可用性与文案：禁用态由 data-transport 驱动 CSS，文案走 i18n */
  private setTransport(state: 'idle' | 'starting' | 'playing' | 'paused'): void {
    this.transport = state;
    $('follow-controls').dataset.transport = state;
    const play = $<HTMLButtonElement>('follow-play');
    const stopBtn = $<HTMLButtonElement>('follow-stop');
    // ▶ / ⏸ 二合一：同一颗键，播放中按下去就是暂停，启动阶段不可点
    play.disabled = state === 'starting';
    stopBtn.disabled = state === 'idle' || state === 'starting';
    const playLabelKey = state === 'playing' ? 'follow.pause' : state === 'paused' ? 'follow.resume' : 'follow.play';
    const playLabel = t(playLabelKey);
    setI18nText($('follow-play-label'), playLabelKey);
    play.setAttribute('aria-label', playLabel);
    play.setAttribute(
      'data-tip',
      state === 'playing'
        ? t('app.pause-and-keep')
        : state === 'paused'
          ? t('app.resume-from-here-space')
          : t('follow.play-space')
    );
    const stateText =
      state === 'starting'
        ? t('follow.starting')
        : state === 'playing'
          ? t('follow.playing')
          : state === 'paused'
            ? t('follow.paused')
            : t('follow.ready');
    $('follow-state').textContent = stateText;
  }

  private bindControls(): void {
    $('follow-import').addEventListener('change', async () => {
      const input = $<HTMLInputElement>('follow-import');
      const file = input.files?.[0];
      input.value = '';
      if (!file) return;
      await this.loadFile(file);
    });

    $('follow-demo').addEventListener('click', () => {
      void this.loadBuiltinDemo();
    });

    $('follow-track-button').addEventListener('click', () => {
      const willOpen = $('follow-track-menu').classList.contains('hidden');
      $('follow-track-menu').classList.toggle('hidden', !willOpen);
      $('follow-track-button').setAttribute('aria-expanded', String(willOpen));
    });

    $<HTMLInputElement>('follow-track-all').addEventListener('change', (e) => {
      const checked = (e.target as HTMLInputElement).checked;
      this.allTracks = checked;
      this.selectedTracks.clear();
      if (!checked) {
        for (const track of this.playableTracks()) this.selectedTracks.add(track.index);
      }
      this.syncTrackUI();
      this.stopPlayback();
      this.rebuildNotes();
    });

    $('follow-track-list').addEventListener('change', (e) => {
      const input = e.target as HTMLInputElement;
      if (!input.matches('input[data-track]')) return;
      const index = Number(input.dataset.track);
      if (input.checked) this.selectedTracks.add(index);
      else this.selectedTracks.delete(index);
      this.allTracks = false;
      // 自选模式至少两条：不足时只更新勾选与提示，不改变正在播放的轨道
      if (this.selectedTracks.size < 2) {
        this.syncTrackUI();
        return;
      }
      this.syncTrackUI();
      this.stopPlayback();
      this.rebuildNotes();
    });

    document.addEventListener('pointerdown', (e) => {
      if (!$('follow-track-picker').contains(e.target as Node)) {
        $('follow-track-menu').classList.add('hidden');
        $('follow-track-button').setAttribute('aria-expanded', 'false');
      }
    });

    $<HTMLSelectElement>('follow-split-mode').addEventListener('change', (e) => {
      this.splitMode = (e.target as HTMLSelectElement).value === 'custom' ? 'custom' : 'auto';
      this.syncSplitUI();
      this.rebuildHands();
      this.lastActiveSignature = '';
      this.draw();
      this.syncKeyboard(); // 暂停中改分手：琴键颜色要立刻跟着换
    });

    $<HTMLSelectElement>('follow-split-point').addEventListener('change', (e) => {
      this.splitMidi = Number((e.target as HTMLSelectElement).value);
      this.rebuildHands();
      this.lastActiveSignature = '';
      this.draw();
      this.syncKeyboard();
    });

    $<HTMLInputElement>('follow-loop').addEventListener('change', (e) => {
      this.loopEnabled = (e.target as HTMLInputElement).checked;
      this.syncLoopUI();
      this.applyLoopBounds();
      if (this.playing) {
        this.stopPlayback(false);
        void this.start(undefined, false);
      } else {
        this.previewBeat = this.loopEnabled ? this.aBeat : 0;
        this.draw();
      }
    });

    for (const id of ['follow-loop-a', 'follow-loop-b']) {
      $(id).addEventListener('change', () => {
        this.readLoopInputs();
        if (this.playing) {
          this.stopPlayback(false);
          void this.start(undefined, false);
        } else if (this.transport === 'paused') {
          // 暂停中改 A–B：位置基准变了，退回待播放而不是停在旧拍的琴键上
          this.stopPlayback();
        } else {
          this.previewBeat = this.loopEnabled ? this.aBeat : 0;
          this.draw();
        }
      });
    }

    // 浮动「转成进行」：把 A–B 区间转成定制和弦进行，交给编辑器改名保存
    $('follow-convert').addEventListener('click', (e) => {
      // 阻止冒泡到 document 的「点外部关闭浮层」监听，否则刚打开的编辑器会被同一点击立刻关掉
      e.stopPropagation();
      this.convertToProgression();
    });

    $<HTMLSelectElement>('follow-countin').addEventListener('change', (e) => {
      this.countInBars = Number((e.target as HTMLSelectElement).value);
    });

    $<HTMLInputElement>('follow-speed').addEventListener('input', (e) => {
      if (this.bindTempo) return;
      const value = Number((e.target as HTMLInputElement).value);
      this.speed = clamp(value, 50, this.maxSpeedPercent()) / 100;
      $('follow-speed-label').textContent = `${value}%`;
      this.syncKeyboardTempo();
      if (this.playing) {
        const beat = this.currentBeat();
        this.stopPlayback(false);
        void this.start(beat, false);
      }
    });

    // 传输两键：▶/⏸ 二合一（从当前位置起播、暂停、继续都在这颗键上），⏹ 回到 A 小节
    $('follow-play').addEventListener('click', () => this.toggleTransport());
    $('follow-stop').addEventListener('click', () => {
      this.startToken++;
      this.starting = false;
      this.stopPlayback();
    });

    $<HTMLInputElement>('follow-click').addEventListener('change', () => {
      this.syncTempoLock();
      if (this.playing) {
        const beat = this.currentBeat();
        this.stopPlayback(false);
        void this.start(beat, false);
      } else {
        this.updateText();
      }
    });
  }

  private async loadFile(file: File): Promise<void> {
    try {
      const buffer = await file.arrayBuffer();
      const song = parseMidiFile(buffer, file.name);
      this.applySong(song, file.name, false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('follow.could-not-read');
      this.setHint(t('app.import-failed', msg));
    }
  }

  /** 载入随包内置的原创示例片段；仅本机读取，不经过文件选择器。 */
  private async loadBuiltinDemo(): Promise<void> {
    try {
      const response = await fetch(BUILTIN_DEMO_URL);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const buffer = await response.arrayBuffer();
      const song = parseMidiFile(buffer, BUILTIN_DEMO_FILE_NAME);
      this.applySong(song, t(BUILTIN_DEMO_FILE_NAME_KEY), true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('follow.demo-failed-to-load');
      this.setHint(t('follow.demo-load-failed', msg));
    }
  }

  private applySong(song: MidiSong, fileLabel: string, builtinDemo: boolean): void {
    this.stopPlayback();
    this.song = song;
    this.fileLabel = fileLabel;
    this.builtinDemo = builtinDemo;
    this.allTracks = true;
    this.selectedTracks.clear();
    this.aBeat = 0;
    // 默认区间取前 16 小节：与「转成进行」的上限一致，导入即可直接用
    this.bBeat = song.totalBeats;
    this.previewBeat = 0;
    this.windowStart = 0;
    this.populateTracks();
    // 先把默认区间收到 16 小节内，再同步显示（syncLoopInputs 会按小节号回写）
    this.applyDefaultRange();
    this.syncLoopInputs();
    this.rebuildNotes();
    this.syncSplitUI();
    this.syncLoopUI();
    // 新曲目的基准 BPM 变了，速度滑块上限随之重算（160 BPM 硬顶）
    this.syncTempoLock();
    this.syncConvertButton();
    this.syncFileLabel();
    this.syncTitle();
    this.setHint('');
  }

  /** 文件栏：内置示例随语言切换显示对应虚拟文件名。 */
  private syncFileLabel(): void {
    $('follow-file').textContent = this.builtinDemo ? t(BUILTIN_DEMO_FILE_NAME_KEY) : this.fileLabel;
  }

  /** 标题行：内置示例显示软性署名，普通文件显示 曲名-歌手-BPM。 */
  private syncTitle(): void {
    if (!this.song) {
      $('follow-title').textContent = t('follow.play-along');
      return;
    }
    if (this.builtinDemo) {
      $('follow-title').textContent = t(BUILTIN_DEMO_TITLE_NAME_KEY);
      return;
    }
    $('follow-title').textContent = t('follow.text',
      this.song.title,
      this.song.artist || t('follow.unknown-artist'),
      t('follow.suggested-bpm'),
      Math.round(this.song.suggestedBpm)
    );
  }

  private playableTracks() {
    return this.song?.tracks.filter((t) => t.notes.length > 0) ?? [];
  }

  /** 同步轨道选择器的按钮文案、勾选状态与计数 */
  private syncTrackUI(): void {
    $<HTMLInputElement>('follow-track-all').checked = this.allTracks;
    for (const input of document.querySelectorAll<HTMLInputElement>('#follow-track-list input[data-track]')) {
      input.checked = !this.allTracks && this.selectedTracks.has(Number(input.dataset.track));
    }
    const count = this.allTracks
      ? t('follow.all-tracks-merged')
      : this.selectedTracks.size < 2
        ? t('follow.select-at-least-two')
        : t('follow.tracks-selected', this.selectedTracks.size);
    $('follow-track-label').textContent = count;
    $('follow-track-count').textContent = this.allTracks ? '' : count;
  }

  private populateTracks(): void {
    const list = $('follow-track-list');
    if (!this.song) {
      list.replaceChildren();
      this.syncTrackUI();
      return;
    }
    const rows = this.playableTracks().map((track) => {
      const label = document.createElement('label');
      label.className = 'follow-track-option';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.dataset.track = String(track.index);
      const text = document.createElement('span');
      text.textContent = `${track.name} · ${t('follow.notes', String(track.notes.length))}`;
      label.append(input, text);
      return label;
    });
    list.replaceChildren(...rows);
    this.syncTrackUI();
  }

  private trackNotes(): MidiNote[] {
    if (!this.song) return [];
    if (this.allTracks) return this.song.tracks.flatMap((t) => t.notes);
    return this.song.tracks
      .filter((t) => this.selectedTracks.has(t.index))
      .flatMap((t) => t.notes);
  }

  private rebuildNotes(): void {
    this.notes = this.trackNotes()
      .slice()
      .sort((a, b) => a.startBeat - b.startBeat || a.midi - b.midi);
    this.cacheNoteMetrics();
    this.rebuildHands();
    this.lastActiveSignature = '';
    this.resetJudgment();
    this.clampLoop();
    this.syncConvertButton();
    this.draw();
    this.updateText();
  }

  /** 左右手分配表的显隐：只有自定义模式才出现分界音下拉 */
  private syncSplitUI(): void {
    $('follow-split-point').classList.toggle('hidden', this.splitMode !== 'custom');
  }

  /** A–B 小节输入的显隐：勾选循环才展开，取消后立刻收起（不占横向空间） */
  private syncLoopUI(): void {
    const range = $('follow-ab');
    range.classList.toggle('open', this.loopEnabled);
    // 收起状态下不允许 Tab 聚焦到看不见的输入框
    for (const id of ['follow-loop-a', 'follow-loop-b']) {
      $<HTMLInputElement>(id).disabled = !this.loopEnabled;
    }
  }

  /** 把整首曲子的音域与最长时值缓存下来，逐帧只处理窗口附近的音符 */
  private cacheNoteMetrics(): void {
    if (this.notes.length === 0) {
      this.minNoteMidi = 21;
      this.maxNoteMidi = 108;
      this.maxNoteDurationBeats = 0;
      return;
    }
    let min = 127;
    let max = 0;
    let maxDur = 0;
    for (const n of this.notes) {
      if (n.midi < min) min = n.midi;
      if (n.midi > max) max = n.midi;
      if (n.durationBeats > maxDur) maxDur = n.durationBeats;
    }
    this.minNoteMidi = Math.max(21, min - 2);
    this.maxNoteMidi = Math.min(108, max + 2);
    this.maxNoteDurationBeats = Math.max(0, maxDur);
  }

  /**
   * 预算每个音符归哪只手，卷帘与琴键共用同一份结果。
   * 自动模式按「同一时刻仍在响的这一簇音」判断，长音不会被后来进的和弦拽到另一只手；
   * 自定义模式直接按固定分界音切。
   */
  private rebuildHands(): void {
    this.handOf.clear();
    if (this.notes.length === 0) return;
    if (this.splitMode === 'custom') {
      this.notes.forEach((note, id) => {
        this.handOf.set(id, note.midi < this.splitMidi ? 'lh' : 'rh');
      });
      return;
    }
    // 起音时刻扫描：每个新音簇把此刻仍在发声的音一起判定，随后按音高回填
    let cursor = 0;
    const sounding: { id: number; midi: number; end: number }[] = [];
    while (cursor < this.notes.length) {
      const beat = this.notes[cursor].startBeat;
      for (let i = sounding.length - 1; i >= 0; i--) {
        if (sounding[i].end <= beat + 1e-6) sounding.splice(i, 1);
      }
      while (cursor < this.notes.length && Math.abs(this.notes[cursor].startBeat - beat) < 1e-6) {
        const note = this.notes[cursor];
        sounding.push({ id: cursor, midi: note.midi, end: note.startBeat + note.durationBeats });
        cursor++;
      }
      const split = autoSplit(sounding.map((s) => s.midi));
      const leftMidis = new Set(split.lh);
      for (const item of sounding) {
        this.handOf.set(item.id, leftMidis.has(item.midi) ? 'lh' : 'rh');
      }
    }
  }

  /**
   * 全曲小节线表：每项是「第 n 小节的起始拍」，n 从 1 起。
   * 逐小节累加得出，天然兼容中途换拍号；小节数一般只有几十上百，构建成本可忽略。
   */
  private barStarts(): number[] {
    if (!this.song) return [0];
    const starts: number[] = [];
    let beat = 0;
    const limit = this.song.totalBeats - 1e-6;
    let guard = 0;
    while (beat <= limit && guard++ < 4096) {
      starts.push(beat);
      const sig = timeSignatureAt(this.song, beat);
      const barBeats = Math.max(1, sig.beats * (4 / sig.beatType));
      const barIndex = Math.floor((beat - sig.beat) / barBeats);
      const next = sig.beat + (barIndex + 1) * barBeats;
      if (next <= beat) break; // 防止原地打转
      beat = next;
    }
    return starts.length > 0 ? starts : [0];
  }

  /** 总小节数（末小节算一整小节） */
  private totalBars(): number {
    if (!this.song) return 1;
    return this.barStarts().length;
  }

  /** 第 n 小节（1 起算）的起始拍 */
  private beatOfBar(bar: number): number {
    const starts = this.barStarts();
    const n = clamp(Math.round(bar), 1, starts.length);
    return starts[n - 1];
  }

  /** A/B 输入框读的是小节号，内部换算成拍 */
  private readLoopInputs(): void {
    if (!this.song) return;
    const a = Number(($<HTMLInputElement>('follow-loop-a')).value);
    const b = Number(($<HTMLInputElement>('follow-loop-b')).value);
    const totalBars = this.totalBars();
    // 输入是「第几小节」：A 取该小节起点，B 取该小节的**末尾**（含 B 小节整段）
    const aBar = Number.isFinite(a) ? clamp(Math.round(a), 1, totalBars) : 1;
    const bBar = Number.isFinite(b) ? clamp(Math.round(b), 1, totalBars) : totalBars;
    this.aBeat = this.beatOfBar(aBar);
    this.bBeat = this.endOfBar(bBar);
    this.clampLoop();
    this.syncLoopInputs();
    this.draw();
  }

  /** 第 n 小节的结束拍（下一小节起点；末小节取全曲末尾） */
  private endOfBar(bar: number): number {
    if (!this.song) return 0;
    const starts = this.barStarts();
    const n = clamp(Math.round(bar), 1, starts.length);
    if (n < starts.length) return starts[n];
    return this.song.totalBeats;
  }

  private clampLoop(): void {
    const total = this.song?.totalBeats ?? 0;
    // 小节为单位的下限：至少一小节
    const minSpan = Math.max(0.25, this.barLengthAt(this.aBeat));
    this.aBeat = clamp(this.aBeat, 0, Math.max(0, total - minSpan));
    this.bBeat = clamp(this.bBeat, this.aBeat + minSpan, total);
    if (this.loopEnabled) {
      this.cycleStart = this.aBeat;
      this.cycleEnd = this.bBeat;
    }
  }

  /** 默认循环区间：前 16 小节；不足 16 小节则取全曲 */
  private applyDefaultRange(): void {
    if (!this.song) return;
    const totalBars = this.totalBars();
    const endBar = Math.min(totalBars, MAX_CONVERT_BARS);
    this.aBeat = this.beatOfBar(1);
    // B 取该小节的末尾（含这一小节整段）
    this.bBeat = this.endOfBar(endBar);
  }

  /** 某拍所在小节的长度（拍） */
  private barLengthAt(beat: number): number {
    if (!this.song) return 4;
    const sig = timeSignatureAt(this.song, beat);
    return Math.max(1, sig.beats * (4 / sig.beatType));
  }

  private applyLoopBounds(): void {
    if (!this.song) return;
    this.clampLoop();
    this.syncLoopInputs();
    this.draw();
  }

  private syncLoopInputs(): void {
    if (!this.song) {
      $<HTMLInputElement>('follow-loop-a').value = '1';
      $<HTMLInputElement>('follow-loop-b').value = '2';
      this.syncConvertButton();
      return;
    }
    // 内部存拍，显示层换算成小节号（第 1 小节起算）
    const aBar = this.barNumberAt(this.aBeat);
    // bBeat 落在小节末尾（= 下一小节起点），回显时应归到它所属的那一小节
    const bBar = this.barNumberAt(this.bBeat, true);
    $<HTMLInputElement>('follow-loop-a').value = String(aBar);
    $<HTMLInputElement>('follow-loop-b').value = String(bBar);
    this.syncConvertButton();
  }

  /**
   * 某拍位于第几小节（1 起算）。
   * atBarEnd=true 时，若该拍正好落在小节线上，归到前一小节——
   * 用于把「B 小节的末尾」正确回显成 B 而不是 B+1。
   */
  private barNumberAt(beat: number, atBarEnd = false): number {
    if (!this.song) return 1;
    // 在小节线表里找「起始拍 ≤ beat 的最后一根」，即当前拍所属的小节
    const starts = this.barStarts();
    let lo = 0;
    let hi = starts.length - 1;
    let found = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (starts[mid] <= beat + 1e-6) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    // 正好落在小节线上：默认算作下一小节；atBarEnd 时算作上一小节
    if (atBarEnd && found > 0 && Math.abs(starts[found] - beat) < 1e-6) {
      return found;
    }
    return found + 1;
  }

  /**
   * 「转成进行」浮动按钮的显隐：
   * 只有已导入 MIDI 且有可用音符时才出现；否则不占视觉空间。
   */
  private syncConvertButton(): void {
    const btn = $('follow-convert');
    const show = !!this.song && this.notes.length > 0;
    btn.classList.toggle('hidden', !show);
  }

  /**
   * 把当前 A–B 区间转成定制和弦进行。
   *
   * 区间语义：勾了循环就用 A–B，没勾就用整首（当前播放范围）。
   * 移调沿用全局移调量，保证生成的和弦与实际听到的一致。
   */
  private convertToProgression(): void {
    if (!this.song || this.notes.length === 0) {
      this.showToast?.('follow.import-a-midi-file');
      return;
    }
    const from = this.loopEnabled ? this.aBeat : 0;
    const to = this.loopEnabled ? this.bBeat : this.song.totalBeats;
    if (to - from < 0.5) {
      this.showToast?.('app.b-range-is-too');
      return;
    }
    // 区间上限 16 小节：超出时明确提示，而不是默默截断（截断会让用户以为转全了）
    const bars = this.barNumberAt(to) - this.barNumberAt(from);
    if (bars > MAX_CONVERT_BARS) {
      this.showToast?.('app.b-range-exceeds-bars', String(MAX_CONVERT_BARS));
      return;
    }
    const semitones = this.transposeSemitones?.() ?? 0;
    const result = convertSegmentToProgression(
      this.notes.map((n) => ({
        midi: n.midi,
        startBeat: n.startBeat,
        durationBeats: n.durationBeats,
        trackIndex: n.trackIndex,
      })),
      from,
      to,
      {
        semitones,
        name: '',
        bpm: this.song.suggestedBpm || this.song.initialBpm,
        mergeAdjacent: true,
        meterAt: (beat) => {
          const sig = timeSignatureAt(this.song as MidiSong, beat);
          return {
            beat: sig.beat,
            beatsPerBar: sig.beats * (4 / sig.beatType),
            meter: { numerator: sig.beats as 2, denominator: sig.beatType as 4 },
          };
        },
      }
    );
    if (!result.ok || !result.progression) {
      this.showToast?.('app.chords-detected-try');
      return;
    }
    this.onConverted?.(result);
  }

  private async start(fromBeat?: number, countIn = true): Promise<void> {
    if (this.playing || this.starting) return;
    if (!this.song || this.notes.length === 0) {
      this.setHint(t('follow.import-a-midi-file'));
      return;
    }
    // 从暂停恢复：目标琴键与已弹对的进度要接着用，不能清空
    const resumed = this.transport === 'paused';
    const token = ++this.startToken;
    this.starting = true;
    this.setTransport('starting');
    try {
      await this.engine.unlock(false);
    } catch {
      if (token === this.startToken) {
        this.setTransport('idle');
        this.setHint(t('follow.audio-engine-did'));
        this.starting = false;
      }
      return;
    }
    if (token !== this.startToken) return;
    this.starting = false;
    if (!this.song) return;
    this.haltAudio();
    if (!resumed) {
      this.keyboard.setTarget(null, null);
      this.resetJudgment();
      this.lastActiveSignature = '';
      $('follow-detected').classList.add('hidden');
    }
    this.clampLoop();
    this.cycleStart = this.loopEnabled
      ? this.aBeat
      : clamp(fromBeat ?? 0, 0, Math.max(0, this.song.totalBeats - 0.25));
    this.cycleEnd = this.loopEnabled ? this.bBeat : this.song.totalBeats;
    if (this.cycleEnd <= this.cycleStart) this.cycleEnd = this.song.totalBeats;
    // 勾选“节拍”时跟随顶栏 BPM；未勾选时严格按 MIDI 原速 × 速度滑块。
    // 两种情况都受 160 BPM 硬顶：判定窗口按固定毫秒设计，再快就只剩乱按。
    this.activeBpm = this.baseBpm();
    this.syncKeyboardTempo();

    const sig = timeSignatureAt(this.song, this.cycleStart);
    const beatsPerBar = sig.beats * (4 / sig.beatType);
    // 从暂停处继续、或播放中改速度/循环，都不再走预备拍
    const countInBeats = (countIn ? this.countInBars : 0) * beatsPerBar;
    const spb = 60 / this.activeBpm / this.effectiveSpeed();
    // 全局节拍器正在响：借鉴进行演示的对齐逻辑，先等到它的下一拍再起播，
    // 让预备拍与歌曲首拍都落在节拍器拍点上；此时由节拍器出声，不叠加滴答。
    const metroBeat = this.engine.nextMetronomeBeatTime();
    this.alignToMetronome = metroBeat !== null;
    this.countInStart = metroBeat ?? this.engine.getAudioTime() + 0.12;
    this.countInSpb = this.alignToMetronome ? 60 / this.engine.getMetronomeBpm() : spb;
    this.cycleOrigin = this.countInStart + countInBeats * this.countInSpb;
    // 从区间中段起播（暂停后继续、播放中改速度/循环）：时间轴锚点仍是 cycleStart，
    // 把原点按已走过的时长往前挪，播放头才会落在当前位置而不是跳回 A 小节。
    const resumeBeat = clamp(
      fromBeat ?? this.cycleStart,
      this.cycleStart,
      Math.max(this.cycleStart, this.cycleEnd - 0.02)
    );
    if (resumeBeat > this.cycleStart + 1e-6) {
      const offset =
        (secondsAtBeat(this.song, resumeBeat) - secondsAtBeat(this.song, this.cycleStart)) *
        this.tempoFactor() /
        this.effectiveSpeed();
      this.cycleOrigin -= offset;
    }
    this.nextEvent = this.firstIndexAtOrAfter(resumeBeat);
    this.previewBeat = resumeBeat;
    this.visualAudioTime = this.engine.getAudioTime();
    this.lastVisualPerf = performance.now();
    this.playing = true;
    this.setTransport('playing');

    // 预备拍：与歌曲首拍共用同一个音频时间原点；对齐节拍器时由节拍器自身出声
    if (!this.alignToMetronome) {
      for (let i = 0; i < Math.ceil(countInBeats - 1e-9); i++) {
        this.engine.scheduleFollowClick(this.countInStart + i * this.countInSpb, i % Math.max(1, Math.round(beatsPerBar)) === 0 ? 2 : 1);
      }
    }

    this.timer = window.setInterval(() => this.pump(), 25);
    this.raf = requestAnimationFrame(() => this.tick());
    this.pump();
  }

  /** 只掐掉音频与调度，不动目标琴键与判定进度 */
  private haltAudio(): void {
    this.playing = false;
    window.clearInterval(this.timer);
    this.timer = 0;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.engine.releaseAll();
  }

  private stopPlayback(resetBeat = true): void {
    this.haltAudio();
    this.keyboard.setTarget(null, null);
    this.resetJudgment();
    this.lastActiveSignature = '';
    $('follow-detected').classList.add('hidden'); // 停止后不再显示播放流的和弦
    this.setTransport('idle');
    if (resetBeat) {
      this.pausedBeat = this.loopEnabled ? this.aBeat : 0;
      this.previewBeat = this.pausedBeat;
      this.drawOverlay();
      this.updateText();
    }
  }

  /**
   * 顶栏节拍器 BPM 变化时调用。
   * 只有勾选“节拍”才生效；未勾选时严格使用 MIDI 原速，不受顶栏 BPM 影响。
   */
  syncTempo(): void {
    if (!this.song || !this.bindTempo) return;
    const next = this.baseBpm();
    if (this.starting) {
      this.activeBpm = next;
      this.syncKeyboardTempo();
      return;
    }
    if (!this.playing) {
      this.activeBpm = next;
      this.syncKeyboardTempo();
      this.updateText();
      return;
    }
    if (Math.abs(next - this.activeBpm) < 0.01) return;
    const beat = this.currentBeat();
    this.activeBpm = next;
    this.syncKeyboardTempo();
    this.stopPlayback(false);
    void this.start(beat, false);
  }

  /**
   * 播放基准 BPM：勾了“节拍”跟顶栏，否则用 MIDI 原速。
   * 两者都夹在 20–160：跟弹的判定窗口是固定毫秒，超过 160 BPM 只会变成乱按。
   */
  private baseBpm(): number {
    const raw = this.bindTempo
      ? this.bpmSource?.() ?? this.song?.initialBpm ?? 120
      : this.song?.initialBpm ?? 120;
    return clamp(Math.min(raw, FOLLOW_MAX_BPM), 20, FOLLOW_MAX_BPM);
  }

  /** 速度滑块上限：让「基准 BPM × 速度」不超过 160，取 5% 档位 */
  private maxSpeedPercent(): number {
    const percent = Math.floor((FOLLOW_MAX_BPM / this.baseBpm()) * 100 / 5) * 5;
    return clamp(percent, 50, 125);
  }

  /**
   * 全局节拍器状态变化：播放时强制勾选并锁定「跟随节拍器」，
   * 停止后恢复用户原来的选择，避免把临时强制态写回习惯。
   */
  setMetronomeRunning(running: boolean): void {
    const click = $<HTMLInputElement>('follow-click');
    if (!click) return;
    const wasPlaying = this.playing;
    if (running) {
      if (this.tempoForcedFrom === null) this.tempoForcedFrom = click.checked;
      click.checked = true;
      click.disabled = true;
      click.closest('.fc-toggle')?.classList.add('forced');
    } else {
      if (this.tempoForcedFrom !== null) {
        click.checked = this.tempoForcedFrom;
        this.tempoForcedFrom = null;
      }
      click.disabled = false;
      click.closest('.fc-toggle')?.classList.remove('forced');
    }
    this.syncTempoLock();
    if (wasPlaying) {
      const beat = this.currentBeat();
      this.stopPlayback(false);
      void this.start(beat, false);
    }
  }

  private firstIndexAtOrAfter(beat: number): number {
    let lo = 0;
    let hi = this.notes.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.notes[mid].startBeat < beat) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private effectiveSpeed(): number {
    return this.bindTempo ? 1 : this.speed;
  }

  /** 把跟弹的有效速度（activeBpm × 速度滑块，绑节拍时为 ×1）同步给键盘，换和弦动效跟着拍长走 */
  private syncKeyboardTempo(): void {
    this.keyboard.setTempo(this.activeBpm * this.effectiveSpeed());
  }

  /** “节拍”勾选时锁定速度滑块，避免同时存在两个速度源；
   *  同时把滑块上限收到 160 BPM 允许的档位，超出部分直接夹回 */
  private syncTempoLock(): void {
    const input = $<HTMLInputElement>('follow-speed');
    this.bindTempo = $<HTMLInputElement>('follow-click').checked;
    this.activeBpm = this.baseBpm();
    this.syncKeyboardTempo();
    const max = this.maxSpeedPercent();
    input.max = String(max);
    const current = Number(input.value) || 100;
    const value = clamp(current, 50, max);
    if (value !== current) {
      input.value = String(value);
      this.speed = value / 100;
    }
    input.disabled = this.bindTempo;
    const row = input.closest('.fc-speed');
    row?.classList.toggle('locked', this.bindTempo);
    if (row) {
      setI18nAttr(
        row as HTMLElement,
        'data-tip',
        max < 125 ? 'app.speed-is-capped' : 'app.playback-speed'
      );
    }
    $('follow-speed-label').textContent = this.bindTempo ? t('follow.locked') : `${value}%`;
  }

  /** MIDI 秒数 → 实际秒数的缩放：把 MIDI 初始速度对齐到顶栏 BPM，内部变速按比例保留 */
  private tempoFactor(): number {
    if (!this.song) return 1;
    return this.song.initialBpm / this.activeBpm;
  }

  private timeForBeat(beat: number): number {
    if (!this.song) return 0;
    const factor = this.tempoFactor();
    return this.cycleOrigin + (secondsAtBeat(this.song, beat) - secondsAtBeat(this.song, this.cycleStart)) * factor / this.effectiveSpeed();
  }

  private cycleEndTime(): number {
    return this.timeForBeat(this.cycleEnd);
  }

  private pump(): void {
    if (!this.playing || !this.song) return;
    const now = this.engine.getAudioTime();
    const endAt = this.cycleEndTime();
    if (now >= endAt) {
      if (!this.loopEnabled) {
        this.stopPlayback();
        return;
      }
      // 循环：下一圈继续使用同一条音频时间轴，避免累积漂移
      this.cycleOrigin = endAt;
      this.cycleStart = this.aBeat;
      this.cycleEnd = this.bBeat;
      this.nextEvent = this.firstIndexAtOrAfter(this.cycleStart);
      this.resetJudgment();
    }

    const horizon = now + 0.16;
    while (this.nextEvent < this.notes.length) {
      const note = this.notes[this.nextEvent];
      if (note.startBeat >= this.cycleEnd) break;
      const at = this.timeForBeat(note.startBeat);
      if (at > horizon) break;
      const endBeat = note.startBeat + note.durationBeats;
      const duration = Math.max(
        0.03,
        (secondsAtBeat(this.song, Math.min(endBeat, this.cycleEnd)) - secondsAtBeat(this.song, note.startBeat)) *
          this.tempoFactor() / this.effectiveSpeed()
      );
      this.engine.scheduleFollowNote(note.midi, at, duration, note.velocity);
      this.nextEvent++;
    }
    // 运行期不再补节拍点击：只在预备拍出声。
    // 用户若在控制舱手动开启节拍器，由全局节拍器自行发声。
  }

  /**
   * 逐帧推进视觉时钟：音频时钟在部分设备上按缓冲块跳变，直接拿来定位会让滚动看起来掉帧。
   * 这里用高精度帧间隔向前推，再向真实音频时间缓慢收敛；偏差过大（卡顿/切后台）就直接对齐。
   */
  private advanceVisualClock(): void {
    const audio = this.engine.getAudioTime();
    const perf = performance.now();
    if (this.lastVisualPerf <= 0) {
      this.visualAudioTime = audio;
      this.lastVisualPerf = perf;
      return;
    }
    const elapsed = Math.min(0.1, Math.max(0, (perf - this.lastVisualPerf) / 1000));
    this.lastVisualPerf = perf;
    this.visualAudioTime += elapsed;
    const drift = audio - this.visualAudioTime;
    if (Math.abs(drift) > 0.12) {
      this.visualAudioTime = audio;
    } else {
      this.visualAudioTime += drift * 0.08;
    }
  }

  private tick(): void {
    if (!this.playing) return;
    this.advanceVisualClock();
    // 一帧只读一次音频时钟，滚动、判定色、覆盖层、进度文案与琴键目标共用同一个拍点
    const beat = this.currentBeat();
    this.scrollWindow(beat);
    // 判定色带黄→绿渐变与红闪都依赖逐帧重绘；每帧只画窗口内可见的音符。
    this.drawRoll(beat);
    this.drawOverlay(beat);
    const frameMs = performance.now();
    if (frameMs - this.lastProgressPaint >= 100) {
      this.lastProgressPaint = frameMs;
      this.updateText(beat);
    }
    this.syncKeyboard(beat);
    this.raf = requestAnimationFrame(() => this.tick());
  }

  private currentBeat(): number {
    if (!this.playing || !this.song) return this.previewBeat;
    const now = this.visualAudioTime || this.engine.getAudioTime();
    if (now < this.cycleOrigin) return this.cycleStart;
    const elapsed = (now - this.cycleOrigin) * this.effectiveSpeed() / this.tempoFactor();
    const target = secondsAtBeat(this.song, this.cycleStart) + elapsed;
    return clamp(beatAtSeconds(this.song, target), this.cycleStart, this.cycleEnd);
  }

  /** 当前拍仍在发声的音符（带下标：左右手归属按音符下标索引） */
  private activeEntries(beat: number): Array<[number, MidiNote]> {
    const out: Array<[number, MidiNote]> = [];
    const from = this.firstIndexAtOrAfter(beat - this.maxNoteDurationBeats - 1e-6);
    for (let i = from; i < this.notes.length; i++) {
      const n = this.notes[i];
      if (n.startBeat > beat) break;
      if (n.startBeat + n.durationBeats > beat) out.push([i, n]);
    }
    return out;
  }

  /**
   * 琴键目标：左右手主题色 + （全局指法参考开启时）指号徽章。
   * 跟弹的黄/绿/红判定色只在卷帘上出现，琴键不再承担进度反馈。
   */
  private syncKeyboard(beatOverride?: number): void {
    const active = this.activeEntries(beatOverride ?? this.currentBeat());
    const lh: number[] = [];
    const rh: number[] = [];
    for (const [id, n] of active) {
      (this.handOf.get(id) === 'lh' ? lh : rh).push(n.midi);
    }
    lh.sort((a, b) => a - b);
    rh.sort((a, b) => a - b);
    const signature = `${lh.join(',')}|${rh.join(',')}`;
    if (signature === this.lastActiveSignature) return;
    this.lastActiveSignature = signature;
    // 走到下一个音：上一轮留下的错音红罩到此为止
    this.clearWrongKeys();
    const fing = this.showFingering?.() ? planFingering(lh, rh) : null;
    this.keyboard.setTarget(lh, rh, fing?.lh, fing?.rh, fing?.rhPositions);
    this.syncDetectedChord(active.map(([, note]) => note));
  }

  /** 全局「指法参考」切换：播放中或暂停中立即换一套徽章 */
  refreshFingering(): void {
    if (!this.playing && this.transport !== 'paused') return;
    this.lastActiveSignature = '';
    this.syncKeyboard();
  }

  /**
   * 当前播放音符的实时和弦识别：只反馈、不评分，和自由弹奏共用 detectPlayed。
   * 检测的是 MIDI 播放流而非用户按键，因此不依赖 app.held，也不占用额外布局。
   */
  private syncDetectedChord(active: MidiNote[]): void {
    const el = $('follow-detected');
    const detection = detectPlayed(active.map((n) => n.midi));
    if (!detection) {
      el.classList.add('hidden');
      el.textContent = '';
      el.style.removeProperty('--fam-hint');
      return;
    }
    el.textContent = detection.title;
    el.classList.remove('hidden');
    const fam = detection.quality ? familyOfQuality(detection.quality) : undefined;
    // 与卡片右上角的族色提示、② 色彩族细条、③ 品质描边共用同一档墨色：
    // 这行是 10px 小字落在浅底上，亮模式下主色对比度只有 1.4–3.6:1，必须走 --fam-ink
    if (fam) el.style.setProperty('--fam-hint', `var(--fam-ink-${fam})`);
    else el.style.removeProperty('--fam-hint');
  }

  /** 用户按下一个键（app.ts 已完成移调与发声）；播放中或暂停中都会判定。 */
  handleUserNoteOn(midi: number): void {
    if (!this.isJudging()) return;
    const beat = this.currentBeat();
    const matchedId = this.findMatch(midi, beat);
    if (matchedId >= 0) {
      // 已命中的同音仍在响时允许重复触键，刷新绿色渐变起点而不是误判为错音。
      this.hitNotes.set(matchedId, performance.now());
    } else {
      this.flashWrongKey(midi);
    }
    // 暂停时没有 rAF 循环，判定结果要主动落一帧才能看见
    this.repaintIfPaused();
  }

  /** 松键立即撤掉错音红罩；不松键则一直保留到下一个音（syncKeyboard 统一清理）。 */
  handleUserNoteOff(midi: number): void {
    this.keyboard.error(midi, false);
    this.repaintIfPaused();
  }

  private repaintIfPaused(): void {
    if (this.transport !== 'paused') return;
    this.drawRoll();
    this.drawOverlay();
  }

  private isJudging(): boolean {
    if (this.starting) return false;
    if (this.playing) return this.engine.getAudioTime() >= this.cycleOrigin;
    // 暂停状态判定照常工作：用户就是要停下来把这一拍的和弦按明白
    return this.transport === 'paused';
  }

  /**
   * 当前拍仍可参与判定的音符：允许略提前；发声期间和松键后的短宽限内都可补弹。
   * 长和弦不能只按起音瞬间匹配，否则用户晚半拍就再也弹不对。
   */
  private *judgeCandidates(beat: number): Generator<[number, MidiNote]> {
    const fromBeat = Math.max(this.cycleStart, beat - JUDGE_LOOKBACK_BEATS);
    let i = this.firstIndexAtOrAfter(fromBeat);
    for (; i < this.notes.length; i++) {
      const note = this.notes[i];
      if (note.startBeat >= this.cycleEnd) break;
      if (note.startBeat > beat + JUDGE_EARLY_BEATS) break;
      const openEnd = note.startBeat + note.durationBeats + JUDGE_RELEASE_GRACE_BEATS;
      if (beat >= note.startBeat - JUDGE_EARLY_BEATS && beat <= openEnd) {
        yield [i, note];
      }
    }
  }

  private findMatch(midi: number, beat: number): number {
    let best = -1;
    let bestDistance = Infinity;
    let bestIsHit = true;
    for (const [id, note] of this.judgeCandidates(beat)) {
      if (note.midi !== midi) continue;
      const isHit = this.hitNotes.has(id);
      const distance = Math.abs(note.startBeat - beat);
      // 优先匹配尚未弹对的音；同状态下取起音时间最近的一个。
      if (
        best === -1 ||
        (!isHit && bestIsHit) ||
        (isHit === bestIsHit && distance < bestDistance)
      ) {
        best = id;
        bestDistance = distance;
        bestIsHit = isHit;
      }
    }
    return best;
  }

  private flashWrongKey(midi: number): void {
    this.keyboard.error(midi, true);
    this.wrongFlashUntil = performance.now() + WRONG_FLASH_MS;
  }

  private clearWrongKeys(): void {
    this.keyboard.clearErrors();
  }

  private resetJudgment(): void {
    this.hitNotes.clear();
    this.wrongFlashUntil = 0;
    this.clearWrongKeys();
  }

  /** 卷帘音符块的判定覆盖色；返回 null 时沿用轨道原色。 */
  private noteJudgePaint(id: number, note: MidiNote, beat: number, now: number): string | null {
    if (!this.isJudging()) return null;
    const hitAt = this.hitNotes.get(id);
    if (hitAt !== undefined) {
      // 暂停时没有 rAF 逐帧推进，直接给终态绿色，别停在黄绿之间的渐变起点
      const t = this.playing ? Math.min(1, (now - hitAt) / HIT_TWEEN_MS) : 1;
      return mixRgb(COLOR_PENDING, COLOR_HIT, t);
    }
    const openEnd = note.startBeat + note.durationBeats + JUDGE_RELEASE_GRACE_BEATS;
    const active =
      beat >= note.startBeat - JUDGE_EARLY_BEATS && beat <= openEnd;
    if (!active) return null;
    if (now < this.wrongFlashUntil) return mixRgb(COLOR_PENDING, COLOR_WRONG, 0.82);
    // 轻微呼吸，提示“这里还没弹”，但不使用惩罚模式的强闪烁。
    const pulse = 0.82 + 0.1 * Math.sin(now / 210);
    return `rgba(${COLOR_PENDING[0]},${COLOR_PENDING[1]},${COLOR_PENDING[2]},${pulse})`;
  }

  private scrollWindow(beatOverride?: number): void {
    if (!this.song) return;
    const beat = beatOverride ?? this.currentBeat();
    const start = clamp(beat - this.windowBeats * 0.25, 0, Math.max(0, this.song.totalBeats - this.windowBeats));
    // 逐帧跟随（不再按半拍跳格）；实际重绘由 tick 统一驱动，避免一帧画两次。
    if (Math.abs(start - this.windowStart) < 0.001) return;
    this.windowStart = start;
  }

  /** 只在尺寸真正变化时量一次画布，避免每帧读取布局尺寸 */
  private measureCanvas(): void {
    const wrap = $('follow-canvas-wrap');
    const w = Math.max(1, wrap.clientWidth);
    const h = Math.max(1, wrap.clientHeight);
    if (w !== this.canvasW || h !== this.canvasH) {
      this.canvasW = w;
      this.canvasH = h;
    }
  }

  private resizeCanvas(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D): { w: number; h: number } {
    if (this.canvasW <= 0 || this.canvasH <= 0) this.measureCanvas();
    const w = this.canvasW;
    const h = this.canvasH;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w, h };
  }

  private draw(): void {
    this.drawRoll();
    this.drawOverlay();
    this.updateText();
  }

  private drawRoll(beatOverride?: number): void {
    const ctx = this.rollCtx;
    const { w, h } = this.resizeCanvas(this.roll, ctx);
    ctx.clearRect(0, 0, w, h);
    if (!this.song || this.notes.length === 0) return;

    const dark = document.documentElement.dataset.theme !== 'light';
    const grid = dark ? 'rgba(255,255,255,0.075)' : 'rgba(15,23,42,0.09)';
    const barGrid = dark ? 'rgba(255,255,255,0.16)' : 'rgba(15,23,42,0.2)';
    const text = dark ? 'rgba(226,232,240,0.6)' : 'rgba(51,65,85,0.65)';
    const lhColor = dark ? '#4a89dc' : '#2b5b84';
    const rhColor = dark ? '#18d2d8' : '#009ba0';
    const start = this.windowStart;
    const span = this.windowBeats;
    const total = Math.max(1, this.song.totalBeats);
    this.windowStart = clamp(start, 0, Math.max(0, total - span));
    const viewEnd = this.windowStart + span;

    const minMidi = this.minNoteMidi;
    const maxMidi = this.maxNoteMidi;
    const midiSpan = Math.max(12, maxMidi - minMidi);
    const yOf = (midi: number): number => ((maxMidi - midi) / midiSpan) * (h - 18) + 9;
    const xOf = (beat: number): number => ((beat - this.windowStart) / span) * w;
    const judgeBeat = beatOverride ?? (this.playing ? this.currentBeat() : this.previewBeat);
    const nowMs = performance.now();

    // 循环区间
    if (this.loopEnabled) {
      const x1 = xOf(this.aBeat);
      const x2 = xOf(this.bBeat);
      ctx.fillStyle = dark ? 'rgba(20,200,206,0.09)' : 'rgba(0,155,160,0.08)';
      ctx.fillRect(Math.max(0, x1), 0, Math.min(w, x2) - Math.max(0, x1), h);
    }

    // 拍线 / 小节线：普通拍合并成一条路径、小节线合并成一条路径，减少每帧 stroke 次数
    const sig = timeSignatureAt(this.song, this.windowStart);
    const barBeats = Math.max(1, sig.beats * (4 / sig.beatType));
    const firstBar = Math.floor(this.windowStart / barBeats) * barBeats;
    const barXs: Array<[number, string]> = [];
    ctx.strokeStyle = grid;
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    for (let b = firstBar; b <= viewEnd + 1e-6; b += 1) {
      if (b < 0 || b > total) continue;
      const x = xOf(b);
      if (x < -1 || x > w + 1) continue;
      if (Math.abs(b / barBeats - Math.round(b / barBeats)) < 1e-6) {
        barXs.push([x, String(Math.round(b / barBeats) + 1)]);
      } else {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
      }
    }
    ctx.stroke();
    if (barXs.length > 0) {
      ctx.strokeStyle = barGrid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const [x] of barXs) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
      }
      ctx.stroke();
      ctx.fillStyle = text;
      ctx.font = '10px system-ui, sans-serif';
      for (const [x, label] of barXs) ctx.fillText(label, x + 3, 11);
    }

    // 音符：只遍历窗口附近可能可见的区间，不再每帧扫描整首曲子
    const noteH = Math.max(3, Math.min(9, ((h - 18) / midiSpan) * 0.8));
    const from = this.firstIndexAtOrAfter(this.windowStart - this.maxNoteDurationBeats - 1e-6);
    for (let id = from; id < this.notes.length; id++) {
      const n = this.notes[id];
      if (n.startBeat > viewEnd) break;
      const x = xOf(n.startBeat);
      const nw = Math.max(2, (n.durationBeats / span) * w);
      if (x + nw < 0 || x > w) continue;
      const y = yOf(n.midi);
      const left = Math.max(0, x);
      const rw = Math.min(w, x + nw) - left;
      if (rw <= 0) continue;
      const radius = Math.min(3, noteH / 2, rw / 2);
      const isLeft = this.handOf.get(id) === 'lh';
      ctx.fillStyle = isLeft ? lhColor : rhColor;
      ctx.globalAlpha = 0.55 + n.velocity * 0.4;
      ctx.beginPath();
      ctx.roundRect(left, y - noteH / 2, rw, noteH, radius);
      ctx.fill();
      ctx.globalAlpha = 1;

      // 跟弹判定覆盖色：待弹黄 / 弹对由黄渐变绿 / 错音红闪。
      const judgeColor = this.noteJudgePaint(id, n, judgeBeat, nowMs);
      if (judgeColor) {
        ctx.fillStyle = judgeColor;
        ctx.beginPath();
        ctx.roundRect(left, y - noteH / 2, rw, noteH, radius);
        ctx.fill();
      }
    }
  }

  private drawOverlay(beatOverride?: number): void {
    const ctx = this.overlayCtx;
    const { w, h } = this.resizeCanvas(this.overlay, ctx);
    if (!this.song) {
      if (this.overlaySig !== '') {
        this.overlaySig = '';
        ctx.clearRect(0, 0, w, h);
      }
      return;
    }
    const start = this.windowStart;
    const span = this.windowBeats;
    const xOf = (beat: number): number => ((beat - start) / span) * w;
    const beat = beatOverride ?? this.currentBeat();
    const x = xOf(beat);
    const loopA = this.loopEnabled ? xOf(this.aBeat) : NaN;
    const loopB = this.loopEnabled ? xOf(this.bBeat) : NaN;
    // 播放头在滚动区间内通常固定在 25% 处；只要覆盖层内容没挪动，就不重画第二块画布
    const sig = `${w}|${h}|${x.toFixed(2)}|${this.loopEnabled ? `${loopA.toFixed(2)},${loopB.toFixed(2)}` : ''}`;
    if (sig === this.overlaySig) return;
    this.overlaySig = sig;
    ctx.clearRect(0, 0, w, h);
    if (x >= 0 && x <= w) {
      ctx.strokeStyle = 'rgba(20,200,206,0.9)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
      ctx.fillStyle = '#14c8ce';
      ctx.beginPath();
      ctx.moveTo(x - 4, 0);
      ctx.lineTo(x + 4, 0);
      ctx.lineTo(x, 6);
      ctx.closePath();
      ctx.fill();
    }
    if (this.loopEnabled) {
      ctx.strokeStyle = 'rgba(20,200,206,0.55)';
      ctx.lineWidth = 1;
      for (const px of [loopA, loopB]) {
        if (px < 0 || px > w) continue;
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, h);
        ctx.stroke();
      }
    }
  }

  private updateText(beatOverride?: number): void {
    const progress = $('follow-progress');
    const setProgress = (text: string): void => {
      if (progress.textContent !== text) progress.textContent = text;
    };
    if (!this.song) {
      setProgress(t('follow.file'));
      return;
    }
    if (this.playing) {
      const now = this.visualAudioTime || this.engine.getAudioTime();
      if (this.alignToMetronome && now < this.countInStart) {
        setProgress(t('app.aligning-to-the-next'));
        return;
      }
      if (now < this.cycleOrigin) {
        const remain = Math.max(1, Math.ceil((this.cycleOrigin - now) / this.countInSpb));
        setProgress(t('follow.count-in-beats-then', String(remain)));
        return;
      }
    }
    const beat = beatOverride ?? this.currentBeat();
    const sig = timeSignatureAt(this.song, beat);
    const barBeats = Math.max(1, sig.beats * (4 / sig.beatType));
    const bar = Math.floor(beat / barBeats) + 1;
    const beatInBar = ((beat % barBeats) + barBeats) % barBeats;
    setProgress(t('follow.bar-beat-beats',
      String(bar),
      beatInBar.toFixed(1),
      String(barBeats),
      String(Math.round(beat * 10) / 10),
      String(Math.round(this.song.totalBeats * 10) / 10)
    ));
  }

  /** 跟弹提示只承担错误/缺失反馈；空态与导入成功不占行 */
  private setHint(text: string): void {
    const el = $('follow-hint');
    el.textContent = text;
    el.classList.toggle('hidden', !text);
  }

  private renderEmpty(): void {
    this.builtinDemo = false;
    this.fileLabel = '';
    $('follow-file').textContent = t('follow.file-imported');
    $('follow-title').textContent = t('follow.play-along');
    $('follow-progress').textContent = t('follow.file');
    this.setHint('');
    this.populateTracks();
    this.draw();
  }
}
