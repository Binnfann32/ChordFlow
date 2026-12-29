/**
 * MIDI A/B 段 → 定制和弦进行 转换器。
 *
 * 定位：把跟弹视图里设定的 A–B 循环区间，转成一条可保存、可分享的 Progression。
 *
 * 为什么不直接照搬跟弹的实时检测：
 * 实时检测喂的是「当前瞬时仍在发声的音符集合」（含旋律音、逐帧变化），
 * 一次采样就会被旋律污染——实测 C 大调会被判成 Cadd9 / C6。
 *
 * 现方案分两层：
 * 1. 和声分段：先按拍聚合「持续音」轮廓（低音 + 音级集合），把同一和声内的拍
 *    合并成一段，不再按小节线硬切——跨 2 小节的和弦不会走样，小节内换和弦也能切开；
 * 2. 段内证据识别：统计整段里每个音级实际发声的总时长，把整段出现过的延伸音
 *    （9/11/13 等）纳入候选，再交给 detectPlayed 反查，避免多数采样把 Dmaj13
 *    压回 Dmaj9。极短经过音（低于段长 10%）会被过滤。
 *
 * 复用（不重复造轮子）：
 * - detectPlayed（chordDetect.ts）：和弦反查，跟弹实时检测同一套识别逻辑；
 * - theory.ts：移调与音名拼写；
 * - chordCatalog.ts：品质标签；
 * - rhythm.ts：拍号与节奏型；
 * - data/progressions.ts：Progression / ChordSpec 数据结构。
 *
 * 纯函数模块，不依赖 DOM，便于单测。
 */
import { detectPlayed } from './chordDetect';
import { t } from './i18n';
import { QUALITY_LABEL } from './chordCatalog';
import { clampBpm } from './constants';
import {
  DEFAULT_METER,
  DEFAULT_RHYTHM,
  clampBeats,
  meterKey,
  type Meter,
  type RhythmPattern,
} from './rhythm';
import { mod12, nameToPc, pcName } from './theory';
import type { ChordSpec } from './voicing';
import type { Progression } from './data/progressions';

/** 转换输入：与跟弹视图共享的音符时间线 */
export interface SegmentNote {
  midi: number;
  startBeat: number;
  durationBeats: number;
  trackIndex: number;
}

/** 段落拍号信息（由调用方从 MIDI 拍号表取出） */
export interface SegmentMeter {
  /** 该拍号生效的起始拍 */
  beat: number;
  /** 每小节拍数（已按分母折算成四分音符拍） */
  beatsPerBar: number;
  /** 拍号显示用 */
  meter: Meter;
}

export interface ConvertOptions {
  /** 移调半音数；正数上移 */
  semitones?: number;
  /** 段落采样步长（拍） */
  step?: number;
  /** 每个段落的采样次数下限；不足则不产出和弦 */
  minSamples?: number;
  /** 生成的进行 id（不传则用时间戳） */
  id?: string;
  /** 进行名称 */
  name?: string;
  /** 拍号获取器：由调用方按起始拍提供 */
  meterAt?: (beat: number) => SegmentMeter;
  /** 固定节奏型；不传时按原 MIDI 音符时值自动推断 */
  rhythm?: RhythmPattern;
  /** 力度：'light' | 'medium' | 'heavy' */
  level?: 'light' | 'medium' | 'heavy';
  /** 原曲 BPM（默认 80）；写入进行推荐速度 */
  bpm?: number;
  /**
   * 是否合并相邻的相同和弦。
   * 开启后同一个和弦跨多个和声段会合成一条（beats 累加），
   * 生成的和弦数更少、更接近人写的进行，接受率更高。
   */
  mergeAdjacent?: boolean;
}

export interface ConvertedChord extends ChordSpec {
  /** 该段落内该和弦的证据命中数（用于接受率诊断） */
  hits: number;
  /** 该段落内有效证据总数 */
  samples: number;
}

export interface ConvertResult {
  ok: boolean;
  /** 生成的和弦进行；ok 为 false 时为 null */
  progression: Progression | null;
  /** 逐段落明细，供 UI 展示诊断信息 */
  chords: ConvertedChord[];
  /** 跳过原因（无可用和弦 / 段落无有效采样等） */
  skipped: string[];
  /** 诊断：采样命中分布 */
  stats: {
    /** 段落总数 */
    segments: number;
    /** 成功产出和弦的段落数 */
    recognized: number;
    /** 未识别段落数 */
    missed: number;
    /** 平均命中率（命中数 / 有效采样数） */
    avgConfidence: number;
  };
}

interface HarmonicSpan {
  start: number;
  end: number;
  meter: Meter;
  meterKey: string;
}

/** 取某拍点上正在发声的音高集合（去重前先保留原始音高用于转位判定） */
function activeAt(notes: SegmentNote[], beat: number): number[] {
  const out: number[] = [];
  for (const n of notes) {
    if (n.startBeat > beat) break;
    if (n.startBeat + n.durationBeats > beat) out.push(n.midi);
  }
  return out;
}

/** 采样并投票：返回命中最多的和弦及其命中率 */
function voteSegment(
  notes: SegmentNote[],
  start: number,
  end: number,
  step: number,
  semitones: number
): { root: string; quality: string; bass?: string; hits: number; samples: number } | null {
  const tally = new Map<string, { hits: number; root: string; quality: string; bass?: string }>();
  let samples = 0;

  const from = start + 1e-4;
  const to = end - 1e-4;
  for (let b = from; b <= to + 1e-9; b += step) {
    const raw = activeAt(notes, b);
    if (raw.length === 0) continue;
    // 移调放在检测之前：让 detectPlayed 自己产出正确的根音 / 性质 / 低音，
    // 不必在检测后改写符号（省掉一整套符号重写逻辑）。
    const shifted = raw.map((m) => m + semitones);
    const det = detectPlayed(shifted);
    if (!det || det.kind !== 'chord' || !det.root || !det.quality) continue;
    // 未匹配常用和弦时 detectPlayed 仍返回 kind='chord'，但没有 root/quality，这里已过滤
    samples++;
    const key = `${det.root}|${det.quality}|${det.bass ?? ''}`;
    const cur = tally.get(key);
    if (cur) cur.hits++;
    else tally.set(key, { hits: 1, root: det.root, quality: det.quality, ...(det.bass ? { bass: det.bass } : {}) });
  }

  if (samples === 0 || tally.size === 0) return null;
  // 命中数优先；同分时取更早插入的（即更小更常见的性质）
  let best: { hits: number; root: string; quality: string; bass?: string } | null = null;
  for (const v of tally.values()) {
    if (!best || v.hits > best.hits) best = v;
  }
  if (!best) return null;
  return { root: best.root, quality: best.quality, ...(best.bass ? { bass: best.bass } : {}), hits: best.hits, samples };
}

/**
 * 单拍「持续音」轮廓：只取覆盖本拍一半以上时长的音，避免 16 分经过音改写和声。
 * 没有持续音时退回本拍所有发声音，保证空拍/短促音也能参与判定。
 */
function cellProfile(
  notes: SegmentNote[],
  start: number,
  end: number
): { pcs: Set<number>; bassPc: number } | null {
  const len = end - start;
  if (len <= 1e-6) return null;
  const hits: { midi: number; overlap: number }[] = [];
  for (const n of notes) {
    const s = Math.max(start, n.startBeat);
    const e = Math.min(end, n.startBeat + n.durationBeats);
    if (e - s > 1e-4) hits.push({ midi: n.midi, overlap: e - s });
  }
  if (hits.length === 0) return null;
  const sustained = hits.filter((h) => h.overlap >= len * 0.5);
  const pool = sustained.length > 0 ? sustained : hits;
  const sorted = [...pool].sort((a, b) => a.midi - b.midi);
  return {
    pcs: new Set(sorted.map((h) => mod12(h.midi))),
    bassPc: mod12(sorted[0].midi),
  };
}

function jaccard(a: Set<number>, b: Set<number>): number {
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  const union = a.size + b.size - inter;
  return union > 0 ? inter / union : 0;
}

/** 按拍切原子单元，并在拍号变化处断开。 */
function atomicCells(
  from: number,
  to: number,
  meterAt: ((beat: number) => SegmentMeter) | undefined
): { start: number; end: number; meter: Meter; meterKey: string }[] {
  const cells: { start: number; end: number; meter: Meter; meterKey: string }[] = [];
  if (to <= from) return cells;
  let cursor = from;
  let guard = 0;
  while (cursor < to - 1e-6 && guard++ < 2048) {
    const info = meterAt ? meterAt(cursor) : { beat: 0, beatsPerBar: 4, meter: DEFAULT_METER };
    const mKey = meterKey(info.meter);
    let next = Math.min(cursor + 1, to);
    // 拍号在单元中途变化时，先切到变化点，避免跨拍号合并
    if (meterAt) {
      for (let probe = cursor + 0.25; probe < next - 1e-6; probe += 0.25) {
        const later = meterAt(probe);
        if (meterKey(later.meter) !== mKey) {
          next = probe;
          break;
        }
      }
    }
    cells.push({ start: cursor, end: next, meter: info.meter, meterKey: mKey });
    cursor = next;
  }
  return cells;
}

/**
 * 把拍单元合并成和声段：低音相同、且持续音级集合重合度 ≥ 60% 时视为同一和声。
 * 交集作为“核心音”，允许后续拍加入延伸音（例如第 2 小节旋律带出 13 音）而不拆段。
 */
function harmonicSpans(
  notes: SegmentNote[],
  from: number,
  to: number,
  meterAt: ((beat: number) => SegmentMeter) | undefined
): HarmonicSpan[] {
  const cells = atomicCells(from, to, meterAt);
  const spans: HarmonicSpan[] = [];
  let cur: (HarmonicSpan & { bassPc: number; core: Set<number> }) | null = null;

  const flush = () => {
    if (!cur) return;
    spans.push({ start: cur.start, end: cur.end, meter: cur.meter, meterKey: cur.meterKey });
    cur = null;
  };

  for (const cell of cells) {
    const prof = cellProfile(notes, cell.start, cell.end);
    if (!prof) {
      // 休止/空白拍：并入前一段，保持后续和弦的时间位置不漂移
      if (cur) cur.end = cell.end;
      continue;
    }
    const compatible =
      cur &&
      cur.meterKey === cell.meterKey &&
      cur.bassPc === prof.bassPc &&
      jaccard(cur.core, prof.pcs) >= 0.6;
    if (compatible && cur) {
      cur.end = cell.end;
      const nextCore = new Set<number>();
      for (const pc of cur.core) if (prof.pcs.has(pc)) nextCore.add(pc);
      cur.core = nextCore.size > 0 ? nextCore : new Set(prof.pcs);
      continue;
    }
    flush();
    cur = {
      start: cell.start,
      end: cell.end,
      meter: cell.meter,
      meterKey: cell.meterKey,
      bassPc: prof.bassPc,
      core: new Set(prof.pcs),
    };
  }
  flush();
  return spans;
}

/** 段内每个音级的实际发声时长（同一音级多八度取并集），用于保留延伸音证据 */
function pitchEvidence(
  notes: SegmentNote[],
  start: number,
  end: number
): { pc: number; coverage: number; lowestMidi: number }[] {
  const byPc = new Map<number, { intervals: [number, number][]; lowest: number }>();
  for (const n of notes) {
    const s = Math.max(start, n.startBeat);
    const e = Math.min(end, n.startBeat + n.durationBeats);
    if (e - s <= 1e-4) continue;
    const pc = mod12(n.midi);
    const rec = byPc.get(pc);
    if (rec) {
      rec.intervals.push([s, e]);
      if (n.midi < rec.lowest) rec.lowest = n.midi;
    } else {
      byPc.set(pc, { intervals: [[s, e]], lowest: n.midi });
    }
  }
  const out: { pc: number; coverage: number; lowestMidi: number }[] = [];
  for (const [pc, rec] of byPc) {
    rec.intervals.sort((a, b) => a[0] - b[0]);
    let total = 0;
    let curStart = rec.intervals[0][0];
    let curEnd = rec.intervals[0][1];
    for (let i = 1; i < rec.intervals.length; i++) {
      const [s, e] = rec.intervals[i];
      if (s <= curEnd + 1e-4) {
        curEnd = Math.max(curEnd, e);
      } else {
        total += curEnd - curStart;
        curStart = s;
        curEnd = e;
      }
    }
    total += curEnd - curStart;
    out.push({ pc, coverage: total, lowestMidi: rec.lowest });
  }
  return out;
}

/**
 * 段内证据识别：把整段实际发声足够的音级合并成一次判定，
 * 延伸音不再因为“只占了少数采样”被多数票压掉；证据不足时退回原瞬时采样投票。
 */
function detectSpan(
  notes: SegmentNote[],
  start: number,
  end: number,
  step: number,
  semitones: number
): { root: string; quality: string; bass?: string; hits: number; samples: number; evidence: boolean } | null {
  const span = end - start;
  const evidence = pitchEvidence(notes, start, end);
  const minCoverage = Math.max(0.25, span * 0.1);
  const included = evidence.filter((e) => e.coverage >= minCoverage - 1e-6);
  if (included.length >= 3) {
    const midis = included.map((e) => e.lowestMidi + semitones).sort((a, b) => a - b);
    const det = detectPlayed(midis);
    if (det && det.kind === 'chord' && det.root && det.quality) {
      return {
        root: det.root,
        quality: det.quality,
        ...(det.bass ? { bass: det.bass } : {}),
        hits: included.length,
        samples: Math.max(included.length, evidence.length),
        evidence: true,
      };
    }
  }
  const voted = voteSegment(notes, start, end, step, semitones);
  return voted ? { ...voted, evidence: false } : null;
}

/** 按原 MIDI 每段音符的持续/起音密度粗略推断节奏型，转换后不用再手工全改成同一档 */
function inferRhythm(notes: SegmentNote[], start: number, end: number): RhythmPattern {
  const span = end - start;
  if (span <= 0) return DEFAULT_RHYTHM;
  const overlapping: { startBeat: number; overlap: number }[] = [];
  for (const n of notes) {
    const s = Math.max(start, n.startBeat);
    const e = Math.min(end, n.startBeat + n.durationBeats);
    if (e - s <= 1e-4) continue;
    overlapping.push({ startBeat: n.startBeat, overlap: e - s });
  }
  if (overlapping.length === 0) return DEFAULT_RHYTHM;
  const longRatio = overlapping.filter((o) => o.overlap >= span * 0.5).length / overlapping.length;
  if (longRatio >= 0.6) return 'sustain';
  const onsets = new Set<number>();
  for (const n of notes) {
    if (n.startBeat < start - 1e-4 || n.startBeat >= end - 1e-4) continue;
    onsets.add(Math.round(n.startBeat * 4) / 4);
  }
  const perBeat = onsets.size / span;
  if (perBeat < 0.9) return 'sustain';
  if (perBeat < 1.8) return 'arpeggio4';
  if (perBeat < 3.4) return 'arpeggio8';
  return 'arpeggio16';
}

/** 罗马数字占位：转换结果不猜测功能级，留空由用户或后续分析补 */
const romanOf = (): string => '';

/**
 * 把 MIDI A/B 段转换为定制和弦进行。
 *
 * @param notes 已按轨道筛选的音符时间线
 * @param from  区间起始拍
 * @param to    区间结束拍
 */
export function convertSegmentToProgression(
  notes: SegmentNote[],
  from: number,
  to: number,
  options: ConvertOptions = {}
): ConvertResult {
  const semitones = options.semitones ?? 0;
  const step = Math.max(0.05, options.step ?? 0.25);
  const minSamples = Math.max(1, options.minSamples ?? 2);

  // 按持续音轮廓划分和声段：和弦跨小节时保持完整拍数，小节内换和弦也能切分
  const spans = harmonicSpans(notes, from, to, options.meterAt);
  const chords: ConvertedChord[] = [];
  const skipped: string[] = [];
  let recognized = 0;
  let missed = 0;
  let confidenceSum = 0;

  for (const span of spans) {
    const beatCount = span.end - span.start;
    const det = detectSpan(notes, span.start, span.end, step, semitones);
    // 证据识别已直接给出足够音级，不受采样次数下限约束；退回投票时才检查采样数
    if (!det || (!det.evidence && det.samples < minSamples)) {
      missed++;
      skipped.push(`段落 ${span.start.toFixed(2)}–${span.end.toFixed(2)} 拍：无可识别和弦`);
      continue;
    }
    const confidence = det.hits / Math.max(1, det.samples);
    confidenceSum += confidence;
    recognized++;

    const label = QUALITY_LABEL[det.quality] ?? det.quality;
    const symbol = det.bass ? `${det.root}${label}/${det.bass}` : `${det.root}${label}`;
    const beats = clampBeats(Math.round(beatCount * 100) / 100);
    const rhythm = options.rhythm ?? inferRhythm(notes, span.start, span.end);

    chords.push({
      symbol,
      roman: romanOf(),
      root: det.root,
      quality: det.quality,
      meter: span.meter,
      beats,
      rhythm,
      ...(det.bass ? { bass: det.bass } : {}),
      hits: det.hits,
      samples: det.samples,
    });
  }

  const stats = {
    segments: spans.length,
    recognized,
    missed,
    avgConfidence: recognized > 0 ? confidenceSum / recognized : 0,
  };

  if (chords.length === 0) {
    return {
      ok: false,
      progression: null,
      chords,
      skipped: skipped.length > 0 ? skipped : [t('follow.recognizable-chords')],
      stats,
    };
  }

  // 合并相邻相同和弦：保留实际拍数（累加后仍受 1–64 拍上限保护）
  const merged: ConvertedChord[] = [];
  if (options.mergeAdjacent) {
    for (const c of chords) {
      const last = merged[merged.length - 1];
      if (last && last.root === c.root && last.quality === c.quality && (last.bass ?? '') === (c.bass ?? '')) {
        last.beats = clampBeats(Math.round((last.beats + c.beats) * 100) / 100);
        last.hits += c.hits;
        last.samples += c.samples;
        continue;
      }
      merged.push({ ...c });
    }
  }
  const finalChords = options.mergeAdjacent ? merged : chords;

  const name = options.name ?? '';
  const progression: Progression = {
    id: options.id ?? `custom_${Date.now()}`,
    category: 'custom',
    name,
    description: finalChords.map((c) => c.symbol).join(' → '),
    defaultBpm: clampBpm(Number(options.bpm) || 80),
    chords: finalChords.map((c) => {
      const { hits, samples, ...spec } = c;
      return spec;
    }),
  };

  return { ok: true, progression, chords: finalChords, skipped, stats };
}

/** 供 UI 展示的诊断摘要 */
export function describeConfidence(result: ConvertResult): string {
  const s = result.stats;
  if (!result.ok) return `转换失败：${result.skipped[0] ?? '无可识别和弦'}`;
  return `识别 ${s.recognized}/${s.segments} 段 · 平均命中率 ${Math.round(s.avgConfidence * 100)}%`;
}

/** 移调后的根音名（供外部预览用；不改变识别逻辑） */
export function transposedRootName(root: string, semitones: number): string {
  if (semitones === 0) return root;
  return pcName(mod12(nameToPc(root) + semitones));
}