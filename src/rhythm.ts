/** 拍号与节奏型：把和弦规格转换成绝对时间音符事件，供预览与编辑器试听复用。 */
import type { ChordSpec } from './voicing';
import {
  dynamicsVelocity,
  type DynamicsContext,
  type ProgressionDynamics,
} from './dynamics';
import { clampBpm } from './constants';

export type Meter = {
  numerator: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
  denominator: 4 | 8;
};

export type RhythmPattern =
  | 'sustain'
  | 'short'
  | 'dotted'
  | 'syncopated'
  | 'arpeggio4'
  | 'arpeggio8'
  | 'arpeggio16'
  | 'rollUp'
  | 'rollDown';

export const DEFAULT_METER: Meter = { numerator: 4, denominator: 4 };
export const DEFAULT_RHYTHM: RhythmPattern = 'arpeggio4';

export const RHYTHM_LABELS: Record<RhythmPattern, string> = {
  sustain: '长音铺底',
  short: '短促切分',
  dotted: '附点推动',
  syncopated: '切分律动',
  arpeggio4: '四分琶音',
  arpeggio8: '八分琶音',
  arpeggio16: '十六分琶音',
  rollUp: '上行滚奏',
  rollDown: '下行滚奏',
};

export const METER_OPTIONS: Meter[] = [
  { numerator: 2, denominator: 4 },
  { numerator: 3, denominator: 4 },
  { numerator: 4, denominator: 4 },
  { numerator: 5, denominator: 4 },
  { numerator: 6, denominator: 8 },
  { numerator: 7, denominator: 8 },
  { numerator: 9, denominator: 8 },
];

export interface RhythmEvent {
  note: number;
  /** 相对和弦起点的拍数（按拍号分母计） */
  offsetBeats: number;
  /** 持续拍数（按拍号分母计） */
  durationBeats: number;
  velocity: number;
  accent: boolean;
}

export interface PreviewChord {
  notes: number[];
  spec: ChordSpec;
}

const NUMERATORS = [2, 3, 4, 5, 6, 7, 8, 9];

export function clampBeats(beats: number): number {
  const n = Math.round(Number(beats) || 4);
  return Math.min(64, Math.max(1, n));
}

export function meterKey(meter: Meter): string {
  return `${meter.numerator}/${meter.denominator}`;
}

export function parseMeter(value: string): Meter | null {
  const match = /^(\d)\/(4|8)$/.exec(value.trim());
  if (!match) return null;
  const numerator = Number(match[1]) as Meter['numerator'];
  const denominator = Number(match[2]) as Meter['denominator'];
  return isValidMeter({ numerator, denominator }) ? { numerator, denominator } : null;
}

export function isValidMeter(value: unknown): value is Meter {
  if (!value || typeof value !== 'object') return false;
  const m = value as Record<string, unknown>;
  return NUMERATORS.includes(Number(m.numerator)) && (m.denominator === 4 || m.denominator === 8);
}

export function isValidRhythm(value: unknown): value is RhythmPattern {
  return typeof value === 'string' && value in RHYTHM_LABELS;
}

/** 兼容旧版存档 / JSON 分享码中的节奏型键名：按实际发声方向迁移。
    旧 strumDown = 低→高 = 上行滚奏；旧 strumUp = 高→低 = 下行滚奏。 */
const LEGACY_RHYTHM_ALIASES: Record<string, RhythmPattern> = {
  strumUp: 'rollDown',
  strumDown: 'rollUp',
};

/** 把未知值或旧节奏型键名归一化为当前 RhythmPattern；无法识别时返回 null */
export function normalizeRhythm(value: unknown): RhythmPattern | null {
  if (typeof value !== 'string') return null;
  const mapped = LEGACY_RHYTHM_ALIASES[value] ?? value;
  return isValidRhythm(mapped) ? mapped : null;
}

/** BPM 始终是四分音符/分钟；分母为 8 时一拍 = 八分音符 = 半个四分音符。 */
export function secondsPerBeat(bpm: number, meter: Meter): number {
  const safeBpm = clampBpm(Number(bpm) || 65);
  return (60 / safeBpm) * (4 / meter.denominator);
}

/** 拍点重音级别：2=小节重音，1=次重音，0=普通拍。 */
export function beatAccent(meter: Meter, beat: number): number {
  const i = ((beat % meter.numerator) + meter.numerator) % meter.numerator;
  if (i === 0) return 2;
  if (meter.denominator === 8 && (meter.numerator === 6 || meter.numerator === 9) && i % 3 === 0) return 1;
  if (meter.denominator === 4 && meter.numerator === 4 && i === 2) return 1;
  if (meter.numerator >= 5 && i === Math.floor(meter.numerator / 2)) return 1;
  return 0;
}

interface Hit {
  offset: number;
  duration: number;
  velocity: number;
}

function chordHits(spec: ChordSpec, total: number): Hit[] {
  switch (spec.rhythm) {
    case 'sustain':
      return [{ offset: 0, duration: total, velocity: 0.76 }];
    case 'short': {
      const hits: Hit[] = [{ offset: 0, duration: Math.min(0.9, total * 0.45), velocity: 0.84 }];
      if (total >= 2) {
        hits.push({ offset: Math.floor(total / 2), duration: Math.min(0.7, total * 0.35), velocity: 0.64 });
      }
      return hits;
    }
    case 'dotted': {
      const first = Math.min(total, 1.5);
      const hits: Hit[] = [{ offset: 0, duration: first, velocity: 0.86 }];
      if (total - first >= 0.5) {
        hits.push({ offset: first, duration: Math.max(0.45, total - first), velocity: 0.72 });
      }
      return hits;
    }
    case 'syncopated': {
      const hits: Hit[] = [{ offset: 0, duration: Math.min(0.8, total * 0.4), velocity: 0.86 }];
      for (let t = 0.5; t < total; t += 1) {
        hits.push({ offset: t, duration: Math.min(0.45, total - t), velocity: 0.72 });
      }
      return hits;
    }
    case 'arpeggio8':
    case 'arpeggio16':
    default:
      return [];
  }
}

/**
 * 吉他常用分解指法的音位序列（下标指向由低到高排序后的和弦音）。
 * - 四分：p-i-m-a，低音、两根内声部、高音各占一拍；
 * - 八分：53231323 的常见分解，低音起、内声部往返、高音点缀；
 * - 十六分：古典轮指式 p-a-m-i，低音之后从高音向下回落。
 */
function guitarArpPattern(kind: 'arpeggio4' | 'arpeggio8' | 'arpeggio16', n: number): number[] {
  if (n <= 1) return [0];
  if (kind === 'arpeggio4') {
    if (n === 2) return [0, 1];
    if (n === 3) return [0, 1, 2];
    return [0, 1, 2, n - 1];
  }
  if (kind === 'arpeggio8') {
    if (n === 2) return [0, 1];
    if (n === 3) return [0, 1, 2, 1];
    return [0, 1, 2, 1, n - 1, 1, 2, 1];
  }
  // arpeggio16：低音起手，其余音从高到低依次回落
  const seq = [0];
  for (let i = n - 1; i >= 1; i--) seq.push(i);
  return seq;
}

export interface RhythmDynamicsContext {
  /** 整条进行的力度 / 情感轮廓 */
  phrase?: ProgressionDynamics;
  /** 当前和弦序号，用于乐句轮廓取值 */
  index?: number;
  /** 进行中和弦总数 */
  count?: number;
}

/** 由和弦规格生成音符事件；琶音型在时值内循环，其余节奏型整组和弦起落。 */
export function buildRhythmEvents(
  notes: number[],
  spec: ChordSpec,
  context?: RhythmDynamicsContext
): RhythmEvent[] {
  if (notes.length === 0) return [];
  const sorted = [...notes].sort((a, b) => a - b);
  const total = clampBeats(spec.beats);
  const events: RhythmEvent[] = [];
  const dynamics: DynamicsContext = {
    chord: spec.dynamics,
    phrase: context?.phrase,
    index: context?.index ?? 0,
    count: context?.count ?? 1,
  };
  const push = (note: number, offset: number, duration: number, velocity: number) => {
    // 拍点重音只落在严格的整拍网格上。旧版用 Math.floor(offset)，
    // 让第 1 拍内的 0.25/0.5/0.75 细分音也白吃 +0.12 小节重音，律动发冲。
    const onGrid = Number.isInteger(offset);
    const accentLevel = onGrid ? beatAccent(spec.meter, offset) : 0;
    events.push({
      note,
      offsetBeats: offset,
      durationBeats: Math.max(0.12, duration),
      velocity: Math.min(
        0.98,
        Math.max(0.35, dynamicsVelocity(velocity, dynamics, offset, total) + accentLevel * 0.06)
      ),
      // 节拍重音或记谱重音均标记，供上层扩展反馈
      accent: accentLevel > 0 || !!spec.dynamics?.accent,
    });
  };

  if (spec.rhythm === 'arpeggio4' || spec.rhythm === 'arpeggio8' || spec.rhythm === 'arpeggio16') {
    // 步长锁定在四分 / 八分 / 十六分网格，不随和弦音数缩放。
    // 改为吉他常用的分解指法：低音先落、内声部交替、高音收束，避免旧版
    // 来回折返时最高音与最低音各连弹两遍的笨拙感。
    const step = spec.rhythm === 'arpeggio4' ? 1 : spec.rhythm === 'arpeggio8' ? 0.5 : 0.25;
    const pattern = guitarArpPattern(spec.rhythm, sorted.length);
    // 让音与音自然叠响，接近吉他分解时留弦共鸣的手感；长时值仍由和弦拍数截断。
    const noteDuration = Math.min(2.4, Math.max(0.35, step * 2.6));
    let index = 0;
    for (let offset = 0; offset < total - 1e-9; offset += step) {
      const pos = pattern[index % pattern.length];
      const note = sorted[pos];
      const bass = index % pattern.length === 0;
      const top = pos === sorted.length - 1;
      const velocity = bass ? 0.84 : top ? 0.76 : 0.7;
      push(note, offset, Math.min(noteDuration, total - offset), velocity);
      index++;
    }
    return events;
  }

  if (spec.rhythm === 'rollUp' || spec.rhythm === 'rollDown') {
    // 钢琴滚奏按音高顺序依次铺开，而不是整组同时落下。
    // 上行滚奏由低到高，下行滚奏由高到低；重音留在先触弦的一侧。
    const up = spec.rhythm === 'rollUp';
    const order = up ? sorted : [...sorted].reverse();
    const spread = Math.min(0.045, total / (order.length * 3 + 1));
    order.forEach((note, i) => {
      const offset = i * spread;
      const t = order.length > 1 ? i / (order.length - 1) : 0;
      push(note, offset, Math.max(0.25, total - offset), 0.82 - t * 0.1);
    });
    return events;
  }

  for (const hit of chordHits(spec, total)) {
    if (hit.offset >= total) continue;
    for (const note of sorted) {
      push(note, hit.offset, Math.min(hit.duration, total - hit.offset), hit.velocity);
    }
  }
  return events;
}

/** 独立和弦试听的默认规格（无编辑器上下文时保留原有听感） */
export function previewSpec(spec?: ChordSpec): ChordSpec {
  if (spec) return spec;
  return {
    symbol: '',
    roman: '',
    root: 'C',
    quality: 'maj',
    meter: { ...DEFAULT_METER },
    beats: 2,
    rhythm: DEFAULT_RHYTHM,
  };
}
