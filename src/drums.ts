/**
 * ChordFlow 轻量合成鼓组：808/909 式减法与音高包络合成。
 *
 * 三件套全部由原生 Web Audio 实时合成、无采样文件：
 * - Kick   正弦载波 155Hz → 48Hz（前 60ms 下坠）+ 0.28s 衰减；
 * - Snare  白噪声经 1.8kHz 带通 + 190Hz 三角波腔体音；
 * - Hat    白噪声经 7.5kHz 高通，0.04s 极短衰减。
 *
 * 关键：与经典滴答（audio.ts 的 scheduleClick）共用同一套原生 AudioContext 时钟与
 * 绝对时间戳触发，不再经过 Tone.js 的 triggerAttackRelease 转换层——后者会把以
 * ctx.currentTime 为基准排程的鼓点钳制到过期时刻，导致鼓组整体静音。
 *
 * 总线 drumBus(原生 GainNode, -8dB) 直挂主链 compressor，绕开键盘专用的
 * velocityFilter / chorus / lowShelf，底鼓低频不被削平、镲片高频不被误切。
 *
 * 性能：合成器按需构建（每次命中创建短命节点，stop 后自动回收），噪声缓冲单例复用；
 * 不选中鼓组档时不产生任何节点，零常驻 CPU 开销。
 */

/** dB → 线性幅度：鼓总线电平以 dB 存储，写入 GainNode 时统一换算 */
function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

/** drumBus 默认增益：-8dB（线性幅度），鼓组默认垫在键盘演奏之下 */
const DRUM_BUS_GAIN = dbToGain(-8);

/** 各声部相对增益（线性，dB → amplitude），底鼓最响、镲片最轻 */
const KICK_LEVEL = Math.pow(10, -3 / 20);
const SNARE_NOISE_LEVEL = Math.pow(10, -6 / 20);
const SNARE_BODY_LEVEL = Math.pow(10, -11 / 20);
const HAT_LEVEL = Math.pow(10, -12 / 20);

/** Kick 音高包络：起点 155Hz，60ms 内指数下坠到 48Hz（808 式短促「咚」） */
const KICK_START_HZ = 155;
const KICK_END_HZ = 48;
const KICK_PITCH_DECAY = 0.06;
export const KICK_DECAY = 0.28;

/** 单个短命鼓声的峰值下限，避免 exponentialRamp 因 0 值抛错 */
const MIN_GAIN = 0.0001;

export class DrumMachine {
  private readonly ctx: AudioContext;
  private readonly drumBus: GainNode;
  private readonly noiseBuffer: AudioBuffer;
  /** 当前用户电平（dB）：重新激活鼓总线时按此恢复，不再写死默认值 */
  private levelDb = -8;
  /** 切到「关 / 经典滴答」时静音鼓总线，掐掉已排入前瞻窗口的余鼓点 */
  private active = true;

  constructor(ctx: AudioContext, dest: AudioNode) {
    this.ctx = ctx;
    this.drumBus = ctx.createGain();
    this.drumBus.gain.value = DRUM_BUS_GAIN;
    this.drumBus.connect(dest);
    // 2 秒白噪声缓冲单例复用：每次命中以随机偏移读取，避免重复分配与周期性重复
    const length = Math.floor(ctx.sampleRate * 2);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
    this.noiseBuffer = buffer;
  }

  /**
   * 调整鼓组总线电平（dB）：setTargetAtTime 平滑过渡，避免实时调节时产生爆音。
   * 静音档（off / tick）只记住设定，待下次 reactivate 时生效。
   */
  setLevelDb(db: number): void {
    this.levelDb = db;
    if (!this.active) return;
    const now = this.ctx.currentTime;
    this.drumBus.gain.cancelScheduledValues(now);
    this.drumBus.gain.setTargetAtTime(dbToGain(db), now, 0.015);
  }

  /** 恢复鼓总线增益（选中鼓组档 / 首次触发时调用），与原生时钟同基准即时生效 */
  private reactivate(): void {
    if (this.active) return;
    this.active = true;
    const now = this.ctx.currentTime;
    this.drumBus.gain.cancelScheduledValues(now);
    this.drumBus.gain.setValueAtTime(dbToGain(this.levelDb), now);
  }

  /** 触发底鼓。decay 可覆盖衰减秒数（trap 808 用更长尾音）。 */
  triggerKick(time: number, velocity: number, decay = KICK_DECAY): void {
    this.reactivate();
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(KICK_START_HZ, time);
    osc.frequency.exponentialRampToValueAtTime(KICK_END_HZ, time + KICK_PITCH_DECAY);
    const peak = Math.max(MIN_GAIN, velocity * KICK_LEVEL);
    gain.gain.setValueAtTime(MIN_GAIN, time);
    gain.gain.exponentialRampToValueAtTime(peak, time + 0.002);
    gain.gain.exponentialRampToValueAtTime(MIN_GAIN, time + decay);
    osc.connect(gain).connect(this.drumBus);
    osc.start(time);
    osc.stop(time + decay + 0.02);
  }

  /** 白噪声经滤波器与幅度包络的一次短命命中 */
  private noiseHit(
    time: number,
    velocity: number,
    level: number,
    decay: number,
    filterType: BiquadFilterType,
    frequency: number,
    q: number
  ): void {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.value = frequency;
    filter.Q.value = q;
    const gain = this.ctx.createGain();
    const peak = Math.max(MIN_GAIN, velocity * level);
    gain.gain.setValueAtTime(MIN_GAIN, time);
    gain.gain.exponentialRampToValueAtTime(peak, time + 0.001);
    gain.gain.exponentialRampToValueAtTime(MIN_GAIN, time + decay);
    src.connect(filter).connect(gain).connect(this.drumBus);
    src.start(time, Math.random() * 0.5);
    src.stop(time + decay + 0.02);
  }

  triggerSnare(time: number, velocity: number): void {
    this.reactivate();
    // 噪声层：1.8kHz 带通，0.13s 衰减
    this.noiseHit(time, velocity, SNARE_NOISE_LEVEL, 0.13, 'bandpass', 1800, 0.9);
    // 腔体层：190Hz 三角波，0.08s 极短衰减
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.value = 190;
    const peak = Math.max(MIN_GAIN, velocity * SNARE_BODY_LEVEL);
    gain.gain.setValueAtTime(MIN_GAIN, time);
    gain.gain.exponentialRampToValueAtTime(peak, time + 0.001);
    gain.gain.exponentialRampToValueAtTime(MIN_GAIN, time + 0.08);
    osc.connect(gain).connect(this.drumBus);
    osc.start(time);
    osc.stop(time + 0.1);
  }

  triggerHat(time: number, velocity: number): void {
    this.reactivate();
    // 7.5kHz 高通，0.04s 极短衰减
    this.noiseHit(time, velocity, HAT_LEVEL, 0.04, 'highpass', 7500, 0.7);
  }

  /**
   * 切到「关 / 经典滴答」档时调用：静音鼓总线，掐掉已排程但尚未发声的鼓点。
   * 节点短命自回收，无需显式 release 合成器。
   */
  releaseAll(): void {
    const now = this.ctx.currentTime;
    this.active = false;
    this.drumBus.gain.cancelScheduledValues(now);
    this.drumBus.gain.setValueAtTime(this.drumBus.gain.value, now);
    this.drumBus.gain.linearRampToValueAtTime(0, now + 0.02);
  }
}
