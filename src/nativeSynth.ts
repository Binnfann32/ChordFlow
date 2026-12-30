/**
 * 轻量原生 Web Audio 复音合成器：承载正弦软垫、减法铜管与模拟电钢琴三个纯合成音色。
 *
 * 为什么不用 Tone.PolySynth：
 * - 每个 PolySynth 实例会向 Tone 上下文注册一个 1ms 的 GC 定时器（Tone 源码 PolySynth 构造函数），
 *   七档声像 × 三种合成音色 = 21 个常驻定时器，音频线程一忙主线程就抖；
 * - 每个声部包含 OmniOscillator / FatOscillator / 两组 Signal / AmplitudeEnvelope / output Gain，
 *   十几个原生节点叠加，而这里每音只需要 2 个主振荡器 + 1 个增益（滤波音色多一颗低通，
 *   模拟电钢琴重击时才额外混入一层高次谐波）；
 * - 空闲时本引擎不创建任何音频节点，节点随 noteOn 建立、随释音结束自动回收。
 *
 * 音色要点：
 * - partials 与 Tone.Oscillator.partials 同义：下标 0 = 基频（浏览器 PeriodicWave 的下标 0 是 DC，需整体后移一位）；
 * - fatsine count=2 的两路相位差 180°，各自音量 -6 - count*1.1 = -8.2dB，spread 按 ±spread/2 分配；
 * - envelope：attack 线性、decay/release 纯 setTargetAtTime 指数逼近（无断点），
 *   nativeSynth 的 releaseTail 在松键后先给一小段缓冲，再进入 release；
 * - createPeriodicWave 不禁用归一化，与 Tone 的默认行为一致，保证响度不变；
 * - 减法铜管走原生锯齿波 + 每声部低通，滤波器包络随每音独立排程，不受共享 AudioParam 影响。
 */

/** Sampler / 合成器共用的最小发声接口 */
export interface NoteSource {
  triggerAttackRelease(note: string, duration: number, time?: number, velocity?: number, pan?: number): void;
  triggerAttack(note: string, time?: number, velocity?: number, pan?: number): void;
  triggerRelease(note: string, time?: number): void;
  releaseAll(): void;
  /** 可选：触键瞬间的失谐扫动（正弦软垫的 VCO 呼吸感） */
  applyDetuneTransient?(note: string, time: number, cents: number, ramp: number): void;
  /** 可选：把刚触发的这一颗音整体向下滑音（semitones 为正 = 下滑的半音数，ramp 为秒） */
  bendDown?(note: string, time: number, semitones: number, ramp: number): void;
}

export interface NativeSynthEnvelope {
  attack: number;
  decay: number;
  sustain: number;
  release: number;
  /** 松键后的缓冲段（秒）：先维持住音色，再进入 release；0 = 旧行为 */
  releaseTail?: number;
}

/** 每声部低通滤波器包络（Minimoog 风格减法铜管的核心） */
export interface NativeSynthFilter {
  /** 共振 Q（dB）：最轻弹 → 最重击。轻弹时压低，避免低频共振峰把"闷"变成"嗡" */
  qMin: number;
  qMax: number;
  /** 起音峰值截止的两个端点（Hz）：最轻弹 → 最重击，按力度区间归一化映射 */
  peakMin: number;
  peakMax: number;
  /** 稳态截止的两个端点（Hz），与峰值一样按力度区间归一化映射 */
  sustainMin: number;
  sustainMax: number;
  /** 峰值到达时间 / 回落到稳态的时间（秒） */
  attack: number;
  decay: number;
  /** 释音终点截止（Hz） */
  releaseBase: number;
  /** 力度→截止的曲线指数：1 = 线性；>1 让轻弹更柔、重击才明显打开（默认 1） */
  mapExp?: number;
}

export interface NativeSynthOptions {
  ctx: AudioContext;
  destination: AudioNode;
  /** 与 Tone.Oscillator.partials 同义：下标 0 为基频；与 oscillatorType 二选一 */
  partials?: number[];
  /** 原生振荡器类型（如 'sawtooth'）；给出时优先于 partials */
  oscillatorType?: OscillatorType;
  /** fatsine 两路的失谐总宽度（cents）；给出 detunes 时此项被忽略 */
  spread: number;
  /** 显式逐振荡器失谐（cents）；长度即振荡器数量，用于 Minimoog 三锯齿 +5¢ / −6¢ */
  detunes?: number[];
  /** 基准失谐（cents）；早期风琴配置 -1200，用于把分音基准降一个八度 */
  detune?: number;
  envelope: NativeSynthEnvelope;
  /** 对应 Tone.Synth 的 volume（dB） */
  volume: number;
  /** 存在时为每声部插入独立低通并排程滤波器包络 */
  filter?: NativeSynthFilter;
  /** 重击时混入的高次谐波层分音表（下标 0 = 基频） */
  brightPartials?: number[];
  /** 高次谐波层的最大混入比例（0~1），按力度平滑缩放；默认 0 */
  brightMax?: number;
}

const MIN_GAIN = 0.00001;
const FAT_COUNT = 2;
/**
 * 力度下限：合成音色的 gainCurve 为 0.35 + 0.65·v^0.8，最轻弹对应 velocity = 0.35。
 * 滤波器截止按 [VELOCITY_FLOOR, 1] 归一化映射到 peakMin / peakMax 两个端点。
 */
const VELOCITY_FLOOR = 0.22;

/** 把 gainCurve 输出的力度映射到 [0,1]，覆盖整个可用动态范围 */
function velocityT(velocity: number): number {
  return Math.min(1, Math.max(0, (velocity - VELOCITY_FLOOR) / (1 - VELOCITY_FLOOR)));
}
/** Tone.FatOscillator 每路振荡器的内建增益：-6 - count*1.1 dB，两路相加 */
const FAT_SCALE = FAT_COUNT * Math.pow(10, (-6 - FAT_COUNT * 1.1) / 20);
/**
 * 自动化起点的最小前瞻（秒）。
 * 若排程时间 ≤ 当前音频时间，linearRampToValueAtTime 的斜坡会被跳过一段，
 * 音量/截止从 0 瞬间跳到斜坡中段的数值，听感就是起音一记 click。
 * 4ms 远小于 Tone 默认 100ms 的 lookAhead，延迟可忽略。
 */
const MIN_LEAD = 0.004;
/** 单个合成器音色最多保留的常驻声部数；超出时平滑淡出最早空闲的那个 */
const MAX_VOICES = 32;
/** 声部完全闲置后延迟回收的时间（秒） */
const IDLE_TRIM_GRACE = 0.6;
/** 抢占声部时的淡出长度（秒），避免硬切造成的 click */
const STEAL_FADE = 0.006;

const SEMITONES: Record<string, number> = {
  C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5,
  'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11,
};

function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

/** 音名（含升/降号）转频率；与 Tone.Frequency(note).toFrequency() 等价 */
function noteToFrequency(note: string): number {
  const m = /^([A-G][b#]?)(-?\d+)$/.exec(note);
  if (!m) return 440;
  const midi = (Number.parseInt(m[2], 10) + 1) * 12 + SEMITONES[m[1]];
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * 按 Tone.Oscillator._getRealImaginary 的公式生成 PeriodicWave。
 * Tone 的 partials[0] 是基频，浏览器的 real[0]/imag[0] 是 DC，因此谐波 n = i + 1。
 */
function buildWave(ctx: AudioContext, partials: number[], phaseDeg: number): PeriodicWave {
  const real = new Float32Array(partials.length + 1);
  const imag = new Float32Array(partials.length + 1);
  const phase = (phaseDeg * Math.PI) / 180;
  for (let i = 0; i < partials.length; i++) {
    const n = i + 1;
    const b = partials[i];
    real[n] = -b * Math.sin(phase * n);
    imag[n] = b * Math.cos(phase * n);
  }
  return ctx.createPeriodicWave(real, imag);
}

/**
 * 指数逼近目标值。
 *
 * 只用 setTargetAtTime：它从当前值出发连续逼近，绝对不会产生断点。
 * 早期版本照搬 Tone.Param.exponentialApproachValueAtTime，在 90% 处插入
 * cancelAndHoldAtTime 再接 linearRampToValueAtTime 收尾——linearRamp 的起点值是实时计算的，
 * 和被 hold 住的值对不上就会跳变，实测在 brass 滤波器包络 0.21s 处产生单帧 ~9dB 的 click。
 * 纯指数逼近在 duration 内已收敛到目标附近（残余 < -20dB），听感与原曲线一致且无断点。
 */
function approach(param: AudioParam, target: number, at: number, duration: number): void {
  if (duration <= 0) {
    param.setValueAtTime(target, at);
    return;
  }
  param.setTargetAtTime(target, at, Math.log(duration + 1) / Math.log(200));
}

/** 给定触键后经过的秒数，估算包络当前值（用于提前排程的释音起点） */
function envelopeValueAt(elapsed: number, peak: number, env: NativeSynthEnvelope): number {
  if (elapsed <= 0) return 0;
  if (elapsed < env.attack) return (peak * elapsed) / env.attack;
  const afterAttack = elapsed - env.attack;
  const sustain = peak * env.sustain;
  if (afterAttack >= env.decay) return sustain;
  const tc = Math.log(env.decay + 1) / Math.log(200);
  return sustain + (peak - sustain) * Math.exp(-afterAttack / tc);
}

interface Voice {
  note: string;
  oscs: OscillatorNode[];
  gain: GainNode;
  panner: StereoPannerNode;
  /** 仅减法铜管等配置滤波器的音色持有 */
  filter?: BiquadFilterNode;
  /** 该声部的稳态截止，供提前排程的释音使用 */
  filterSustain?: number;
  /** 模拟电钢琴的重击高次谐波层 */
  brightGain?: GainNode;
  brightOscs: OscillatorNode[];
  /** 本次触键混入的高次谐波比例，供提前排程的释音使用 */
  brightLevel: number;
  peak: number;
  startAt: number;
  released: boolean;
  /** 释音的实际起点；已排程但尚未到达的释音仍可被 releaseAll 抢先取消 */
  releaseAt: number;
  /** 释音完全结束的时间；早于它的声部不会被复用 */
  busyUntil: number;
}

export class NativeWavetableSynth implements NoteSource {
  private readonly ctx: AudioContext;
  private readonly destination: AudioNode;
  private readonly waves: PeriodicWave[];
  /** 重击谐波层的两条 PeriodicWave（0° / 180°） */
  private readonly brightWaves: PeriodicWave[];
  /** 重击谐波层的最大混入比例 */
  private readonly brightMax: number;
  private readonly oscType: OscillatorType;
  private readonly filterCfg: NativeSynthFilter | undefined;
  private readonly env: NativeSynthEnvelope;
  private readonly baseDetune: number;
  private readonly spread: number;
  private readonly detunes: number[] | undefined;
  private readonly oscCount: number;
  private readonly peakScale: number;
  /** 按住中的音：note → voice */
  private readonly held = new Map<string, Voice>();
  /** 声部池：振荡器常驻运行，按键只做参数自动化，不再创建 / 销毁节点 */
  private readonly pool: Voice[] = [];
  private trimTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: NativeSynthOptions) {
    this.ctx = options.ctx;
    this.destination = options.destination;
    this.env = options.envelope;
    this.baseDetune = options.detune ?? 0;
    this.spread = options.spread;
    this.detunes = options.detunes;
    this.oscCount = options.detunes?.length ?? FAT_COUNT;
    // 三锯齿时按振荡器数量等比缩小总增益，避免厚度增加的同时电平也跟着涨
    this.peakScale = dbToGain(options.volume) * FAT_SCALE * (FAT_COUNT / this.oscCount);
    this.filterCfg = options.filter;
    this.oscType = options.oscillatorType ?? 'sine';
    // 与 Tone.FatOscillator 完全一致：count=2、phase 偏移 0° / 180°；原生类型（锯齿）时不生成波形
    this.waves = options.partials
      ? [buildWave(options.ctx, options.partials, 0), buildWave(options.ctx, options.partials, 180)]
      : [];
    this.brightWaves = options.brightPartials
      ? [buildWave(options.ctx, options.brightPartials, 0), buildWave(options.ctx, options.brightPartials, 180)]
      : [];
    this.brightMax = Math.min(1, Math.max(0, options.brightMax ?? 0));
  }

  private detuneOf(index: number): number {
    if (this.detunes) return this.baseDetune + this.detunes[index];
    return this.baseDetune + (index === 0 ? -this.spread / 2 : this.spread / 2);
  }

  /**
   * 新建一个常驻声部：振荡器立即启动并一直运行，增益恒为 0 等待被触发。
   * 不再 stop / disconnect —— 每次按键创建销毁节点会引入两类爆音：
   * 振荡器 start 瞬间从 0 跳到波形初始相位值的阶跃，以及旧声部拆除时对链路的扰动。
   */
  private createVoice(): Voice {
    const gain = this.ctx.createGain();
    gain.gain.value = 0;
    const panner = this.ctx.createStereoPanner();
    panner.pan.value = 0;
    panner.connect(this.destination);
    let filter: BiquadFilterNode | undefined;
    if (this.filterCfg) {
      filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.Q.value = this.filterCfg.qMax;
      filter.frequency.value = this.filterCfg.sustainMin;
      filter.connect(gain);
    }
    gain.connect(panner);
    let brightGain: GainNode | undefined;
    const brightOscs: OscillatorNode[] = [];
    if (this.brightWaves.length) {
      brightGain = this.ctx.createGain();
      brightGain.gain.value = 0;
      brightGain.connect(filter ?? gain);
      this.brightWaves.forEach((wave, i) => {
        const osc = this.ctx.createOscillator();
        osc.setPeriodicWave(wave);
        osc.detune.value = this.baseDetune + (i === 0 ? -this.spread / 2 : this.spread / 2);
        osc.connect(brightGain!);
        osc.start();
        brightOscs.push(osc);
      });
    }
    const oscs = this.waves.length
      ? this.waves.map((wave, i) => {
          const osc = this.ctx.createOscillator();
          osc.setPeriodicWave(wave);
          osc.detune.value = this.detuneOf(i);
          osc.connect(filter ?? gain);
          osc.start();
          return osc;
        })
      : Array.from({ length: this.oscCount }, (_, i) => {
          const osc = this.ctx.createOscillator();
          osc.type = this.oscType;
          osc.detune.value = this.detuneOf(i);
          osc.connect(filter ?? gain);
          osc.start();
          return osc;
        });
    return {
      note: '',
      oscs,
      brightOscs,
      brightGain,
      brightLevel: 0,
      gain,
      panner,
      filter,
      peak: 0,
      startAt: 0,
      released: true,
      releaseAt: 0,
      busyUntil: 0,
    };
  }

  /** 取一个已释音完毕的声部；池子空了才新建，超出上限时对最早的声部做短暂淡出再复用 */
  private acquireVoice(note: string, at: number, pan: number): Voice {
    let voice = this.pool.find((v) => v.busyUntil <= at);
    if (!voice) {
      if (this.pool.length >= MAX_VOICES) {
        voice = this.pool.reduce((a, b) => (a.busyUntil <= b.busyUntil ? a : b));
        if (this.held.get(voice.note) === voice) this.held.delete(voice.note);
        this.fadeOutForSteal(voice, at);
      } else {
        voice = this.createVoice();
        this.pool.push(voice);
      }
    }
    const freq = noteToFrequency(note);
    voice.note = note;
    voice.startAt = at;
    voice.released = false;
    voice.releaseAt = Infinity;
    voice.busyUntil = Infinity;
    voice.filterSustain = undefined;
    voice.brightLevel = 0;
    voice.oscs.forEach((osc, i) => {
      osc.frequency.cancelScheduledValues(at);
      osc.frequency.setValueAtTime(freq, at);
      osc.detune.cancelScheduledValues(at);
      osc.detune.setValueAtTime(this.detuneOf(i), at);
    });
    voice.brightOscs.forEach((osc, i) => {
      osc.frequency.cancelScheduledValues(at);
      osc.frequency.setValueAtTime(freq, at);
      osc.detune.cancelScheduledValues(at);
      osc.detune.setValueAtTime(this.baseDetune + (i === 0 ? -this.spread / 2 : this.spread / 2), at);
    });
    if (voice.brightGain) {
      const bg = voice.brightGain.gain;
      bg.cancelScheduledValues(at);
      bg.setValueAtTime(0, at);
    }
    const g = voice.gain.gain;
    g.cancelScheduledValues(at);
    g.setValueAtTime(0, at);
    const p = voice.panner.pan;
    p.cancelScheduledValues(at);
    p.setValueAtTime(Math.min(1, Math.max(-1, pan)), at);
    if (voice.filter && this.filterCfg) {
      const fp = voice.filter.frequency;
      fp.cancelScheduledValues(at);
      fp.setValueAtTime(this.filterCfg.sustainMin, at);
    }
    return voice;
  }

  /** 抢占正在发声 / 释放尾段中的声部：在起始点前做几毫秒淡出，避免硬切跳变 */
  private fadeOutForSteal(voice: Voice, at: number): void {
    const now = this.ctx.currentTime;
    const fadeEnd = Math.max(now + 0.001, at - 0.001);
    const fadeFrom = Math.max(now, fadeEnd - STEAL_FADE);
    const fade = (param: AudioParam | undefined): void => {
      if (!param) return;
      try {
        param.cancelAndHoldAtTime(fadeFrom);
      } catch {
        param.cancelScheduledValues(fadeFrom);
      }
      param.linearRampToValueAtTime(0, fadeEnd);
    };
    fade(voice.gain.gain);
    fade(voice.brightGain?.gain);
    voice.released = true;
    voice.releaseAt = fadeEnd;
    voice.busyUntil = fadeEnd;
  }

  /** 为下一次清理挂定时器：让完全闲置的振荡器不再长期占用音频线程 */
  private scheduleIdleTrim(): void {
    if (this.trimTimer !== null) {
      window.clearTimeout(this.trimTimer);
      this.trimTimer = null;
    }
    if (this.pool.length === 0) return;
    const now = this.ctx.currentTime;
    let maxEnd = now;
    for (const voice of this.pool) {
      if (Number.isFinite(voice.busyUntil)) maxEnd = Math.max(maxEnd, voice.busyUntil);
    }
    const delay = Math.max(250, (maxEnd - now + IDLE_TRIM_GRACE) * 1000);
    this.trimTimer = window.setTimeout(() => {
      this.trimTimer = null;
      this.trimIdleVoices();
    }, delay);
  }

  /** 回收已静音且不再被按住的声部；仍按住的声部保留，等松键后再回收 */
  private trimIdleVoices(): void {
    const now = this.ctx.currentTime;
    const heldVoices = new Set(this.held.values());
    const keep: Voice[] = [];
    for (const voice of this.pool) {
      if (heldVoices.has(voice) || voice.busyUntil > now + 0.05) {
        keep.push(voice);
      } else {
        this.disposeVoice(voice);
      }
    }
    this.pool.length = 0;
    this.pool.push(...keep);
    // 只被按住的声部保留时不需要空转定时器：松键调用 scheduleRelease 时会重新挂上
    if (keep.some((v) => Number.isFinite(v.busyUntil) && v.busyUntil > now)) this.scheduleIdleTrim();
  }

  private disposeVoice(voice: Voice): void {
    try {
      for (const osc of voice.oscs) {
        osc.stop();
        osc.disconnect();
      }
      for (const osc of voice.brightOscs) {
        osc.stop();
        osc.disconnect();
      }
      voice.brightGain?.disconnect();
      voice.filter?.disconnect();
      voice.gain.disconnect();
      voice.panner.disconnect();
    } catch {
      /* 已停止或已断开的节点重复清理时忽略 */
    }
  }

  /** 铜管特有的滤波器包络：低起点 → 快速冲到明亮峰值 → 回落到力度决定的稳态 */
  private scheduleFilterAttack(voice: Voice, at: number, velocity: number): void {
    const cfg = this.filterCfg;
    if (!cfg || !voice.filter) return;
    // 力度在 [VELOCITY_FLOOR, 1] 区间归一化；mapExp > 1 让轻弹端保持柔和，
    // 重击端才明显打开亮度，映射连续覆盖全动态范围。
    const t = Math.pow(velocityT(velocity), cfg.mapExp ?? 1);
    const peak = Math.min(18000, cfg.peakMin + (cfg.peakMax - cfg.peakMin) * t);
    const sustain = Math.min(18000, cfg.sustainMin + (cfg.sustainMax - cfg.sustainMin) * t);
    voice.filterSustain = sustain;
    // Q 随力度变化：轻弹时共振峰压低，才是真正的"闷"；重击时保留铜管的鼻音
    const q = voice.filter.Q;
    q.cancelScheduledValues(at);
    q.setValueAtTime(cfg.qMin + (cfg.qMax - cfg.qMin) * t, at);
    const p = voice.filter.frequency;
    p.cancelScheduledValues(at);
    p.setValueAtTime(Math.min(cfg.sustainMin, peak), at);
    p.linearRampToValueAtTime(peak, at + cfg.attack);
    approach(p, sustain, at + cfg.attack, cfg.decay);
  }

  private scheduleAttack(voice: Voice, at: number, velocity: number): void {
    const peak = Math.max(MIN_GAIN, velocity * this.peakScale);
    voice.peak = peak;
    voice.startAt = at;
    const g = voice.gain.gain;
    g.cancelScheduledValues(at);
    g.setValueAtTime(0, at);
    g.linearRampToValueAtTime(peak, at + this.env.attack);
    if (this.env.decay > 0 && this.env.sustain < 1) {
      approach(g, peak * this.env.sustain, at + this.env.attack, this.env.decay);
    }
    if (voice.brightGain && this.brightMax > 0) {
      // 高次谐波层从零平滑混入：轻弹完全不参与，重击才把钉音的高频层次推出来
      const level = this.brightMax * Math.pow(velocityT(velocity), 1.5);
      voice.brightLevel = level;
      const bg = voice.brightGain.gain;
      bg.cancelScheduledValues(at);
      bg.setValueAtTime(0, at);
      bg.linearRampToValueAtTime(level, at + this.env.attack);
    }
    this.scheduleFilterAttack(voice, at, velocity);
  }

  private scheduleRelease(voice: Voice, at: number, from: number): void {
    if (voice.released) return;
    voice.released = true;
    voice.releaseAt = at;
    const tail = Math.max(0, this.env.releaseTail ?? 0);
    const fadeAt = at + tail;
    if (this.filterCfg && voice.filter) {
      // 同样只用 setTargetAtTime：若提前松键，滤波器可能还没收敛到稳态，
      // 用 setValueAtTime 硬设稳态值会在释音起点造成一次跳变。
      const p = voice.filter.frequency;
      p.cancelScheduledValues(at);
      if (tail > 0) {
        const mid = Math.max(
          this.filterCfg.releaseBase,
          (voice.filterSustain ?? this.filterCfg.sustainMin) * 0.72
        );
        approach(p, mid, at, tail);
        approach(p, this.filterCfg.releaseBase, fadeAt, this.env.release);
      } else {
        approach(p, this.filterCfg.releaseBase, at, this.env.release);
      }
    }
    const g = voice.gain.gain;
    const start = Math.max(MIN_GAIN, from);
    // 提前排程时 g.value 还是「现在」的值，不能作为未来释音起点，显式传入估算值
    g.cancelScheduledValues(at);
    g.setValueAtTime(start, at);
    if (tail > 0) {
      // 松键后先给一小段可听见的延音，再进入原有的指数收尾，避免"刀切式"断音
      g.linearRampToValueAtTime(start * 0.86, fadeAt);
      approach(g, 0, fadeAt, this.env.release);
    } else {
      approach(g, 0, at, this.env.release);
    }
    if (voice.brightGain) {
      const bg = voice.brightGain.gain;
      bg.cancelScheduledValues(at);
      approach(bg, 0, at, tail + this.env.release);
    }
    // 声部保留在池中，等释音完全收敛后才允许被下一个音复用
    voice.busyUntil = fadeAt + this.env.release + 0.05;
    this.scheduleIdleTrim();
  }

  /** 把排程时间钳到「当前音频时间 + MIN_LEAD」，避免线性斜坡被跳过一段 */
  private safeTime(at: number): number {
    return Math.max(at, this.ctx.currentTime + MIN_LEAD);
  }

  triggerAttack(note: string, time?: number, velocity = 1, pan = 0): void {
    const at = this.safeTime(time ?? this.ctx.currentTime);
    const old = this.held.get(note);
    if (old && !old.released) {
      this.scheduleRelease(old, at, envelopeValueAt(at - old.startAt, old.peak, this.env));
    }
    const voice = this.acquireVoice(note, at, pan);
    this.scheduleAttack(voice, at, velocity);
    this.held.set(note, voice);
  }

  triggerRelease(note: string, time?: number): void {
    const voice = this.held.get(note);
    if (!voice) return;
    this.held.delete(note);
    const at = this.safeTime(time ?? this.ctx.currentTime);
    this.scheduleRelease(voice, at, envelopeValueAt(at - voice.startAt, voice.peak, this.env));
  }

  /** 定长音符：整条 ADSR 一次性排到绝对时间上，无需任何 setTimeout / Transport 事件 */
  triggerAttackRelease(note: string, duration: number, time?: number, velocity = 1, pan = 0): void {
    const at = this.safeTime(time ?? this.ctx.currentTime);
    const voice = this.acquireVoice(note, at, pan);
    this.scheduleAttack(voice, at, velocity);
    const releaseAt = at + Math.max(0.01, duration);
    this.scheduleRelease(voice, releaseAt, envelopeValueAt(releaseAt - at, voice.peak, this.env));
  }

  releaseAll(): void {
    const now = this.safeTime(this.ctx.currentTime);
    for (const voice of this.pool) {
      // 已进入实际释音尾段的声部不再打断；仅排程了未来释音的定长音符必须抢先掐掉
      if (voice.released && voice.releaseAt <= now) continue;
      const g = voice.gain.gain;
      g.cancelScheduledValues(now);
      g.setValueAtTime(Math.max(MIN_GAIN, g.value), now);
      g.linearRampToValueAtTime(0, now + 0.012);
      voice.released = true;
      voice.releaseAt = now;
      voice.busyUntil = now + 0.05;
      if (voice.brightGain) {
        const bg = voice.brightGain.gain;
        bg.cancelScheduledValues(now);
        bg.setValueAtTime(Math.max(MIN_GAIN, bg.value), now);
        bg.linearRampToValueAtTime(0, now + 0.012);
      }
      if (voice.filter) {
        const p = voice.filter.frequency;
        p.cancelScheduledValues(now);
        p.setValueAtTime(this.filterCfg?.releaseBase ?? 500, now);
      }
    }
    this.held.clear();
    this.scheduleIdleTrim();
  }

  /** 正弦软垫：只影响刚触发的那一颗 voice，不污染同一时刻的其它延音 */
  applyDetuneTransient(note: string, time: number, cents: number, ramp: number): void {
    const voice = this.held.get(note);
    if (!voice || voice.released) return;
    const at = this.safeTime(time);
    voice.oscs.forEach((osc, i) => {
      const base = this.detuneOf(i);
      const param = osc.detune;
      param.cancelScheduledValues(at);
      param.setValueAtTime(base + cents, at);
      param.linearRampToValueAtTime(base, at + ramp);
    });
  }

  /**
   * 变态判定错键滑音：把这一颗 voice 的全部振荡器一起向下滑（等半音数线性下滑 = 听感等比降调），
   * 只动这一颗音的 detune，同一时刻按住的其它延音不受影响。
   */
  bendDown(note: string, time: number, semitones: number, ramp: number): void {
    const voice = this.held.get(note);
    if (!voice || voice.released) return;
    const at = this.safeTime(time);
    const drop = -semitones * 100;
    const end = at + Math.max(0.02, ramp);
    voice.oscs.forEach((osc, i) => {
      const base = this.detuneOf(i);
      const param = osc.detune;
      param.cancelScheduledValues(at);
      param.setValueAtTime(base, at);
      param.linearRampToValueAtTime(base + drop, end);
    });
  }
}
