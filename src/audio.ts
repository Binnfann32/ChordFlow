/**
 * ChordFlow 本地音频引擎：Fender Rhodes 采样 / 减法合成铜管 / 减法合成正弦波
 * 三种音色共用力度动态链路，并配合基于 AudioContext.currentTime 的前瞻调度节拍器。
 * - Rhodes 五力度层采样来自本地 /samples/rhodes-*.pack（jRhodes3d，CC BY-NC 4.0），零外部网络请求；
 * - setInterval 仅作轮询触发器，所有音符时间点均由音频时钟精确排程，无时钟漂移。
 * - 节拍类型（关 / 经典滴答 / Neo-Soul 摇摆 / 标准四四拍 / Trap 律动）：关档静默，
 *   滴答为正弦脉冲直连 destination，鼓组走原生 drumBus → compressor 支路，
 *   与滴答共用 ctx 绝对时钟触发，绕开键盘滤波与失真。
 */
import * as Tone from 'tone';
import { DrumMachine } from './drums';
import { NativeWavetableSynth, type NoteSource } from './nativeSynth';
import { DRUM_LOOP_BEATS, DRUM_PATTERNS, type MetronomeStyle } from './metronome';
import { midiToName } from './theory';
import {
  beatAccent,
  buildRhythmEvents,
  clampBeats,
  DEFAULT_METER,
  meterKey,
  previewSpec,
  secondsPerBeat,
  type Meter,
  type PreviewChord,
  type RhythmDynamicsContext,
} from './rhythm';
import type { ChordSpec } from './voicing';
import type { ProgressionDynamics } from './dynamics';
import type { AudioBufferMode, Timbre } from './state';
import { clampBpm } from './constants';
import { diag } from './diagLog';

export interface MetronomeCallbacks {
  onBeat: (beatInBar: number) => void;
  onChordBoundary: () => void;
  onLastBeatOfChord: () => void;
  /**
   * 和弦倒数第二拍（最后一拍的前一拍）：留给 UI 提前铺「下一个和弦」的预告。
   * 一拍提前量对跟拍的人不够用——看清虚线再找键位，两拍才勉强够抬手。
   * 单拍和弦（beats = 1）没有这一拍，不触发。
   */
  onChordApproach?: () => void;
  /** 起拍后的第一声真正发出：用于收起「对齐中」提示 */
  onFirstBeat?: () => void;
}

const LOOKAHEAD = 0.12; // 前瞻调度窗口（秒）
const POLL_INTERVAL = 25; // 轮询间隔（ms），仅用于检查调度窗口
/** 解锁时等 AudioContext 进入 running 的上限：macOS 换输出设备 / 唤醒后 resume 可能一直不返回 */
const RESUME_TIMEOUT_MS = 2500;
/** 采样索引 / pack 请求超时：本机静态服务正常几十毫秒返回，8 秒还没回来按网络失败处理，不能让加载闩锁永远挂着 */
const SAMPLE_FETCH_TIMEOUT_MS = 8000;
/** 单层解码超时：decodeAudioData 卡住时按该层失败处理，整包还能走重试 */
const SAMPLE_DECODE_TIMEOUT_MS = 15000;
/** 健康探测（GET /api/practice）超时：服务不在时连接被拒是毫秒级，2 秒足够区分「慢」与「不在」 */
const HEALTH_TIMEOUT_MS = 2000;
/** 判定本地服务不可达后，自动探测重连的间隔 */
const OFFLINE_PROBE_MS = 5000;
/** 采样包重试退避：每次重试前等待，共 4 次尝试（300ms / 1s / 3s） */
const SAMPLE_RETRY_DELAYS_MS = [300, 1000, 3000];
/** 整包解码并发上限：避免一次性上百个 decodeAudioData 抢占主线程 */
const SAMPLE_DECODE_CONCURRENCY = 8;
/** 单次加载整体看门狗：超时必须复位单飞闩锁，允许下一次交互重试，绝不永久卡在「加载中」 */
const SAMPLE_LOAD_WATCHDOG_MS = 45_000;
/** 演示中起拍的最小提前量：向前对齐到至少 40ms 之后的预览拍点，保证首拍能被精确排程 */
const ALIGN_LEAD = 0.04;
/** 变态判定错键滑音：先让错音以原音高响 50ms 被听见，再整体下滑一个八度（0.34s）后照常汇入总音轨 */
const WRONG_SLIDE_DELAY = 0.05;
const WRONG_SLIDE_SEMITONES = 12;
const WRONG_SLIDE_RAMP = 0.34;

/**
 * 音频缓冲策略：必须在任何 Tone 上下文 / 节点创建之前调用（Trainer 构造函数第一步）。
 * low 保持 Tone 默认的 interactive（本机实测 baseLatency ≈ 5ms）；
 * stable 请求 0.05s 的 AudioContext 缓冲（实测 baseLatency ≈ 50ms、outputLatency ≈ 70ms），
 * 给 MOTU UltraLite-mk5 这类默认缓冲偏小的声卡留出余量，避免按住时偶发欠载爆音。
 * AudioContext 创建后无法修改延迟档，因此切换配置后需要刷新 / 重启页面生效。
 */
let audioBufferConfigured = false;
export function configureAudioBuffer(mode: AudioBufferMode): void {
  if (audioBufferConfigured) return;
  audioBufferConfigured = true;
  if (mode === 'stable') {
    // Tone 的类型只声明了三档字符串，但浏览器原生 AudioContext 接受秒数；实测 0.05 会得到约 50ms 的 baseLatency
    Tone.setContext(new Tone.Context({ latencyHint: 0.05 as unknown as 'playback' }));
  }
}

/**
 * Tone 的 Transport 靠 Context 的 ticker 推进，ticker 默认用 blob: worker。
 * 桌面壳里 CSP 一旦拦掉 blob worker，Worker 构造不报错、也不会回退 setTimeout：
 * tick 一个都不来，Transport 永远原地不动——表现为「和弦进行只有画面没有声音」。
 * 这里实测一次 tick 数，没响就换成 setTimeout 时钟（对排程精度无影响，音头仍按绝对时间触发）。
 */
let clockProbed = false;

/**
 * 手动琴键七档等功率声像：以 88 键 A0(21)–C8(108) 为基准均分七段，
 * 低音区偏左、高音区偏右，中心档维持原声像。预览 / 启动音乐仍走中心档。
 */
const PAN_VALUES = [-0.9, -0.6, -0.3, 0, 0.3, 0.6, 0.9] as const;
const PAN_COUNT = PAN_VALUES.length;
const PAN_CENTER_BAND = 3;

/** 按音域把 MIDI 音号映射到 0~6 档；越界钳到两端 */
export function panBandForMidi(midi: number, low = 21, high = 108): number {
  const span = Math.max(1, high - low + 1);
  const band = Math.floor(((midi - low) * PAN_COUNT) / span);
  return Math.min(PAN_COUNT - 1, Math.max(0, band));
}

/**
 * Rhodes 采样清单：jRhodes3d stereo 五力度层实录。
 *
 * 编号方向与直觉相反：_5 = pp（最轻），_1 = ff（最重、作者称 "very hot" 的 bark 层）。
 * Tone.Sampler 按 velocity 线性选层，而原 SFZ 力度区间为 1-47 / 48-72 / 73-95 / 96-111 / 112-127
 * （非均匀），故用重复层近似：pp 占 2 槽，其余各 1 槽，共 6 槽。
 * 高音区原采样缺 _3 / _1，按 SFZ 映射复用 _4 / _2。
 * 七档 Sampler 共用同一批已解码 AudioBuffer，解码内存只占一份。
 */
const RHODES_PITCHES: Array<[note: string, id: number, layers: 5 | 4 | 3]> = [
  ['F1', 29, 5], ['B1', 35, 5], ['E2', 40, 5], ['A2', 45, 5], ['D3', 50, 5],
  ['G3', 55, 5], ['B3', 59, 5], ['D4', 62, 5], ['F4', 65, 5],
  ['B4', 71, 4], ['E5', 76, 4],
  ['A5', 81, 3], ['D6', 86, 3], ['G6', 91, 3], ['C7', 96, 3],
];
const RHODES_SAMPLES: Record<string, string[]> = Object.fromEntries(
  RHODES_PITCHES.map(([note, id, count]) => {
    const file = (layer: number) => `A_${String(id).padStart(3, '0')}__${note}_${layer}-ST.ogg`;
    const mf = count >= 5 ? 3 : 4; // 缺 _3 时按 SFZ 复用 _4
    const ff = count >= 4 ? 1 : 2; // 缺 _1 时按 SFZ 复用 _2
    return [note, [5, 5, 4, mf, 2, ff].map(file)];
  })
);
const RHODES_PACK = 'rhodes';

/**
 * DX7 E.Piano 1 采样清单：FreePats fm-piano1（Hexter 渲染的 DX7 E.Piano 1），CC0 公共领域。
 * 12 个采样点（每 6 半音一个，覆盖 MIDI 27–98）+ 3 力度层（v60 / v80 / v100）。
 * 原 SFZ 力度区间：v60=0–69、v80=70–109、v100=110–127；用重复槽近似非均匀分布（7 槽）：
 * v60 占 4 槽、v80 占 2 槽、v100 占 1 槽，与 VelocityLayeredSampler 的线性选层匹配。
 * 单声道采样，与原 Rhodes 一样接入七档 Panner，由琴键位置决定声像。
 * 文件名中的 # 已改为 s（避免 URL fragment 截断），音名 key 仍用 Tone 可识别的 F#。
 */
const DX7_NOTES = ['F#1', 'C2', 'F#2', 'C3', 'F#3', 'C4', 'F#4', 'C5', 'F#5', 'C6', 'F#6', 'C7'];
const DX7_SAMPLES: Record<string, string[]> = Object.fromEntries(
  DX7_NOTES.map((note) => {
    const stem = note.replace('#', 's');
    return [note, [0, 0, 0, 0, 1, 1, 2].map((i) => `${stem}v${[60, 80, 100][i]}.ogg`)];
  })
);
const DX7_PACK = 'dx7';

export type AudioStatus = 'idle' | 'loading' | 'ready' | 'error' | 'offline';

/** 采样失败分类：network = 连不上本地服务；http = 服务在线但返回非 2xx；decode = 字节拿到但解不开 */
export type SampleFailureKind = 'network' | 'http' | 'decode';

export interface SampleLoadReport {
  /** 已开始解码的采样层数 / 成功的层数（两包合计） */
  attempted: number;
  loaded: number;
  firstError: string;
  /** 每个失败采样包各自的分类与报错：区分「服务不在」与「音色本身坏」 */
  packs: Record<string, { kind: SampleFailureKind; error: string }>;
  /** 失败后对本地服务的连通性探测：null 表示未探测，false 表示服务不可达（offline） */
  serviceReachable: boolean | null;
}

/** 样本接口返回非 2xx：与网络不可达区分开 */
class HttpStatusError extends Error {
  constructor(
    public status: number,
    public file: string
  ) {
    super(`HTTP ${status} ${file}`);
    this.name = 'HttpStatusError';
  }
}

export type VelocityCurve = 'soft' | 'linear' | 'hard';

/**
 * 各音色的滤波与低频策略。
 *
 * 各音色共用同一条低通链，若共用一套参数，Rhodes 的钟鸣泛音（2~4kHz）会被削到 1kHz 以下，
 * 最后都变成"闷闷的单音"——音色差异全丢、听起来像同一个乐器。
 *
 * 截止频率约束：基准高于 5.5kHz（不砍音色自身的高频特征），
 * 随力度单调升高，最重音封顶 16kHz（48kHz 采样下仍在 Nyquist 之内）。
 * 铜管自身的明亮起音由每声部独立低通负责，共享链只做轻修色；
 * 音色之间的差异改由共振 Q、低频搁架与失真量承担。
 */
interface TimbreTone {
  /** 滤波基准截止（Hz）：轻触时的最低截止 */
  base: number;
  /** 稳态截止增量：base + v^1.8 × steady（最重音 = base + steady = 上限） */
  steady: number;
  /** 触键瞬间的截止增量：base + v^2.2 × peak（最重音 = base + peak = 上限） */
  peak: number;
  /** 低频搁架增益（dB）：只对采样电钢的厚重低频有意义 */
  shelf: number;
  /** 低通共振：略抬高频存在感 */
  q: number;
  /** 低通斜率：模拟软垫音色用 24dB/oct，其余保持 12dB/oct */
  rolloff: 12 | 24;
}

/** 截止上限：三个音色统一封顶 16kHz */
const CUTOFF_MAX = 16000;
/** 常规音色的基准截止（轻触时的最低值） */
const CUTOFF_BASE = 5500;
/** 启动音乐的和弦纹理：扫弦 / 柱式 / 分解 */
type JingleTexture = 'strum' | 'block' | 'arp';

interface JingleChord {
  notes: string[];
  texture: JingleTexture;
  /** 力度基准（0~1），各音按纹理轻微递增或递减 */
  velocity: number;
  /** 显式逐音力度：用于需要情感起伏的分解乐句，存在时覆盖 velocity 曲线 */
  velocities?: number[];
  /** 音符错开间隔（秒），仅 strum / arp 使用 */
  gap?: number;
  /** 本和弦占用拍数，默认 2 */
  beats?: number;
  /** 柱式和弦的持续拍数，默认 0.6 */
  hold?: number;
}

const TIMBRE_TONE: Record<Timbre, TimbreTone> = {
  // Rhodes：五层采样已自带完整明暗动态，滤波只做轻量修色，不再承担力度主力
  rhodes: { base: 6500, steady: 2000, peak: 3000, shelf: -2.5, q: 0.9, rolloff: 12 },
  // 减法铜管：明暗与起音包络由每声部低通负责，共享链只做轻修色，避免与声部包络叠加过亮
  brass: { base: 6200, steady: 5800, peak: 0, shelf: 0, q: 0.7, rolloff: 12 },
  // 正弦软垫：低 Q 的 24dB/oct 缓坡 + 少量低频搁架，少一点谐振峰、多一点低频肉感
  sine: { base: 850, steady: 2800, peak: 3200, shelf: 1.2, q: 0.85, rolloff: 24 },
  // DX7 E.Piano 1：采样自带 FM 金属高频，滤波只做轻修色；保留一点失真增强 80s 质感
  dx7ep: { base: 7200, steady: 2600, peak: 3600, shelf: -2, q: 1.1, rolloff: 12 },
  // Moog 电钢：每声部滤波包络已负责起音亮度，共享链只做温暖修色，不顶到高频
  moogep: { base: 3200, steady: 4000, peak: 2400, shelf: -3, q: 1.1, rolloff: 12 },
};

/**
 * 力度层采样器：Tone 15.x 的 Sampler 每音只支持单个 buffer，
 * 这里用 N 个共享同一批解码 buffer 的单层 Sampler 实现 velocity → 层路由。
 * 传入的 velocity 是 gainCurve 输出（rhodes 0.45~1.0），反推归一化力度后选层；
 * 同一音的 attack/release 固定在同一层，避免松键落到别的采样上。
 */
class VelocityLayeredSampler implements NoteSource {
  private layers: Tone.Sampler[];
  private noteLayer = new Map<string, number>();

  constructor(
    buffers: Record<string, AudioBuffer[]>,
    output: Tone.InputNode,
    release: number,
    volume: number
  ) {
    const slots = Math.max(...Object.values(buffers).map((arr) => arr.length));
    this.layers = Array.from({ length: slots }, (_, slot) => {
      const urls: Record<string, AudioBuffer> = {};
      for (const [note, arr] of Object.entries(buffers)) urls[note] = arr[slot];
      return new Tone.Sampler({ urls, release, attack: 0.002, volume }).connect(output);
    });
  }

  private layerOf(velocity: number): number {
    const v = Math.min(1, Math.max(0, (velocity - 0.45) / 0.55));
    return Math.min(this.layers.length - 1, Math.floor(v * this.layers.length));
  }

  triggerAttack(note: string, time?: number, velocity = 1): void {
    const idx = this.layerOf(velocity);
    this.noteLayer.set(note, idx);
    this.layers[idx].triggerAttack(note, time, velocity);
  }

  triggerRelease(note: string, time?: number): void {
    const idx = this.noteLayer.get(note) ?? this.layers.length - 1;
    this.noteLayer.delete(note);
    this.layers[idx].triggerRelease(note, time);
  }

  triggerAttackRelease(note: string, duration: number, time?: number, velocity = 1): void {
    // 演示排程的释放时间由 duration 独立决定，不写 noteLayer，避免多事件互相覆盖
    this.layers[this.layerOf(velocity)].triggerAttackRelease(note, duration, time, velocity);
  }

  releaseAll(): void {
    for (const s of this.layers) s.releaseAll();
    this.noteLayer.clear();
  }

  /**
   * 变态判定错键滑音：把这一颗音整体向下滑（playbackRate 指数下滑，像磁带被拽慢的降调），
   * 只取刚触发的那一颗 ToneBufferSource，其余延音不受影响。
   */
  bendDown(note: string, time: number, semitones: number, ramp: number): void {
    const idx = this.noteLayer.get(note) ?? this.layers.length - 1;
    const sampler = this.layers[idx] as unknown as {
      _activeSources?: Map<number, Tone.ToneBufferSource[]>;
    };
    const midi = Tone.Frequency(note).toMidi();
    const sources = sampler._activeSources?.get(midi);
    const src = sources?.[sources.length - 1];
    if (!src) return;
    const rate = src.playbackRate;
    const base = Number(rate.getValueAtTime(time));
    if (!(base > 0)) return;
    const target = Math.max(0.05, base * Math.pow(2, -semitones / 12));
    const end = time + Math.max(0.02, ramp);
    rate.cancelScheduledValues(time);
    rate.setValueAtTime(base, time);
    rate.exponentialRampToValueAtTime(target, end);
  }

  get loaded(): boolean {
    return this.layers.every((s) => s.loaded);
  }
}

/**
 * MIDI 力度曲线重映射（1-127 → 1-127）：
 * - soft：平方根曲线抬高轻弹数值，适合半配重键盘（轻触即响）；
 * - linear：标准线性响应；
 * - hard：平方曲线抑制误触，适合重配重电钢。
 */
export function applyVelocityCurve(velocity: number, curve: VelocityCurve): number {
  const v = Math.min(1, Math.max(0, velocity / 127));
  const mapped = curve === 'soft' ? Math.sqrt(v) : curve === 'hard' ? v * v : v;
  return Math.round(Math.max(1, mapped * 127));
}

/** dB → 线性幅度：乐器总线电平以 dB 存储，写入 Tone.Gain 时统一换算 */
function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

export class AudioEngine {
  /** 七档乐器实例与等功率声像节点；第 3 档为中心，供预览 / 启动音乐复用 */
  private panBands: Tone.Panner[] = [];
  private samplers: Array<VelocityLayeredSampler | null> = Array.from({ length: PAN_COUNT }, () => null);
  /** DX7 E.Piano 1 采样：单声道采样接七档 Panner，由琴键位置决定声像 */
  private dx7Samplers: Array<VelocityLayeredSampler | null> = Array.from({ length: PAN_COUNT }, () => null);
  /** 减法铜管 / 正弦软垫 / 模拟电钢：原生 Web Audio 合成器，空闲时零音频节点、零定时器 */
  private brass: NativeWavetableSynth | null = null;
  private sines: NativeWavetableSynth | null = null;
  private moogEps: NativeWavetableSynth | null = null;
  /** 按住的音归属哪一档，松键时释放在同一实例上 */
  private noteBands = new Map<number, number>();
  private timbre: Timbre = 'rhodes';
  private velocityFilter: Tone.Filter | null = null;
  private lowShelf: Tone.Filter | null = null;
  private distortion: Tone.Distortion | null = null;
  /** 键盘总线 chorus：只挂在 lowShelf → compressor 之间，鼓总线直挂 compressor 不受影响 */
  private chorus: Tone.Chorus | null = null;
  /** 乐器总线电平：挂在 chorus 之后、compressor 之前，涵盖键盘、示范音与启动音乐 */
  private instrumentBus: Tone.Gain | null = null;
  private compressor: Tone.Compressor | null = null;
  private limiter: Tone.Limiter | null = null;
  private meter: Tone.Meter | null = null;
  /** 鼓组引擎：unlock 建主链时创建（只含一个 Gain 总线），合成器本体在首次鼓点时懒加载 */
  private drumMachine: DrumMachine | null = null;
  /** 鼓组总线电平（dB）：音频未解锁时先记住，建链时下发给 DrumMachine */
  private drumLevelDb = -8;
  /** 乐器总线电平（dB）：音频未解锁时先记住，建链时写入 instrumentBus */
  private instrumentLevelDb = -1.5;
  /** 当前节拍类型档位（默认关，零节拍 / 鼓组开销） */
  private metroStyle: MetronomeStyle = 'off';
  private statusCb: ((s: AudioStatus) => void) | null = null;
  /** 最近一次采样加载的明细：给红灯提示一句话说清「几个文件没解开、第一个报什么错」 */
  loadReport: SampleLoadReport | null = null;
  private chainBuilt = false;
  private loadingSamples = false;
  /** 在途加载期间用户又切到另一采样音色：记录待补载意图，当前任务收尾后立即接力加载 */
  private pendingSampleEnsure = false;
  private loadPromise: Promise<void> | null = null;
  private packFailed = { rhodes: false, dx7: false };
  private lastSampleAttemptAt = 0;
  /** 本地服务不可达（/samples 与 /api/practice 都连不上）：与音色解码失败分开上报，并自动探测恢复 */
  private offline = false;
  private probePromise: Promise<boolean> | null = null;
  private lastProbeAt = 0;
  private probeTimer = 0;
  private offlineListenersBound = false;
  /** 后台 standby（多标签单音频实例）：非主标签不发声、不解码采样 */
  private standby = false;
  private currentLoadCancel: { cancelled: boolean } | null = null;
  private unlockInFlight = false;
  /** 并发解锁的等待队列：点击节拍器时若全局 pointerdown 已在解锁，需等它真正完成再判定就绪 */
  private unlockWaiters: Array<() => void> = [];
  private pendingJingle = false;
  /** 用户配置：首次交互是否播放启动欢迎曲（默认开，可持久化关闭） */
  private startupJingleEnabled = true;
  /** 进行演示进行中：启动音乐不得触碰 Transport，否则会清掉已排程的演示音符导致概率性失声 */
  private previewActive = false;
  private jinglePlayed = false;
  private jingleUntil = 0;
  private jingleIds: number[] = []; // Transport 调度事件 id（跳过时整体撤销尚未发声的音符）
  private skipGraceUntil = 0; // 跳过后的输入宽限：防止跳过键又被当作弹奏输入
  private jingleCb: ((playing: boolean, blocking: boolean) => void) | null = null;

  // 节拍器状态
  private metro = {
    enabled: false,
    bpm: 65,
    beats: 4, // 当前和弦持续拍数
    meter: { ...DEFAULT_METER }, // 当前和弦拍号
    nextTime: 0,
    beatInBar: 0,
    beatInChord: 0,
    /** 鼓组独立 8 拍循环位置：与小节拍 / 和弦拍解耦 */
    drumStep: 0,
    skipFirstBoundary: false,
    /** 本次起拍的首声尚未发出（对齐等待期也为 true） */
    pendingFirstBeat: false,
    timer: 0 as unknown as ReturnType<typeof setInterval>,
  };

  private callbacks: MetronomeCallbacks | null = null;

  setMetronomeCallbacks(cb: MetronomeCallbacks): void {
    this.callbacks = cb;
  }

  setStatusCallback(cb: (s: AudioStatus) => void): void {
    this.statusCb = cb;
  }

  /** 切换演奏/演示音色；切换时立即释放旧音色上正在持续的所有档位 */
  setTimbre(timbre: Timbre): void {
    if (timbre === this.timbre) return;
    this.forEachActiveInstrument((inst) => inst.releaseAll());
    this.noteBands.clear();
    this.timbre = timbre;
    this.ensureInstrument();
    this.applyTimbreTone();
    this.ensureSamplesForCurrent();
  }

  /** 兜底停止当前音色的所有延音（模式切换 / 页面失焦 / 设备热插拔时调用） */
  releaseAll(): void {
    this.forEachActiveInstrument((inst) => inst.releaseAll());
    this.noteBands.clear();
  }

  /** 遍历当前音色全部七档乐器 */
  private forEachActiveInstrument(fn: (inst: NoteSource) => void): void {
    if (this.timbre === 'brass') {
      if (this.brass) fn(this.brass);
      return;
    }
    if (this.timbre === 'sine') {
      if (this.sines) fn(this.sines);
      return;
    }
    if (this.timbre === 'moogep') {
      if (this.moogEps) fn(this.moogEps);
      return;
    }
    const arr = this.timbre === 'dx7ep' ? this.dx7Samplers : this.samplers;
    for (const inst of arr) if (inst) fn(inst as unknown as NoteSource);
  }

  /**
   * 按需创建当前音色乐器（懒加载）。
   * 铜管 / 正弦 / Moog 电钢都由原生合成器承载，构造不建振荡器；
   * 仍然保持只在切到该音色时才建七档，Rhodes 用户零额外开销。
   */
  private ensureInstrument(): void {
    if (!this.panBands.length) return; // 链条尚未建立（音频未解锁），等 unlock 时再补建
    if (this.timbre === 'brass') this.createBrass();
    if (this.timbre === 'sine') this.createSine();
    if (this.timbre === 'moogep') this.createMoogEP();
    this.applyTimbreTone();
  }

  /**
   * Minimoog 风格减法铜管：两路锯齿波微失谐 → 每声部独立低通 → 音量包络。
   *
   * 滤波器包络是铜管音色的核心：起音 22ms 内从较低截止冲向明亮峰值（"blat"），
   * 再在 220ms 内回落到由力度决定的温暖稳态；松键时截止同步降到 350Hz，
   * 避免模拟合成器常见的高频拖尾。两路锯齿 spread 14 cents 产生自然的拍频厚度。
   *
   * 每声部 2 振荡器 + 1 低通 + 1 增益，随 keyDown 建立、随 release 自动回收；
   * 滤波器是每声部自己的 AudioParam，因此快速和弦不会互相覆盖包络。
   */
  private createBrass(): void {
    if (this.brass || !this.panBands.length) return;
    this.brass = new NativeWavetableSynth({
      ctx: this.ctx,
      // 声像已由每个声部的 StereoPanner 处理，合成器统一汇入中心声像档的输入节点
      destination: this.panBands[PAN_CENTER_BAND].input as unknown as AudioNode,
      oscillatorType: 'sawtooth',
      // Minimoog BRASS patch：三把锯齿，中间一把基准音，另两把 +5¢ / −6¢ 拍频
      detunes: [0, 5, -6],
      spread: 6, // 正弦软垫仍用两路 spread；brass 有 detunes 时此项被忽略
      // 总尾长仍约 0.28s：前 100ms 缓冲保住亮度，余下 0.18s 快速收干净
      envelope: { attack: 0.012, decay: 0.12, sustain: 0.78, release: 0.18, releaseTail: 0.1 },
      volume: -12,
      filter: {
        // Q 随力度变化：轻弹 3.0 无共振峰 = 真正的「闷」，重击 4.5 只留一点鼻音
        qMin: 3.0,
        qMax: 4.5,
        // 峰值截止：轻弹 260Hz 闷住、重击 4300Hz（原 5760 收约 25%，泛音不再顶到 4kHz）
        peakMin: 260,
        peakMax: 4300,
        // 稳态始终低于峰值：轻弹 180Hz、重击 2900Hz（原 3840 收约 25%）
        sustainMin: 180,
        sustainMax: 2900,
        attack: 0.03,
        decay: 0.288,
        releaseBase: 200,
      },
    });
  }

  /**
   * 模拟减法软垫：双正弦微失谐产生柔和拍频与立体声相位流动。
   * 偶次谐波占主导（2/4/6 次）带来暖厚与甜润，奇次只留一点点辨识度；
   * 柔化起音与长衰减、释音让尾韵自然晕开，不再靠重击高次谐波撑亮度。
   */
  private createSine(): void {
    if (this.sines || !this.panBands.length) return;
    this.sines = new NativeWavetableSynth({
      ctx: this.ctx,
      destination: this.panBands[PAN_CENTER_BAND].input as unknown as AudioNode,
      // 偶次谐波为主：2 次添厚度，4/6 次带一点柔亮；奇次压低，避免管风琴味
      partials: [1, 0.24, 0.1, 0.055, 0.03, 0.015],
      // 重击专属层：只给一点丝滑的空气感，幅度收着，不做金属泛音
      brightPartials: [0, 0.18, 0.12, 0.07, 0.045, 0.028, 0.018, 0.012, 0.008, 0.005, 0.003, 0.002],
      brightMax: 0.24,
      // 轻微失谐保持声场流动，不做明显拍频
      spread: 7,
      // 起音柔和、衰减更缓、保持更高：按住时音腹更满，松键后约 1s 余韵
      envelope: { attack: 0.03, decay: 0.9, sustain: 0.46, release: 0.95, releaseTail: 0.12 },
      volume: -13,
    });
  }

  /**
   * Moog 风格模拟电钢琴：柔和温暖、带模拟味的电钢质感，为和弦练习与伴奏铺底。
   *
   * 音色要点：
   * - 基频为主、少量 2/3/4… 次谐波，构成电钢钉（tine）式柔亮泛音；
   * - 两路波形 spread 7 cents 微失谐，产生模拟拍频与厚度；
   * - 力度映射覆盖整个动态范围：轻弹保持原有柔和，重击同时打开低通（钉音
   *   1.2k~9.6kHz、琴体 900~6kHz）并混入高次谐波层，亮度与层次一起上来；
   * - 映射用 1.2 次曲线，轻弹端变化很小、重击端才明显发力，全程连续无跳变；
   * - 总尾长仍约 1.25s：松键后 100ms 琴体余韵缓冲，再进入 1.15s 衰减。
   */
  private createMoogEP(): void {
    if (this.moogEps || !this.panBands.length) return;
    this.moogEps = new NativeWavetableSynth({
      ctx: this.ctx,
      destination: this.panBands[PAN_CENTER_BAND].input as unknown as AudioNode,
      partials: [1, 0.18, 0.1, 0.05, 0.028, 0.014, 0.007],
      // 重击专属层：从三次谐波起的细碎高频，轻弹时混入量为 0
      brightPartials: [0, 0, 0.34, 0.24, 0.18, 0.14, 0.1, 0.07, 0.05, 0.04, 0.03, 0.02],
      brightMax: 0.45,
      spread: 7,
      envelope: { attack: 0.006, decay: 1.6, sustain: 0.28, release: 1.15, releaseTail: 0.1 },
      volume: -11,
      filter: {
        qMin: 0.8,
        qMax: 2.2,
        // 峰值 900→7200（原 1200→9600 两端各收 25%，跨度仍 8 倍）
        // 稳态 650→4500（原 900→6000 同比例收，动态不压缩）
        peakMin: 900,
        peakMax: 7200,
        sustainMin: 650,
        sustainMax: 4500,
        attack: 0.008,
        decay: 0.7,
        releaseBase: 420,
        // 1.2→1.6：同一力度下滤波开度更低，轻弹更闷、重击才推开亮度
        mapExp: 1.6,
      },
    });
  }

  getTimbre(): Timbre {
    return this.timbre;
  }

  /**
   * 切换音频输出设备（Chrome / Edge 110+ 的 AudioContext.setSinkId）。
   * 空 id 回到系统默认；不支持或设备失效时返回 false，由调用方保留原选择并提示。
   */
  async setAudioOutput(deviceId: string): Promise<boolean> {
    const ctx = this.ctx as AudioContext & { setSinkId?: (sinkId: string) => Promise<void> };
    if (typeof ctx.setSinkId !== 'function') return false;
    try {
      await ctx.setSinkId(deviceId);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 输出总线峰值电平（dB）：取自压缩器与限幅器之间的电平表。
   * 用于自检输出是否逼近 0dB 削波线（返回 -Infinity 表示尚未初始化）。
   */
  getOutputLevel(): number {
    const m = this.meter;
    if (!m) return -Infinity;
    const v = m.getValue();
    return Array.isArray(v) ? Math.max(...v) : v;
  }

  /**
   * 调试用：以 8ms 间隔记录输出峰值 dB，用于定位按键后瞬态伪影出现的时间点。
   * 会自动等待音频主链建立（电平不再是 -Infinity）才开始计时，
   * 因此先执行 window.__cap = engine.debugCapture()，再点「开启声音」并弹一个音即可。
   */
  debugCapture(ms = 1200): Promise<Array<[number, number]>> {
    const rows: Array<[number, number]> = [];
    return new Promise((resolve) => {
      const started = performance.now();
      let t0 = 0;
      const id = window.setInterval(() => {
        const level = this.getOutputLevel();
        if (!t0) {
          if (!Number.isFinite(level)) {
            if (performance.now() - started > 8000) {
              window.clearInterval(id);
              resolve(rows);
            }
            return;
          }
          t0 = performance.now();
        }
        const t = performance.now() - t0;
        rows.push([Math.round(t), Number(level.toFixed(2))]);
        if (t >= ms) {
          window.clearInterval(id);
          resolve(rows);
        }
      }, 8);
    });
  }

  /** 默认取中心档，供预览 / 启动音乐等不跟随琴键位置的声音使用 */
  private activeInstrument(band = PAN_CENTER_BAND): NoteSource | null {
    if (this.timbre === 'brass') return this.brass;
    if (this.timbre === 'sine') return this.sines;
    if (this.timbre === 'moogep') return this.moogEps;
    const arr = this.timbre === 'dx7ep' ? this.dx7Samplers : this.samplers;
    return (arr[band] as unknown as NoteSource) ?? null;
  }

  private isSampledTimbre(): boolean {
    return this.timbre === 'rhodes' || this.timbre === 'dx7ep';
  }

  private hasSamplesFor(timbre: Timbre = this.timbre): boolean {
    if (timbre === 'rhodes') return !!this.samplers[PAN_CENTER_BAND]?.loaded;
    if (timbre === 'dx7ep') return !!this.dx7Samplers[PAN_CENTER_BAND]?.loaded;
    return true; // 合成器音色不依赖采样
  }

  /** 根据当前音色与采样加载进度上报状态：合成器与已就绪采样绝不被另一组采样失败连累 */
  private reportStatus(): void {
    if (!this.isSampledTimbre() || this.hasSamplesFor()) {
      this.statusCb?.('ready');
      return;
    }
    if (this.loadingSamples) {
      this.statusCb?.('loading');
      return;
    }
    if (this.offline) {
      this.statusCb?.('offline');
      return;
    }
    const failed = this.timbre === 'rhodes' ? this.packFailed.rhodes : this.packFailed.dx7;
    this.statusCb?.(failed ? 'error' : 'loading');
  }

  /**
   * 探一次本地服务是否可达：只要请求拿到响应（哪怕 4xx/5xx）就算在线；
   * 连接被拒 / 超时 / 网络错误才算不可达。用来把「服务没在跑」从「音色加载失败」里拆出来。
   */
  private probeService(): Promise<boolean> {
    if (this.probePromise) return this.probePromise;
    this.lastProbeAt = performance.now();
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), HEALTH_TIMEOUT_MS);
    this.probePromise = fetch('/api/practice', { cache: 'no-store', signal: ctrl.signal })
      .then((res) => {
        void res.arrayBuffer().catch(() => {});
        return true;
      })
      .catch(() => false)
      .finally(() => {
        window.clearTimeout(timer);
        this.probePromise = null;
      });
    return this.probePromise;
  }

  /** 离线期间定时探测；顺带在窗口回到前台 / 重新获得焦点 / 网络恢复时立刻探一次 */
  private scheduleOfflineProbe(): void {
    if (!this.offlineListenersBound) {
      this.offlineListenersBound = true;
      const kick = (): void => {
        if (!this.offline) return;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        if (this.loadingSamples) return;
        void this.checkServiceAndRecover();
      };
      window.addEventListener('focus', kick);
      document.addEventListener('visibilitychange', kick);
      window.addEventListener('online', kick);
    }
    if (this.probeTimer) return;
    this.probeTimer = window.setTimeout(() => {
      this.probeTimer = 0;
      if (this.offline && !this.loadingSamples) void this.checkServiceAndRecover();
    }, OFFLINE_PROBE_MS);
  }

  private clearOfflineProbe(): void {
    if (this.probeTimer) {
      window.clearTimeout(this.probeTimer);
      this.probeTimer = 0;
    }
  }

  /** 服务恢复后立刻补载缺失的采样；仍在离线则继续按间隔探测 */
  private async checkServiceAndRecover(): Promise<void> {
    const ok = await this.probeService();
    if (!ok) {
      this.offline = true;
      this.scheduleOfflineProbe();
      this.reportStatus();
      return;
    }
    this.offline = false;
    this.clearOfflineProbe();
    this.lastSampleAttemptAt = 0;
    if (this.chainBuilt && this.isSampledTimbre() && !this.hasSamplesFor() && !this.loadingSamples) {
      void this.loadSamples();
    } else {
      this.reportStatus();
    }
  }

  /** 多标签单实例：本页让出音频主控权时暂停上下文并取消正在进行的采样加载 */
  enterStandby(): void {
    if (this.standby) return;
    this.standby = true;
    this.releaseAll();
    // 不取消正在下载/解码的采样：它不发声，完成后可复用，避免切标签导致半包重来
    try {
      const raw = Tone.getContext().rawContext as AudioContext;
      if (raw.state === 'running') void raw.suspend().catch(() => {});
    } catch {
      /* 尚未建链 */
    }
  }

  /** 多标签单实例：本页重新成为用户正在使用的标签 */
  exitStandby(): void {
    if (!this.standby) return;
    this.standby = false;
    // 拿回音频主控后立即补齐当前音色仍缺的采样（若已在加载则自动排队）
    this.ensureSamplesForCurrent();
  }

  isStandby(): boolean {
    return this.standby;
  }

  /** 手动重试（点状态胶囊 / 引导按钮）：不等冷却，立刻探测并补载 */
  retrySamples(): void {
    if (!this.chainBuilt) {
      void this.unlock(true);
      return;
    }
    if (this.isSampledTimbre() && !this.hasSamplesFor()) {
      if (this.loadingSamples) {
        this.pendingSampleEnsure = true;
        this.reportStatus();
        return;
      }
      this.offline = false;
      this.clearOfflineProbe();
      this.lastSampleAttemptAt = 0;
      void this.loadSamples();
      return;
    }
    this.reportStatus();
  }

  /** 切换音色后按需补载采样；失败后带冷却重试，避免每次按键都打一批请求 */
  private ensureSamplesForCurrent(): void {
    if (!this.chainBuilt || this.standby) return;
    if (this.isSampledTimbre() && !this.hasSamplesFor()) {
      if (this.loadingSamples) {
        this.pendingSampleEnsure = true;
        this.reportStatus();
        return;
      }
      if (this.offline) {
        // 离线时不再反复重跑整包加载：交给健康探测，探通立刻补载（交互触发的探测节流到 1.5 秒一次）
        if (performance.now() - this.lastProbeAt >= 1500) void this.checkServiceAndRecover();
        else this.reportStatus();
        return;
      }
      // 用户显式切换音色或交互解锁触发的补载不走 4s 节流（节流只适用于自动重试路径），避免切过去无声
      void this.loadSamples();
      return;
    }
    this.reportStatus();
  }

  /**
   * 加载（或补载）两组电钢采样。可重复调用：
   * - 已成功的一组不会再次请求，只补缺失的一组；
   * - 索引 JSON、pack 字节、逐层解码都在同一重试循环内，最多尝试 4 次（退避 300ms / 1s / 3s），
   *   重试改用 cache:'reload' 以绕过缓存里的坏条目；
   * - 网络类失败会立刻探测本地服务：服务不可达 → offline（自动探测恢复后补载），
   *   服务在线 → error（音色/解码问题，提示里有具体报错）；
   * - 一组失败不连坐另一组，也不影响合成器音色正常发声。
   */
  private loadSamples(): Promise<void> {
    if (this.standby || !this.chainBuilt) return Promise.resolve();
    // 懒加载：只拉当前选中的采样音色，另一组等用户切过去再加载；
    // 用合成器音色时完全不下载、不解码采样（省约 384MB PCM/标签页）。
    const needRhodes = this.timbre === 'rhodes' && !this.hasSamplesFor('rhodes');
    const needDx7 = this.timbre === 'dx7ep' && !this.hasSamplesFor('dx7ep');
    if (!needRhodes && !needDx7) {
      this.reportStatus();
      return Promise.resolve();
    }
    if (this.loadingSamples && this.loadPromise) return this.loadPromise;

    this.loadingSamples = true;
    this.lastSampleAttemptAt = performance.now();
    this.reportStatus();
    const decodeCtx = Tone.getContext().rawContext as BaseAudioContext;
    const cancelBox = { cancelled: false };
    this.currentLoadCancel = cancelBox;
    const loadReport: SampleLoadReport = {
      attempted: 0,
      loaded: 0,
      firstError: '',
      packs: {},
      serviceReachable: null,
    };
    this.loadReport = loadReport;
    const describe = (err: unknown): string => {
      if (err instanceof Error) return `${err.name}: ${err.message}`;
      return String(err);
    };
    const classifyFailure = (err: unknown): SampleFailureKind => {
      if (err instanceof HttpStatusError) return 'http';
      if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) return 'network';
      if (typeof TypeError !== 'undefined' && err instanceof TypeError) return 'network';
      return 'decode';
    };
    const checkCancelled = () => {
      if (cancelBox.cancelled) throw new Error('采样加载已取消或超时');
    };
    const fetchWithTimeout = async (url: string, cache: RequestCache, timeoutMs: number): Promise<Response> => {
      const ctrl = new AbortController();
      const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        return await fetch(url, { cache, signal: ctrl.signal });
      } finally {
        window.clearTimeout(timer);
      }
    };
    const decodeWithTimeout = (bytes: ArrayBuffer): Promise<AudioBuffer> =>
      new Promise<AudioBuffer>((resolve, reject) => {
        let settled = false;
        const timer = window.setTimeout(() => {
          if (settled) return;
          settled = true;
          reject(new Error(`decode timeout ${Math.round(SAMPLE_DECODE_TIMEOUT_MS / 1000)}s`));
        }, SAMPLE_DECODE_TIMEOUT_MS);
        decodeCtx.decodeAudioData(
          bytes,
          (buf) => {
            window.clearTimeout(timer);
            if (settled) return;
            settled = true;
            resolve(buf);
          },
          (err) => {
            window.clearTimeout(timer);
            if (settled) return;
            settled = true;
            reject(err);
          }
        );
      });
    const maxAttempts = SAMPLE_RETRY_DELAYS_MS.length + 1;
    const loadPack = async (
      name: string,
      map: Record<string, string[]>
    ): Promise<Record<string, AudioBuffer[]>> => {
      let lastErr: unknown = null;
      let lastKind: SampleFailureKind = 'network';
      let tries = 0;
      const totalNotes = Object.keys(map).length;
      const minAcceptableNotes = Math.ceil(totalNotes * 0.8);
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        checkCancelled();
        tries += 1;
        // 统计只记本轮尝试，避免重试几轮后 attempted 累加成几百
        let attAttempted = 0;
        let attLoaded = 0;
        try {
          const idxRes = await fetchWithTimeout(
            `/samples/${name}.json`,
            attempt === 0 ? 'no-cache' : 'reload',
            SAMPLE_FETCH_TIMEOUT_MS
          );
          if (!idxRes.ok) throw new HttpStatusError(idxRes.status, `${name}.json`);
          const idx = (await idxRes.json()) as { pack: string; files: Record<string, [number, number]> };
          const res = await fetchWithTimeout(
            `/samples/${idx.pack}`,
            attempt === 0 ? 'default' : 'reload',
            SAMPLE_FETCH_TIMEOUT_MS
          );
          if (!res.ok) throw new HttpStatusError(res.status, idx.pack);
          const bytes = await res.arrayBuffer();
          checkCancelled();
          // 包完整性校验：首字节必须是 OggS（防止 HTML/半截缓存被当成 pack 去解码，误报成解码失败）
          const head = new Uint8Array(bytes, 0, Math.min(4, bytes.byteLength));
          const isOgg = head.length === 4 && head[0] === 0x4f && head[1] === 0x67 && head[2] === 0x67 && head[3] === 0x53;
          if (!isOgg) throw new Error(`${idx.pack} 内容不是 Ogg 音频包（可能缓存污染，正绕过缓存重试）`);

          const files = idx.files;
          const noteEntries = Object.entries(map);
          const decodedByNote = new Map<string, AudioBuffer[]>();
          let cursor = 0;
          // 并发池解码（上限 8 个同时 decode），比逐音串行快得多，也不会瞬间塞爆解码线程
          const worker = async (): Promise<void> => {
            while (cursor < noteEntries.length) {
              checkCancelled();
              const [note, noteFiles] = noteEntries[cursor++];
              try {
                const layers = await Promise.all(
                  noteFiles.map(async (f) => {
                    const seg = files[f];
                    if (!seg || seg[0] < 0 || seg[1] <= 0 || seg[0] + seg[1] > bytes.byteLength) {
                      throw new Error(`索引偏移越界：${f}`);
                    }
                    attAttempted++;
                    const decoded = await decodeWithTimeout(bytes.slice(seg[0], seg[0] + seg[1]));
                    attLoaded++;
                    return decoded;
                  })
                );
                decodedByNote.set(note, layers);
              } catch (err) {
                if (cancelBox.cancelled) throw err;
                if (!loadReport.firstError) loadReport.firstError = `${noteFiles[0]} ${describe(err)}`;
                console.warn(`采样音 ${note} 整层拼不齐，已跳过该音：`, describe(err));
              }
            }
          };
          await Promise.all(Array.from({ length: Math.min(SAMPLE_DECODE_CONCURRENCY, noteEntries.length) }, () => worker()));
          checkCancelled();
          loadReport.attempted = attAttempted;
          loadReport.loaded = attLoaded;
          const out: Record<string, AudioBuffer[]> = Object.fromEntries(decodedByNote);
          if (decodedByNote.size < minAcceptableNotes) {
            throw new Error(`${name} 完整采样音不足（${decodedByNote.size}/${totalNotes}，要求至少 ${minAcceptableNotes}）`);
          }
          if (decodedByNote.size < totalNotes) {
            console.warn(`${name} 有 ${totalNotes - decodedByNote.size} 个音层不完整，已用邻近音覆盖，其余 ${decodedByNote.size} 音正常`);
          }
          return out;
        } catch (err) {
          lastErr = err;
          lastKind = classifyFailure(err);
          if (cancelBox.cancelled) {
            loadReport.packs[name] = { kind: 'decode', error: describe(err) };
            throw err;
          }
          if (!loadReport.firstError) loadReport.firstError = `${name} ${describe(err)}`;
          if (lastKind === 'network') {
            const reachable = await this.probeService();
            loadReport.serviceReachable = reachable;
            if (!reachable) break;
          }
          if (err instanceof HttpStatusError && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429) {
            break;
          }
          if (attempt < SAMPLE_RETRY_DELAYS_MS.length) {
            await new Promise((r) => setTimeout(r, SAMPLE_RETRY_DELAYS_MS[attempt]));
          }
        }
      }
      console.warn(`采样包加载失败（已尝试 ${tries} 次）：${name}`, lastErr);
      loadReport.packs[name] = { kind: lastKind, error: describe(lastErr) };
      throw lastErr instanceof Error ? lastErr : new Error(`${name} 采样包加载失败`);
    };
    const buildSamplers = (
      buffers: Record<string, AudioBuffer[]>,
      target: Array<VelocityLayeredSampler | null>,
      release: number
    ) => {
      for (let i = 0; i < PAN_COUNT; i++) {
        target[i] = new VelocityLayeredSampler(buffers, this.panBands[i], release, -14);
      }
    };

    const rhodesTask: Promise<{ buffers: Record<string, AudioBuffer[]> } | null> = needRhodes
      ? loadPack(RHODES_PACK, RHODES_SAMPLES).then((buffers) => ({ buffers }))
      : Promise.resolve(null);
    const dx7Task: Promise<{ buffers: Record<string, AudioBuffer[]> } | null> = needDx7
      ? loadPack(DX7_PACK, DX7_SAMPLES).then((buffers) => ({ buffers }))
      : Promise.resolve(null);

    let watchdog: number | undefined;
    let task: Promise<void> | null = null;
    task = (async () => {
      try {
        const [rhodesRes, dx7Res] = await Promise.allSettled([rhodesTask, dx7Task]);
        // 若已被看门狗或 standby 取消，不覆盖新状态
        if (cancelBox.cancelled || this.currentLoadCancel !== cancelBox) return;
        if (needRhodes) {
          if (rhodesRes.status === 'fulfilled' && rhodesRes.value) {
            buildSamplers(rhodesRes.value.buffers, this.samplers, 0.35);
            this.packFailed.rhodes = false;
            this.consumeJingle();
          } else {
            this.packFailed.rhodes = true;
            console.warn(
              'Rhodes 采样加载失败（合成器音色不受影响）：',
              rhodesRes.status === 'rejected' ? rhodesRes.reason : '—'
            );
          }
        }
        if (needDx7) {
          if (dx7Res.status === 'fulfilled' && dx7Res.value) {
            buildSamplers(dx7Res.value.buffers, this.dx7Samplers, 0.4);
            this.packFailed.dx7 = false;
          } else {
            this.packFailed.dx7 = true;
            console.warn(
              'DX7 采样加载失败（其他音色不受影响）：',
              dx7Res.status === 'rejected' ? dx7Res.reason : '—'
            );
          }
        }
        const failedNeeded = (needRhodes && this.packFailed.rhodes) || (needDx7 && this.packFailed.dx7);
        if (failedNeeded) {
          if (loadReport.serviceReachable === null) loadReport.serviceReachable = await this.probeService();
          if (this.currentLoadCancel !== cancelBox) return;
          this.offline = !loadReport.serviceReachable;
          if (this.offline) {
            console.warn('本地服务不可达（/api/practice 无响应）：音色将在服务恢复后自动补载');
            this.scheduleOfflineProbe();
          }
        } else {
          this.offline = false;
          this.clearOfflineProbe();
          loadReport.serviceReachable = true;
        }
      } catch (err) {
        console.warn('采样加载出现未预期错误：', err);
        if (this.currentLoadCancel === cancelBox) {
          if (needRhodes) this.packFailed.rhodes = true;
          if (needDx7) this.packFailed.dx7 = true;
        }
      } finally {
        if (watchdog !== undefined) window.clearTimeout(watchdog);
        // 只清理属于自己的闩锁：超时/切后台后新起的加载不能被旧任务清掉
        if (this.loadPromise === task) {
          const pendingEnsure = this.pendingSampleEnsure;
          this.pendingSampleEnsure = false;
          this.loadingSamples = false;
          this.loadPromise = null;
          if (this.currentLoadCancel === cancelBox) this.currentLoadCancel = null;
          this.reportStatus();
          if (pendingEnsure) window.setTimeout(() => this.ensureSamplesForCurrent(), 0);
        }
      }
    })();

    watchdog = window.setTimeout(() => {
      if (this.loadPromise !== task) return;
      cancelBox.cancelled = true;
      console.warn(`采样加载超过 ${SAMPLE_LOAD_WATCHDOG_MS / 1000}s 未完成，已复位加载状态，下次交互可重试`);
      this.loadingSamples = false;
      this.loadPromise = null;
      if (this.currentLoadCancel === cancelBox) this.currentLoadCancel = null;
      if (needRhodes) this.packFailed.rhodes = true;
      if (needDx7) this.packFailed.dx7 = true;
      void this.probeService().then((ok) => {
        const pendingEnsure = this.pendingSampleEnsure;
        this.pendingSampleEnsure = false;
        if (pendingEnsure) window.setTimeout(() => this.ensureSamplesForCurrent(), 0);
        if (this.loadingSamples) return; // 已有新任务在跑，交给它报状态
        this.offline = !ok;
        if (this.offline) this.scheduleOfflineProbe();
        this.reportStatus();
      });
    }, SAMPLE_LOAD_WATCHDOG_MS);

    this.loadPromise = task;
    return task;
  }

  /**
   * 解锁音频上下文并加载本地采样。可安全重复调用：
   * - 未就绪时每次用户交互都会重试（首次交互若失败或被浏览器策略挂起，可自动恢复）；
   * - playJingle 为 true 时，在音色首次加载完成后播放启动音乐（Fmaj9 扫弦 → Dbmaj9 柱式 → Cmaj7 分解，仅一次）。
   */
  async unlock(playJingle = false, retried = false): Promise<void> {
    if (this.standby) return; // 非音频主控标签：不抢声音
    if (playJingle && !this.jinglePlayed && this.startupJingleEnabled) this.pendingJingle = true;
    if (this.chainBuilt) {
      // 先发起采样补载，再等 resume：resume 慢（最多 2.5s）时不会把补载入口也堵住
      this.ensureSamplesForCurrent();
      await this.ensureRunning();
      this.ensureInstrument(); // 解锁前就切过音色的场景在此补建
      if (this.hasSamplesFor('rhodes')) this.consumeJingle();
      return;
    }
    if (this.unlockInFlight) {
      // 已有解锁在进行：等待其完成而非空转返回，保证"启动中…"结束后上下文确实就绪
      await new Promise<void>((resolve) => this.unlockWaiters.push(resolve));
      // 正在跑的那次解锁可能没有用户手势（启动期的自动调用），它会把这次点击连同手势一起吃掉。
      // 等它结束后若上下文还没 running，就用本次调用再补一次——否则用户看到的是「点了没反应，得再点一下」。
      if (!retried && !this.unlockInFlight && Tone.getContext().state !== 'running') {
        await this.unlock(playJingle, true);
      }
      return;
    }
    this.unlockInFlight = true;
    try {
      const started = await this.startContext();
      this.ensureTransportClock();
      if (!started) {
        throw new Error(`音频上下文未能进入 running（state=${Tone.getContext().state}）`);
      }
      if (!this.chainBuilt) {
        this.statusCb?.('loading');
        // 防爆音 + 暗转亮谐波链路：
        // Sampler / Synth(-12dB 动态余量) → 前置轻度失真（补充中高频泛音）
        //   → 低通滤波器（力度包络明暗切割） → Chorus（慢速宽声场） → Compressor → Limiter(-0.5dB 兜底)
        // 鼓组独立旁路：DrumMachine → drumBus(Gain) → Compressor，绕开键盘的失真 / 滤波 / chorus；
        // 只建一个空总线 Gain，合成器本体延迟到首个鼓点才构建。
        const distortion = new Tone.Distortion({ distortion: 0.18, wet: 0.25 });
        const filter = new Tone.Filter({ type: 'lowpass', frequency: 300, Q: 0.8 });
        // 低频收拢：200Hz 以下搁架式 -7.5dB——采样为最重力度层，低频明显偏厚，
        // 深收后低音区仍保留根基但不再含糊，中高频钟鸣泛音成为主体，
        // 和弦低音轮廓更多由左手区间的中频泛音承担
        const lowShelf = new Tone.Filter({ type: 'lowshelf', frequency: 200, gain: -7.5 });
        // 统一声场 chorus：插在键盘链路内部（lowShelf 之后），鼓总线直挂 compressor.input 不受影响。
        // 慢 LFO + 长延迟 = 声场缓慢呼吸；旧的 1.5Hz / 3.5ms 组合会扫出可闻的梳状陷波，已弃用。
        const chorus = new Tone.Chorus({
          frequency: 0.35, // 慢 LFO 保持不变：速度一快就会听成泵浦 / 梳状陷波
          delayTime: 10, // 8 → 10ms，声场扩散更宽
          depth: 0.26, // 0.18 → 0.26，调制幅度加大但仍在"呼吸"区间
          wet: 0.4,
        }).start();
        const compressor = new Tone.Compressor({
          // 温和但真实工作的压缩：此前 ratio=1 是恒等增益，等于没有压缩。
          // 20ms attack 让单音瞬态先过去，只压住重叠和弦持续叠加的部分；
          // 200ms release 足够短，不会在按键后 ~300ms 形成一记泵浦隆起。
          // -0.5dB 限幅器仍作为最后兜底。
          threshold: -18,
          knee: 14,
          ratio: 2.2,
          attack: 0.02,
          release: 0.2,
        });
        const limiter = new Tone.Limiter(-0.5).toDestination();
        // 乐器总线电平：chorus 之后、compressor 之前，统一控制键盘演奏 / 示范音 / 启动音乐；
        // 鼓组走自己的 drumBus，不经过这里，二者各自独立调节。
        const instrumentBus = new Tone.Gain(dbToGain(this.instrumentLevelDb)).connect(compressor);
        // 电平表插在压缩器与限幅器之间（pass-through，不改变电平），
        // 用于自检输出峰值、判断是否触到限幅削波
        const meter = new Tone.Meter({ smoothing: 0 });
        distortion.connect(filter);
        filter.connect(lowShelf);
        lowShelf.connect(chorus);
        chorus.connect(instrumentBus);
        compressor.connect(meter);
        meter.connect(limiter);
        this.velocityFilter = filter;
        this.lowShelf = lowShelf;
        this.distortion = distortion;
        this.chorus = chorus;
        this.instrumentBus = instrumentBus;
        this.compressor = compressor;
        this.limiter = limiter;
        this.meter = meter;
        // 七档等功率声像总线：所有键盘乐器先入各自 Panner，再汇入原有主链；
        // 鼓与节拍器绕开此层，保持中央声像。
        this.panBands = PAN_VALUES.map((pan) => new Tone.Panner({ pan }).connect(distortion));
        // 鼓总线直挂 compressor 的原生输入节点（绕开键盘力度滤波 / lowShelf）。
        // 鼓组用原生 AudioContext 时钟触发，与 scheduleClick 同源，避免 Tone 时间基准钳制导致静音。
        this.drumMachine = new DrumMachine(this.ctx, compressor.input as unknown as AudioNode);
        // 同步用户此前设定的电平（音频未解锁前的调整在此补设）
        this.drumMachine.setLevelDb(this.drumLevelDb);
        // 其余音色按需懒加载：默认 Rhodes 用户不承担风琴的常驻振荡器开销
        this.ensureInstrument();
        this.chainBuilt = true;
        // 主链已建立即可发声：采样后台加载，不耽误合成器与节拍器
        this.reportStatus();
        void this.loadSamples();
        this.startMetronomeIfEnabled();
      }
    } catch (err) {
      // 解锁失败（如无用户手势）：保留 sampler 为空，下次交互重试
      this.statusCb?.('idle');
      console.warn('音频上下文解锁失败，将在下次交互时重试：', err);
    } finally {
      this.unlockInFlight = false;
      // 覆盖所有解锁路径（含采样已加载的快速返回、加载失败分支）的补启动
      this.startMetronomeIfEnabled();
      // 唤醒所有等待本次解锁的并发调用（如点击节拍器开关）
      for (const resolve of this.unlockWaiters.splice(0)) resolve();
    }
  }

  private async ensureRunning(): Promise<void> {
    if (Tone.getContext().rawContext.state !== 'running') {
      try {
        // 与 startContext 同样的超时兜底：macOS 换输出设备 / 唤醒后 resume() 可能一直不 resolve，
        // 这里不设上限会把后续的「补载采样」永远堵住
        await Promise.race([
          Tone.getContext().resume().catch(() => undefined),
          new Promise<void>((resolve) => {
            window.setTimeout(resolve, RESUME_TIMEOUT_MS);
          }),
        ]);
      } catch {
        /* 无用户手势时忽略，下次交互重试 */
      }
    }
    this.ensureTransportClock();
  }

  /**
   * 启动 AudioContext，带超时兜底。
   *
   * Tone.start() 必须在用户手势的同步调用栈里发起，这里只做一次快速尝试。真正要防的是 macOS：
   * 切换输出设备（蓝牙耳机连上 / 断开）、休眠唤醒之后，resume() 会长时间不 resolve。
   * 原来直接 await 它，会把 unlockInFlight 永久卡在 true——之后每次点击都只是在等一个
   * 永远不会结束的解锁，界面一直停在「待激活」，表现就是「激活反复失效、只能刷新页面」。
   * 这里给 resume 加 2.5s 上限：超时按本次失败处理，状态回到待激活，下一次点击能真正重来。
   */
  private async startContext(): Promise<boolean> {
    const ctx = Tone.getContext();
    try {
      await Tone.start();
    } catch {
      /* 无手势时 Tone.start 会拒绝：交给上层重试 */
    }
    if (ctx.state === 'running') return true;
    const resumed = await Promise.race([
      ctx.resume().then(() => true).catch(() => false),
      new Promise<boolean>((resolve) => {
        window.setTimeout(() => resolve(false), RESUME_TIMEOUT_MS);
      }),
    ]);
    if (!resumed) {
      console.warn(`音频上下文 resume 超时未进入 running（state=${ctx.state}），本次解锁放弃，下次点击重试`);
    }
    return resumed && Tone.getContext().state === 'running';
  }

  /** 探一次 Context ticker：Worker 时钟被 CSP 拦掉时静默不 tick，需手动切 timeout 时钟 */
  private ensureTransportClock(): void {
    if (clockProbed) return;
    clockProbed = true;
    const ctx = Tone.getContext();
    // BaseContext 的公开类型没暴露 clockSource（仅 Context 实现里有），这里按实际实现取
    const clock = ctx as unknown as { clockSource: 'worker' | 'timeout' | 'offline' };
    if (clock.clockSource !== 'worker') return;
    let ticks = 0;
    const onTick = (): void => {
      ticks += 1;
    };
    ctx.on('tick', onTick);
    window.setTimeout(() => {
      ctx.off('tick', onTick);
      diag(`TICKER ticks=${ticks} source=${clock.clockSource}`);
      if (ticks === 0) clock.clockSource = 'timeout';
    }, 500);
  }

  private consumeJingle(): void {
    if (this.previewActive) {
      // 演示中到来的交互不要再启动确认音：playStartupJingle 会 stop/cancel Transport，
      // 正在按绝对时间轴滚动的演示音符会被整体抹掉，表现为随机到某个和弦时失声。
      this.pendingJingle = false;
      return;
    }
    if (this.pendingJingle && !this.jinglePlayed) {
      this.pendingJingle = false;
      // 乐器尚未就绪（采样没挂上 / 音色还没构建）时不能记成「已播」，
      // 否则启动音乐会被永久吞掉；挂回 pending，下次交互再补一次。
      if (this.playStartupJingle()) this.jinglePlayed = true;
      else this.pendingJingle = true;
    }
  }

  /**
   * 欢迎曲调度：固定 110 BPM，按每个和弦声明的纹理分别排程。
   * strum = 低→高横向铺开；block = 短促强奏；arp = 分解后最后一音拉长消散。
   */
  private scheduleJingleChords(chords: JingleChord[], bpm: number, blocking: boolean): boolean {
    if (this.previewActive) return false;
    const s = this.activeInstrument();
    if (!s || !this.isReady()) return false;
    const transport = Tone.getTransport();
    transport.stop();
    transport.cancel(0);
    this.jingleIds = [];

    const spb = 60 / bpm;
    const startAt = Tone.now() + 0.08;
    this.applyVelocityEnvelope(0.55, startAt - 0.02, true);

    let cursor = 0;
    chords.forEach((chord) => {
      const gap = chord.gap ?? (chord.texture === 'strum' ? 0.03 : 0.12);
      const duration =
        chord.texture === 'block' ? spb * (chord.hold ?? 0.6) : spb * (chord.texture === 'strum' ? 0.9 : 0.7);
      chord.notes.forEach((note, i) => {
        // 柱式全部同时发声；扫弦 / 分解按 gap 错开
        const at = cursor + (chord.texture === 'block' ? 0 : i * gap);
        const velocity =
          chord.velocities?.[i] ??
          (chord.texture === 'strum'
            ? chord.velocity + i * 0.02
            : chord.texture === 'block'
              ? chord.velocity - i * 0.03
              : chord.velocity - i * 0.015);
        // 分解的最后一音（回到主音）稍作延长：从 2 拍收到 1.2 拍，
        // 仍能让泛音收尾，但不会拖住后面柱式和弦的进入
        const noteDuration =
          chord.texture === 'arp' && i === chord.notes.length - 1 ? spb * 1.2 : duration;
        const id = transport.schedule((time) => {
          s.triggerAttackRelease(
            midiToName(Tone.Frequency(note).toMidi()),
            noteDuration,
            time,
            this.gainCurve(velocity)
          );
        }, at);
        this.jingleIds.push(id);
      });
      cursor += (chord.beats ?? 2) * spb;
    });

    transport.start(startAt);
    const totalMs = Math.ceil((cursor + spb * 1.7) * 1000);
    this.jingleUntil = Date.now() + totalMs;
    this.jingleCb?.(true, blocking);
    window.setTimeout(() => this.jingleCb?.(false, blocking), totalMs);
    return true;
  }

  /** 首次交互确认音：Fmaj9 低→高慢扫 → Dbmaj9 柱式 → Cmaj7 分解回主音，固定 110 BPM。 */
  playStartupJingle(): boolean {
    return this.scheduleJingleChords(
      [
        {
          // Fmaj9：完整九和弦，低音区往上慢慢铺开；力度轻起、在 C4 微涨，九音 G4 轻轻收尾
          notes: ['F3', 'A3', 'C4', 'E4', 'G4'],
          texture: 'strum',
          velocity: 0.45,
          velocities: [0.40, 0.46, 0.52, 0.50, 0.44],
          gap: 0.06,
          beats: 2,
        },
        {
          // Dbmaj9：全曲力度顶点，但五音柱式必须显式递减——
          // 根音最重、九音 Eb4 最轻，否则五个音一样重会变成刺耳的「砖块」
          notes: ['Db3', 'F3', 'Ab3', 'C4', 'Eb4'],
          texture: 'block',
          velocity: 0.8,
          velocities: [0.80, 0.74, 0.68, 0.62, 0.52],
          beats: 1.5,
          hold: 0.6,
        },
        {
          notes: ['C3', 'E3', 'G3', 'B3', 'C4'],
          texture: 'arp',
          velocity: 0.5,
          // 渐强到 B3（大七度）作为情绪顶点，再轻轻落回主音 C4
          velocities: [0.32, 0.42, 0.58, 0.66, 0.44],
          gap: 0.12,
          beats: 3,
        },
      ],
      110,
      false
    );
  }

  /** 完整欢迎曲：同一走向，末尾追加一记极轻的 Cmaj7 柱式让和弦完整消散，仅供按钮触发。 */
  playFullJingle(): void {
    this.scheduleJingleChords(
      [
        {
          // Fmaj9：完整九和弦，低音区往上慢慢铺开；力度轻起、在 C4 微涨，九音 G4 轻轻收尾
          notes: ['F3', 'A3', 'C4', 'E4', 'G4'],
          texture: 'strum',
          velocity: 0.45,
          velocities: [0.40, 0.46, 0.52, 0.50, 0.44],
          gap: 0.06,
          beats: 2,
        },
        {
          // Dbmaj9：全曲力度顶点，但五音柱式必须显式递减——
          // 根音最重、九音 Eb4 最轻，否则五个音一样重会变成刺耳的「砖块」
          notes: ['Db3', 'F3', 'Ab3', 'C4', 'Eb4'],
          texture: 'block',
          velocity: 0.8,
          velocities: [0.80, 0.74, 0.68, 0.62, 0.52],
          beats: 1.5,
          hold: 0.6,
        },
        {
          notes: ['C3', 'E3', 'G3', 'B3', 'C4'],
          texture: 'arp',
          velocity: 0.5,
          // 渐强到 B3（大七度）作为情绪顶点，再轻轻落回主音 C4
          velocities: [0.32, 0.42, 0.58, 0.66, 0.44],
          gap: 0.12,
          beats: 3,
        },
        { notes: ['C3', 'E3', 'G3', 'B3'], texture: 'block', velocity: 0.34, beats: 3, hold: 2.5 },
      ],
      110,
      true
    );
  }

  /** 启动音乐是否正在播放（期间忽略琴键输入） */
  isJinglePlaying(): boolean {
    return Date.now() < this.jingleUntil;
  }

  /** 跳过输入宽限期内（跳过的那一下按键不作为弹奏输入） */
  isSkipGrace(): boolean {
    return Date.now() < this.skipGraceUntil;
  }

  /**
   * 跳过启动音乐：撤销 Transport 上尚未发声的已调度音符（否则后续乐句仍会按计划响出），
   * 音量 0.12s 快速渐弱防爆音 pop → 释放正在发声的音 → 恢复常态音量，立即解除键盘禁用；
   * 跳过后 300ms 内的按键仅用于消费、不发声不判定。
   */
  skipJingle(): void {
    if (!this.isJinglePlaying()) return;
    const transport = Tone.getTransport();
    if (this.previewActive) {
      // 演示中只撤销 jingle 自己的事件：stop()/cancel(0) 会连带清掉演示音符，releaseAll 会掐断正在响的和弦
      try {
        for (const id of this.jingleIds) transport.clear(id);
      } catch {
        /* transport 异常时直接静默结束 */
      }
    } else {
      // 常规路径整体撤销未触发的调度音符
      try {
        transport.stop();
        for (const id of this.jingleIds) transport.clear(id);
        transport.cancel(0);
      } catch {
        /* transport 异常时直接静默结束 */
      }
      this.forEachActiveInstrument((inst) => inst.releaseAll());
    }
    this.jingleIds = [];
    this.skipGraceUntil = Date.now() + 300;
    this.pendingJingle = false;
    this.jingleUntil = 0;
    this.jingleCb?.(false, false);
  }

  /** ▶ 起拍 / 试听等明确音频操作：抑制启动引导音乐，避免其调度与音量包络干扰 */
  suppressJingle(): void {
    this.pendingJingle = false;
    if (this.isJinglePlaying()) this.skipJingle();
  }

  /** 配置开关：关闭后取消首次交互的自动启动音乐；显式「试听开场音乐」不受影响 */
  setStartupJingleEnabled(enabled: boolean): void {
    this.startupJingleEnabled = enabled;
    if (!enabled) this.suppressJingle();
  }

  /** 订阅启动音乐播放状态（true 开始 / false 结束） */
  setJingleCallback(cb: (playing: boolean, blocking: boolean) => void) {
    this.jingleCb = cb;
  }

  isReady(): boolean {
    if (this.timbre === 'brass') return !!this.brass;
    if (this.timbre === 'sine') return !!this.sines;
    if (this.timbre === 'moogep') return !!this.moogEps;
    if (this.timbre === 'dx7ep') return !!this.dx7Samplers[PAN_CENTER_BAND]?.loaded;
    return !!this.samplers[PAN_CENTER_BAND]?.loaded;
  }

  /** 音频上下文是否已处于 running（需要真实用户手势才能激活；MIDI 消息不算手势） */
  isAudioActive(): boolean {
    return Tone.getContext().state === 'running';
  }

  /**
   * 响度与音色解耦的增益曲线：
   * v→0（轻弹）增益 0.35 依然清晰，v→1（重击）封顶 1.0 不过度膨胀。
   */
  private gainCurve(v: number): number {
    // Rhodes 五层采样已表达力度动态，增益收窄避免重击过冲（采样音色不动）
    // 合成音色：下限 0.35→0.22 让 pp 更轻，指数 0.8→1.15 压低中低力度，ff 仍封顶 1.0
    return this.timbre === 'rhodes' || this.timbre === 'dx7ep'
      ? 0.45 + 0.55 * Math.pow(v, 0.9)
      : 0.22 + 0.78 * Math.pow(v, 1.15);
  }

  /** 手动琴键发声：band 为 0~6 的声像档位，省略时走中心档（预览等场景）；slideDown = 变态判定的错音滑音 */
  noteOn(
    midi: number,
    velocity: number,
    band = PAN_CENTER_BAND,
    opts: { slideDown?: boolean } = {}
  ): void {
    const inst = this.activeInstrument(band);
    if (!inst || !this.isReady()) return;
    const v = Math.min(1, Math.max(0.01, velocity / 127));
    // 实时按键走原生时钟：Tone.now() 会额外加 100ms lookAhead，手感上就是「卡」。
    // 但必须留 4ms 前瞻：排程时间一旦落在音频线程的「过去」，共享滤波的自动化
    // 会被跳过一段，起音瞬间就是一个跳变（听感为爆破音）。
    const now = this.ctx.currentTime + 0.004;
    this.applyVelocityEnvelope(v, now, true, true);
    const note = midiToName(midi);
    const pan = PAN_VALUES[band] ?? 0;
    const slideDown = !!opts.slideDown;
    inst.triggerAttack(note, now, this.gainCurve(v), pan);
    this.noteBands.set(midi, band);
    if (!slideDown && this.timbre === 'sine') {
      // 正弦软垫的 VCO 呼吸感：只扫刚触发的那一颗 voice，不碰同刻其它延音
      inst.applyDetuneTransient?.(note, now, 9, 0.06);
    }
    if (slideDown) {
      // 变态判定：只把刚触发的这一颗音的整体音高向下滑，随后仍经原链路输出到总音轨。
      // 必须等其他触键自动化全部排完之后才改 tone，才能把刚触发的这一颗也带走。
      const slideAt = now + WRONG_SLIDE_DELAY;
      inst.bendDown?.(note, slideAt, WRONG_SLIDE_SEMITONES, WRONG_SLIDE_RAMP);
    }
  }

  noteOff(midi: number): void {
    const band = this.noteBands.get(midi) ?? PAN_CENTER_BAND;
    this.noteBands.delete(midi);
    const inst = this.activeInstrument(band);
    if (!inst || !this.isReady()) return;
    inst.triggerRelease(midiToName(midi), this.ctx.currentTime + 0.004);
  }

  /**
   * 力度 → 音色动态（暗转亮）：
   * - Rhodes / DX7 E.Piano 采样：采样层已承担力度明暗，滤波曲线趋于线性只做轻修色；
   * - DX7 风琴：自定义分音已内建 0.5/1/1.5/3 倍频，力度只通过低通决定多少高频瞬态透出——
   *   轻弹压低截止保留基频与低八度，重击打开滤波器释放五度与 key-click；
   * - 失真干湿比随力度：DX7 E.Piano 最高（FM 金属味），Rhodes 次之，
   *   FM 风琴很轻（管风琴要纯净），正弦波几乎旁路失真。
   *
   * smooth=true 用于实时弹奏：滤波器 / 失真湿比是整条链共享的 AudioParam，
   * 逐音 setValueAtTime 会在旧 ramp 中途硬跳，快速和弦时形成 zipper noise（咔哒爆音，电平表测不到）。
   * 改用 setTargetAtTime 从当前值平滑跟随，保留力度明暗但不再产生断点；
   * 演示 / 启动音乐走 smooth=false 的原峰值-衰减曲线，不影响排程好的音色轮廓。
   */
  private applyVelocityEnvelope(v: number, at: number, cancel = true, smooth = false): void {
    if (!this.velocityFilter || !this.distortion) return;
    const tone = TIMBRE_TONE[this.timbre];
    const f = this.velocityFilter.frequency;
    const w = this.distortion.wet;
    if (cancel) {
      f.cancelScheduledValues(at);
      w.cancelScheduledValues(at);
    }
    // ff 采样自带 bark，失真只补极少量；铜管 / 正弦保持轻度饱和
    const wetMin =
      this.timbre === 'rhodes' || this.timbre === 'dx7ep' ? 0.01 : this.timbre === 'sine' ? 0.012 : 0.03;
    const wetMax =
      this.timbre === 'brass'
        ? 0.06
        : this.timbre === 'sine'
          ? 0.05
          : this.timbre === 'moogep'
            ? 0.06 // 只补一点模拟饱和，保持电钢的柔和温暖
            : this.timbre === 'dx7ep'
              ? 0.14 // DX7 FM 金属味，失真略高于 Rhodes
              : 0.10;
    const wetTarget = wetMin + v * (wetMax - wetMin);
    if (smooth) {
      f.setTargetAtTime(tone.base + Math.pow(v, 1.6) * tone.steady, at, 0.03);
      w.setTargetAtTime(wetTarget, at, 0.03);
      return;
    }
    if (this.timbre === 'rhodes' || this.timbre === 'dx7ep') {
      // 采样层已是主要力度表达，滤波曲线趋于线性，只补一点高频空气感
      f.setValueAtTime(tone.base + Math.pow(v, 1.2) * tone.peak, at);
      f.linearRampToValueAtTime(tone.base + v * tone.steady, at + 0.4);
    } else {
      f.setValueAtTime(tone.base + Math.pow(v, 2.2) * tone.peak, at);
      f.linearRampToValueAtTime(tone.base + Math.pow(v, 1.8) * tone.steady, at + 0.4);
    }
    w.setValueAtTime(wetTarget, at);
  }

  /**
   * 按当前音色重设滤波链参数（切换音色时立即生效，不必等下一个音才变）。
   * 关键是让每个音色的高频特征真正留在频谱里，而不是被共用参数削平。
   */
  private applyTimbreTone(): void {
    const tone = TIMBRE_TONE[this.timbre];
    const now = Tone.now();
    if (this.velocityFilter) {
      // 滤波器为各音色共用，斜率必须随音色切换，否则软垫的 24dB 谐振会污染电钢/风琴。
      // 关键：Tone.Filter 的 rolloff setter 不做值判断，每次赋值都会 disconnect 并重建
      // 内部 BiquadFilterNode；而本方法被每次 unlock 调用（真实按键路径每键 2~3 次），
      // 在正在发声的共享链路上热插拔滤波器就是每键一记"咔"的根因。只在斜率真变化时赋值。
      const rolloff = tone.rolloff === 24 ? -24 : -12;
      if (this.velocityFilter.rolloff !== rolloff) this.velocityFilter.rolloff = rolloff;
      this.velocityFilter.Q.setTargetAtTime(tone.q, now, 0.05);
      this.velocityFilter.frequency.setTargetAtTime(tone.base + tone.steady, now, 0.05);
    }
    if (this.lowShelf) {
      this.lowShelf.gain.setTargetAtTime(tone.shelf, now, 0.05);
    }
    if (this.chorus) {
      // 统一 chorus 的湿比按音色微调：电钢最需要宽度，铜管本身已有拍频所以收着给
      const wet = this.timbre === 'rhodes'
        ? 0.4
        : this.timbre === 'dx7ep'
          ? 0.32
          : this.timbre === 'moogep'
            ? 0.3 // 轻微合唱宽度，强化模拟电钢的温暖声场
            : this.timbre === 'brass'
              ? 0.2
              : 0.32;
      this.chorus.wet.setTargetAtTime(wet, now, 0.05);
    }
  }

  /** 把演示音高限制在合理 MIDI 范围内（C1~C8），保证 ±2 八度都能完整表达 */
  private shiftPreviewNote(note: number, octaveShift: number): number {
    return Math.min(108, Math.max(24, note + octaveShift * 12));
  }

  /**
   * 单和弦试听与整段进行演示共用的音符排程器：
   * 把节奏型事件表统一展开到以 start 为起点的绝对音频时间上。
   */
  private scheduleChordNotes(
    inst: NoteSource,
    notes: number[],
    spec: ChordSpec | undefined,
    bpm: number,
    start: number,
    octaveShift: number,
    spbOverride?: number
  ): void {
    const s = previewSpec(spec);
    // 对齐节拍器时用其固定拍长，保证演示音符与鼓点落在同一拍网格
    const spb = spbOverride ?? secondsPerBeat(bpm, s.meter);
    const events = buildRhythmEvents(notes, s);
    if (events.length === 0) return;
    // 滤波器与失真度是整条信号链共享的 AudioParam。此前每个音符都排一条 400ms ramp，
    // 同一时刻的和弦音互相覆盖自动化起点，音色被反复拉扯、部分音听感上消失。
    // 演示/试听改用切换音色时已设好的稳定基准（applyTimbreTone），不再逐音改写共享参数；
    // 力度差异仍通过每个音自身的 gainCurve 表达，听感层次不丢。
    for (const e of events) {
      const at = start + e.offsetBeats * spb;
      inst.triggerAttackRelease(
        midiToName(this.shiftPreviewNote(e.note, octaveShift)),
        Math.max(0.12, e.durationBeats * spb),
        at,
        this.gainCurve(e.velocity)
      );
    }
  }

  /**
   * 整段进行的音符走 Transport：每个音符都登记事件 id，
   * 这样切换进行时可以 clear 掉尚未触发的音，而不是只让 UI 回调失效。
   */
  private schedulePreviewChordNotes(
    inst: NoteSource,
    notes: number[],
    spec: ChordSpec | undefined,
    bpm: number,
    start: number,
    origin: number,
    octaveShift: number,
    spbOverride?: number,
    dynamics?: RhythmDynamicsContext
  ): void {
    const s = previewSpec(spec);
    const spb = spbOverride ?? secondsPerBeat(bpm, s.meter);
    const events = buildRhythmEvents(notes, s, dynamics);
    if (events.length === 0) return;
    const transport = Tone.getTransport();
    for (const e of events) {
      const at = start + e.offsetBeats * spb;
      const note = midiToName(this.shiftPreviewNote(e.note, octaveShift));
      const duration = Math.max(0.12, e.durationBeats * spb);
      const velocity = this.gainCurve(e.velocity);
      const id = transport.schedule((time) => {
        inst.triggerAttackRelease(note, duration, time, velocity);
      }, Math.max(0, at - origin));
      this.previewNoteIds.push(id);
    }
  }

  /** 目标和弦试听：按当前节奏型调度音符事件 */
  previewChord(midis: number[], spec?: ChordSpec, octaveShift = 0): void {
    const inst = this.activeInstrument();
    if (!inst || !this.isReady() || midis.length === 0) return;
    this.scheduleChordNotes(inst, midis, spec, this.metro.bpm, Tone.now() + 0.03, octaveShift);
  }

  /**
   * 单和弦示范：先一记下扫弦（由低到高快速扫过），再落成一次柱式和弦。
   * 单和弦判定要求整组键同时按住，用分解琶音示范会让人误以为拆开弹也能过关。
   */
  previewChordAsStrumBlock(midis: number[], octaveShift = 0): void {
    const inst = this.activeInstrument();
    if (!inst || !this.isReady() || midis.length === 0) return;
    const notes = [...new Set(midis)].sort((a, b) => a - b);
    const at = Tone.now() + 0.03;
    const strumStep = 0.12;
    // 下扫弦：低音先起，高音快速跟上，每个音留一点余响但不拖成分解
    notes.forEach((note, i) => {
      const t = notes.length > 1 ? i / (notes.length - 1) : 0;
      inst.triggerAttackRelease(
        midiToName(this.shiftPreviewNote(note, octaveShift)),
        0.34,
        at + i * strumStep,
        this.gainCurve(0.84 - t * 0.1)
      );
    });
    // 等扫弦余音收干净，再整组同时按下并保持，示范真正过关的柱式和弦指法
    const blockAt = at + Math.max(0, notes.length - 1) * strumStep + 0.46;
    for (const note of notes) {
      inst.triggerAttackRelease(
        midiToName(this.shiftPreviewNote(note, octaveShift)),
        1.35,
        blockAt,
        this.gainCurve(0.82)
      );
    }
  }

  /** 跟弹视图读取的音频时钟（秒）；所有排程与 UI 播放头共用这一时间基准 */
  getAudioTime(): number {
    return this.ctx.currentTime;
  }

  /** 跟弹视图：在绝对音频时间排一个音符，duration 为秒 */
  scheduleFollowNote(midi: number, at: number, duration: number, velocity: number): void {
    const inst = this.activeInstrument();
    if (!inst || !this.isReady() || midi < 0 || midi > 127) return;
    const v = Math.min(1, Math.max(0.01, velocity));
    inst.triggerAttackRelease(midiToName(midi), Math.max(0.03, duration), at, this.gainCurve(v));
  }

  /** 跟弹视图：与节拍器共用同一套点击音色；accent 2=重拍、1=普通 */
  scheduleFollowClick(at: number, accent = 1): void {
    if (!this.isReady()) return;
    this.scheduleClick(at, accent);
  }

  /** 学谱模式单音示范：按给定时长播放一个音符，不经过和弦节奏型调度 */
  previewSingleNote(midi: number, seconds: number): void {
    const inst = this.activeInstrument();
    if (!inst || !this.isReady() || midi < 0 || midi > 127) return;
    const at = Tone.now() + 0.03;
    const dur = Math.max(0.2, seconds);
    this.applyVelocityEnvelope(0.55, at, false);
    inst.triggerAttackRelease(midiToName(midi), dur, at, this.gainCurve(0.55));
  }

  private previewToken = 0;
  /** Transport 事件 id：取消预览时整体撤销未触发音符 */
  private previewNoteIds: number[] = [];
  /** 演示拍点的绝对音频时间轴（含预备拍，覆盖全部循环）：节拍器中途起拍的对齐基准 */
  private previewBeats: number[] = [];
  /** 当前对齐到演示拍网格的读取游标 */
  private previewBeatIndex = 0;
  /** 节拍器是否正跟随演示拍网格（而非自由 60/BPM 网格） */
  private metroFollowsPreview = false;

  private scheduleUi(at: number, token: number, fn: () => void): void {
    const delay = Math.max(0, (at - this.ctx.currentTime) * 1000);
    window.setTimeout(() => {
      if (token === this.previewToken) fn();
    }, delay);
  }

  /**
   * 演示整条进行：按每个和弦自身拍号、拍数与节奏型生成事件表，
   * 音频由 AudioContext 绝对时间精确调度，UI 回调经 previewToken 守卫。
   * 节拍器运行时自动对齐其拍网格：预备拍与音符都落在节拍器的拍点上，
   * 拍长与 scheduler 一致（60/BPM），鼓组伴奏与演示音符严丝合缝。
   * 内置进行统一为 16 / 32 拍方整周期，恰好覆盖 8 拍鼓组循环的整数倍，
   * 循环回到首和弦时重音与加花不会逐步错位。loops 控制整条进行重复次数（1–64），
   * 预备拍只在开头出现一次，每轮和弦都会触发 UI 焦点与拍点回调。
   */
  previewProgression(
    chords: PreviewChord[],
    bpm: number,
    onChordStart: (index: number, loopIndex?: number) => void,
    onEnd: () => void,
    onBeat: (beat: number, chordIndex: number) => void,
    octaveShift = 0,
    loops = 1,
    dynamics?: ProgressionDynamics
  ): boolean {
    const inst = this.activeInstrument();
    if (!inst || !this.isReady() || chords.length === 0) return false;
    const loopCount = Math.min(64, Math.max(1, Math.floor(loops)));
    const token = ++this.previewToken;
    // 每次起演都从干净的 Transport 开始，旧演示的未触发音符不再残留
    const transport = Tone.getTransport();
    try {
      transport.stop();
      transport.cancel(0);
      transport.position = 0;
    } catch {
      /* Transport 未启动时无需清理 */
    }
    this.previewNoteIds = [];
    // 重建拍点时间轴：节拍器中途起拍时向前对齐到这些绝对时间点
    this.previewBeats = [];
    this.previewBeatIndex = 0;
    this.metroFollowsPreview = false;
    // 节拍器在跑 → 对齐它的下一拍起点与固定拍长；否则沿用独立的 0.15s 起排
    const aligned = this.metro.enabled && this.metro.timer !== 0;
    const gridSpb = 60 / (aligned ? this.metro.bpm : bpm);
    let cursor = aligned ? this.metro.nextTime : this.ctx.currentTime + 0.15;
    const origin = cursor;
    // 起演时清掉此前手动弹奏/单和弦试听遗留的滤波器自动化，
    // 否则旧 ramp 会延续到演示段，叠加到首个和弦的包络上造成音色突变/音量塌陷。
    this.applyVelocityEnvelope(0.7, cursor - 0.05, true);
    const countMeter = chords[0].spec.meter;
    const countSpb = aligned ? gridSpb : secondsPerBeat(bpm, countMeter);
    // 预备拍数量跟随首和弦拍号；对齐时节拍器自身已在每拍发声，不再叠加滴答
    for (let b = 0; b < countMeter.numerator; b++) {
      const t = cursor + b * countSpb;
      this.previewBeats.push(t);
      if (!aligned) {
        const accent = beatAccent(countMeter, b);
        const clickId = transport.schedule((time) => this.scheduleClick(time, accent), Math.max(0, t - origin));
        this.previewNoteIds.push(clickId);
      }
      this.scheduleUi(t, token, () => onBeat(b, -1));
    }
    cursor += countMeter.numerator * countSpb;

    for (let loop = 0; loop < loopCount; loop++) {
      chords.forEach((chord, i) => {
        const spec = previewSpec(chord.spec);
        const spb = aligned ? gridSpb : secondsPerBeat(bpm, spec.meter);
        const start = cursor;
        const total = clampBeats(spec.beats);
        this.schedulePreviewChordNotes(
          inst, chord.notes, chord.spec, bpm, start, origin, octaveShift,
          aligned ? gridSpb : undefined,
          { phrase: dynamics, index: i, count: chords.length }
        );
        for (let b = 0; b < total; b++) {
          const beatAt = start + b * spb;
          this.previewBeats.push(beatAt);
          this.scheduleUi(beatAt, token, () => onBeat(b, i));
        }
        this.scheduleUi(start, token, () => onChordStart(i, loop));
        cursor += total * spb;
      });
    }
    this.scheduleUi(cursor, token, onEnd);
    this.previewActive = true;
    transport.start(origin);
    return true;
  }

  /** 终止进行预览：撤销未触发音符、释放正在响的音，并让挂起 UI 回调静默 */
  cancelPreview(): void {
    this.previewActive = false;
    this.pendingJingle = false; // 演示中装填的启动音乐意图随演示一并丢弃
    this.previewToken++;
    const transport = Tone.getTransport();
    try {
      transport.stop();
      for (const id of this.previewNoteIds) transport.clear(id);
      transport.cancel(0);
      transport.position = 0;
    } catch {
      /* Transport 异常时仍继续释放乐器 */
    }
    this.previewNoteIds = [];
    this.previewBeats = [];
    // 节拍器若正跟随演示网格，交还自由网格并从当前下一拍继续，不打断已起的拍
    this.metroFollowsPreview = false;
    this.forEachActiveInstrument((inst) => inst.releaseAll());
  }

  // ---------- 节拍器 ----------

  /**
   * 切换节拍类型（关 / 经典滴答 / Neo-Soul 摇摆鼓组 / 标准四四拍鼓组 / Trap 律动鼓组 / UKG 鼓组）。
   * 切到关或滴答档时立即掐掉鼓组余音；切到鼓组档时合成器在首个鼓点才懒加载。
   */
  setMetronomeStyle(style: MetronomeStyle): void {
    if (style === this.metroStyle) return;
    if (style === 'off' || style === 'tick') this.drumMachine?.releaseAll();
    this.metroStyle = style;
    // 切换律型时从头起拍，让新风格的 8 拍主题从第 1 拍开始
    this.metro.drumStep = 0;
  }

  getMetronomeStyle(): MetronomeStyle {
    return this.metroStyle;
  }

  /**
   * 全局节拍器正在发声时，返回下一拍的绝对音频时间；未运行或音色为「关」时返回 null。
   * 跟弹视图据此把起播对齐到节拍器拍点（与进行演示的对齐逻辑一致）。
   */
  nextMetronomeBeatTime(): number | null {
    if (!this.metro.enabled || !this.metro.timer || this.metroStyle === 'off') return null;
    return this.metro.nextTime;
  }

  /** 全局节拍器当前 BPM：对齐起播时用它计算预备拍拍长 */
  getMetronomeBpm(): number {
    return this.metro.bpm;
  }

  /** 设置鼓组总线电平（dB）；未解锁时只记值，unlock 建链后补设 */
  setDrumLevelDb(db: number): void {
    this.drumLevelDb = db;
    this.drumMachine?.setLevelDb(db);
  }

  /** 设置乐器总线电平（dB）；未解锁时只记值，unlock 建链后补设 */
  setInstrumentLevelDb(db: number): void {
    this.instrumentLevelDb = db;
    if (!this.instrumentBus) return;
    this.instrumentBus.gain.setTargetAtTime(dbToGain(db), Tone.now(), 0.015);
  }

  setBpm(bpm: number): void {
    this.metro.bpm = clampBpm(bpm);
  }

  setMeter(meter: Meter): void {
    if (meterKey(meter) !== meterKey(this.metro.meter)) {
      this.metro.meter = { ...meter };
      this.metro.beatInBar = 0;
      this.metro.skipFirstBoundary = true;
    }
  }

  setBeats(beats: number): void {
    if (beats !== this.metro.beats) {
      this.metro.beats = beats;
      this.resetChordPhase();
    }
  }

  /**
   * 开启节拍器。经典滴答（正弦脉冲直连 destination）与鼓组（合成打击乐）都是纯合成，
   * 不依赖 Rhodes 采样，因此启动条件只看音频主链是否已建立，而非 sampler.loaded。
   * 若主链尚未建立（音频未解锁），此处只置位 enabled，待 unlock 完成后由
   * startMetronomeIfEnabled() 补启动——避免"按钮显示开却静音"。
   */
  setEnabled(enabled: boolean): void {
    this.metro.enabled = enabled;
    if (!enabled) {
      this.stopMetronome();
      return;
    }
    if (this.isMetronomeRunnable()) this.startMetronome();
  }

  /** 节拍器可发声的前置条件：Tone 主链已建立且音频上下文在运行 */
  private isMetronomeRunnable(): boolean {
    return this.compressor !== null && Tone.getContext().state === 'running';
  }

  /** 音频解锁后的补启动：覆盖"先开节拍器、后激活声音"的顺序 */
  private startMetronomeIfEnabled(): void {
    if (this.metro.enabled && this.isMetronomeRunnable()) this.startMetronome();
  }

  /** 用户手动切换和弦时重置和弦内拍相位 */
  resetChordPhase(): void {
    this.metro.beatInChord = 0;
    this.metro.skipFirstBoundary = false;
  }

  private get ctx(): AudioContext {
    return Tone.getContext().rawContext as AudioContext;
  }

  /**
   * 起拍：演示进行中时向前对齐到下一个预览拍点，首声落到该拍后才发声；
   * 对齐等待期间轮询照常运行但静默，和弦进行完全不中断。无演示可对齐时沿用 0.1s 起排。
   */
  private startMetronome(): void {
    if (this.metro.timer) return;
    const now = this.ctx.currentTime;
    // 只能向前对齐：音频时间不可回退，取第一个仍有足够调度余量的预览拍点
    const alignIdx = this.previewBeats.findIndex((t) => t >= now + ALIGN_LEAD);
    if (alignIdx >= 0) {
      this.previewBeatIndex = alignIdx;
      this.metroFollowsPreview = true;
      this.metro.nextTime = this.previewBeats[alignIdx];
    } else {
      this.metroFollowsPreview = false;
      this.metro.nextTime = now + 0.1;
    }
    this.metro.beatInBar = 0;
    this.metro.beatInChord = 0;
    this.metro.drumStep = 0;
    this.metro.skipFirstBoundary = true;
    this.metro.pendingFirstBeat = true;
    this.metro.timer = setInterval(() => this.scheduler(), POLL_INTERVAL);
  }

  /** 演示中起拍是否仍在静默等待下一个预览拍点 */
  isMetronomeAligning(): boolean {
    return this.metro.enabled && this.metro.pendingFirstBeat && this.metro.timer !== 0;
  }

  private stopMetronome(): void {
    if (this.metro.timer) {
      clearInterval(this.metro.timer);
      this.metro.timer = 0 as unknown as ReturnType<typeof setInterval>;
    }
  }

  private scheduler(): void {
    if (!this.metro.enabled) return;
    const ctx = this.ctx;
    const spb = 60 / this.metro.bpm;
    // 音频上下文被挂起（切后台 / 熄屏）后恢复会积累时间债：一次性补排会轰鸣，
    // 落后超过一拍则把起点拉回当前时刻重新起拍，保证开启后立刻听到稳定节拍。
    if (this.metro.nextTime < ctx.currentTime - spb) {
      if (this.metroFollowsPreview) {
        // 后台恢复后不能回头补排过期拍点：重新向前对齐当前演示的下一拍
        const idx = this.previewBeats.findIndex((t) => t >= ctx.currentTime + ALIGN_LEAD);
        if (idx >= 0) {
          this.previewBeatIndex = idx;
          this.metro.nextTime = this.previewBeats[idx];
        } else {
          this.metroFollowsPreview = false;
          this.metro.nextTime = ctx.currentTime + 0.05;
        }
      } else {
        this.metro.nextTime = ctx.currentTime + 0.05;
      }
    }
    while (this.metro.nextTime < ctx.currentTime + LOOKAHEAD) {
      const t = this.metro.nextTime;
      const { beatInBar, beatInChord, beats, meter, drumStep } = this.metro;
      // 跟随演示网格时鼓点细分按真实拍距展开，跨拍号 / 循环边界不漂移
      const followingBeat = this.metroFollowsPreview && this.previewBeatIndex + 1 < this.previewBeats.length
        ? this.previewBeats[this.previewBeatIndex + 1]
        : null;
      const beatSpb = followingBeat !== null ? Math.max(0.05, followingBeat - t) : spb;
      // 拍网格统一：关档静默；经典滴答走正弦脉冲，其余走 drumBus 合成打击乐
      // 鼓组使用独立 8 拍计数，与小节拍号 / 和弦拍数解耦
      if (this.metroStyle === 'off') {
        // 关闭档不发声（UI 选择 off 时也会 setEnabled(false)，此处兜底）
      } else if (this.metroStyle === 'tick') {
        this.scheduleClick(t, beatAccent(meter, beatInBar));
      } else {
        this.scheduleDrums(t, drumStep, beatSpb);
      }
      const delay = Math.max(0, (t - ctx.currentTime) * 1000);
      window.setTimeout(() => {
        if (!this.metro.enabled) return;
        if (this.metro.pendingFirstBeat) {
          this.metro.pendingFirstBeat = false;
          this.callbacks?.onFirstBeat?.();
        }
        this.callbacks?.onBeat(beatInBar);
        if (beatInChord === 0) {
          if (this.metro.skipFirstBoundary) {
            this.metro.skipFirstBoundary = false;
          } else {
            this.callbacks?.onChordBoundary();
          }
        }
        if (beats > 1 && beatInChord === beats - 2) this.callbacks?.onChordApproach?.();
        if (beatInChord === beats - 1) this.callbacks?.onLastBeatOfChord();
      }, delay);
      this.metro.beatInBar = (beatInBar + 1) % meter.numerator;
      this.metro.beatInChord = (beatInChord + 1) % beats;
      this.metro.drumStep = (drumStep + 1) % DRUM_LOOP_BEATS;
      if (this.metroFollowsPreview) {
        const nextIdx = this.previewBeatIndex + 1;
        if (nextIdx < this.previewBeats.length) {
          this.previewBeatIndex = nextIdx;
          this.metro.nextTime = this.previewBeats[nextIdx];
        } else {
          // 演示拍点已排完：无缝交还 60/BPM 自由网格，最后一拍之后继续按拍走
          this.metroFollowsPreview = false;
          this.metro.nextTime = t + spb;
        }
      } else {
        this.metro.nextTime += spb;
      }
    }
  }

  /** 30ms 短促高频正弦包络：按拍号重音级别区分主重音、次重音与弱拍 */
  private scheduleClick(time: number, accentLevel: number): void {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const frequency = accentLevel >= 2 ? 1100 : accentLevel === 1 ? 900 : 720;
    const peak = accentLevel >= 2 ? 0.5 : accentLevel === 1 ? 0.38 : 0.26;
    osc.frequency.value = frequency;
    osc.type = 'sine';
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.exponentialRampToValueAtTime(peak, time + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.03);
    osc.connect(gain).connect(ctx.destination);
    osc.start(time);
    osc.stop(time + 0.05);
  }

  /**
   * 按律型表排程 8 拍循环内的鼓点。复用 scheduler 给出的拍起点 t 与拍长 spb，
   * 每拍按拍内小数偏移展开：命中时间 = t + offsetBeats × spb + lateMs / 1000
   * （0.5 = 8 分、0.25 = 16 分、0.625 = 32 分）。所有触发走原生 AudioContext 时钟。
   * drumStep 是独立的 0~7 循环计数，与小节拍号 / 和弦拍数解耦。
   */
  private scheduleDrums(time: number, drumStep: number, spb: number): void {
    const machine = this.drumMachine;
    if (!machine) return;
    // 收窄到鼓组档位（off / tick 由 scheduler 分流，不会进到这里）
    if (this.metroStyle === 'off' || this.metroStyle === 'tick') return;
    const style = this.metroStyle;
    const pattern = DRUM_PATTERNS[style];
    const hits = pattern[drumStep % pattern.length];
    if (!hits) return;
    for (const hit of hits) {
      // offsetBeats 为拍内小数偏移：0.25 = 16 分、0.625 = 32 分（trap 镲花）
      const at = time + hit.offsetBeats * spb + (hit.lateMs ?? 0) / 1000;
      switch (hit.voice) {
        case 'kick':
          machine.triggerKick(at, hit.velocity, hit.decay);
          break;
        case 'snare':
          machine.triggerSnare(at, hit.velocity);
          break;
        case 'hat':
          machine.triggerHat(at, hit.velocity);
          break;
      }
    }
  }
}
