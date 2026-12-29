/**
 * 分享码二进制编解码器（`ChoFlo:` 分享码的核心）。
 *
 * 思路：枚举字段（根音 / 品质 / 节奏 / 拍号 / 力度）全部编码成索引字节，
 * 自由文本（进行名 / symbol / roman / 作者）进字符串池去重，
 * 骨架按字节对齐写入，整体再过一道 deflate + base64url（在 libraryShare 侧完成）。
 *
 * 枚举表直接引用 voicing / dynamics 的单一事实源，词典随数据自动同步。
 * ⚠ 兼容性约束：QUALITY_RH、DYNAMICS_* 等枚举新增条目必须「追加到末尾」，
 *   插入中间或重排会让旧分享码的索引错位。
 *
 * 编码遇到不在枚举表里的值时抛 CodecUnsupportedError，
 * 由调用方回退到 JSON 分享码，保证导出永远可用。
 */
import type { Progression } from './data/progressions';
import type { ShareFile } from './libraryShare';
import { QUALITY_RH } from './voicing';
import { clampBpm } from './constants';
import {
  DYNAMICS_CONTOURS,
  DYNAMICS_LEVELS,
  DYNAMICS_MOODS,
} from './dynamics';

/** 二进制格式版本：写进 payload 首字节，前缀保持 ChoFlo: 不变 */
const FORMAT_VERSION = 1;

/** 有序枚举：与 libraryShare 的 VALID_ROOTS 同集合；新拼写只能追加到末尾 */
const ROOTS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B', 'Db', 'D#', 'Gb', 'G#', 'A#'] as const;
const QUALITIES = Object.keys(QUALITY_RH); // 插入顺序即索引，见文件头兼容性约束
// 末尾两项沿用旧二进制索引：第 7 位 = 高→低（下行滚奏），第 8 位 = 低→高（上行滚奏）
const RHYTHMS = ['sustain', 'short', 'dotted', 'syncopated', 'arpeggio4', 'arpeggio8', 'arpeggio16', 'rollDown', 'rollUp'] as const;
const LEVELS = DYNAMICS_LEVELS;
const CONTOURS = DYNAMICS_CONTOURS;
const MOODS = DYNAMICS_MOODS;

export class CodecUnsupportedError extends Error {}

const unsupported = (what: string): never => {
  throw new CodecUnsupportedError(what);
};
const corrupt = (): never => {
  throw new Error('corrupt');
};

// ---------- 字节写入 ----------

class Writer {
  private bytes: number[] = [];
  byte(v: number): void {
    if (!Number.isInteger(v) || v < 0 || v > 255) unsupported(`byte ${v}`);
    this.bytes.push(v);
  }
  varint(v: number): void {
    if (!Number.isInteger(v) || v < 0) unsupported(`varint ${v}`);
    while (v >= 0x80) {
      this.bytes.push((v & 0x7f) | 0x80);
      v >>>= 7;
    }
    this.bytes.push(v);
  }
  str(s: string): void {
    const b = new TextEncoder().encode(s);
    this.varint(b.length);
    for (const x of b) this.bytes.push(x);
  }
  done(): Uint8Array {
    return new Uint8Array(this.bytes);
  }
}

class Reader {
  private off = 0;
  constructor(private buf: Uint8Array) {}
  byte(): number {
    if (this.off >= this.buf.length) corrupt();
    return this.buf[this.off++];
  }
  varint(): number {
    let v = 0;
    let shift = 0;
    for (;;) {
      const b = this.byte();
      v |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return v >>> 0;
      shift += 7;
      if (shift > 28) corrupt();
    }
  }
  str(): string {
    const len = this.varint();
    if (this.off + len > this.buf.length) corrupt();
    const s = new TextDecoder().decode(this.buf.subarray(this.off, this.off + len));
    this.off += len;
    return s;
  }
}

// ---------- 枚举索引 ----------

function enumIndex(list: readonly string[], value: unknown, allowNone = false): number {
  if (value === undefined || value === null) {
    if (allowNone) return 0;
    return unsupported('missing enum');
  }
  const i = list.indexOf(String(value));
  if (i < 0) return unsupported(`enum ${String(value)}`);
  return allowNone ? i + 1 : i;
}

function enumValue(list: readonly string[], plusOne: number, allowNone: boolean): string | undefined {
  if (allowNone && plusOne === 0) return undefined;
  const i = allowNone ? plusOne - 1 : plusOne;
  if (i < 0 || i >= list.length) corrupt();
  return list[i];
}

// ---------- 编码 ----------

/** 收集字符串池：进行名 / symbol / roman / 作者 */
function collectPool(progressions: Progression[], author?: string): Map<string, number> {
  const pool = new Map<string, number>();
  const add = (s: unknown) => {
    const str = String(s ?? '');
    if (!pool.has(str)) pool.set(str, pool.size);
  };
  if (author) add(author);
  for (const p of progressions) {
    add(p.name);
    for (const c of p.chords) {
      add(c.symbol);
      add(c.roman);
    }
  }
  return pool;
}

export function encodeBinary(progressions: Progression[], author?: string): Uint8Array {
  if (!Array.isArray(progressions) || progressions.length === 0) unsupported('empty');
  const pool = collectPool(progressions, author);
  const w = new Writer();
  w.byte(FORMAT_VERSION);
  w.varint(pool.size);
  for (const s of pool.keys()) w.str(s);
  const idx = (s: unknown) => pool.get(String(s ?? ''))!;

  w.varint(author ? idx(author) + 1 : 0);
  w.varint(progressions.length);
  for (const p of progressions) {
    if (!Array.isArray(p.chords) || p.chords.length === 0) unsupported('no chords');
    w.varint(idx(p.name));
    w.byte(clampBpm(Number(p.defaultBpm) || 80));
    // 进行级力度：两个字节；无 dynamics 写 0,0
    const pd = p.dynamics;
    w.byte(pd ? 0x80 | enumIndex(MOODS, pd.mood, true) : 0);
    w.byte(pd ? (enumIndex(LEVELS, pd.base, true) << 4) | enumIndex(CONTOURS, pd.contour, true) : 0);
    w.varint(p.chords.length);
    for (const c of p.chords) {
      w.varint(idx(c.symbol));
      w.varint(idx(c.roman));
      w.byte(enumIndex(ROOTS, c.root));
      w.byte(enumIndex(QUALITIES, c.quality));
      w.byte(c.bass !== undefined ? enumIndex(ROOTS, c.bass, true) : 0);
      const num = Number(c.meter?.numerator);
      const den = Number(c.meter?.denominator);
      if (num < 2 || num > 9 || (den !== 4 && den !== 8)) unsupported('meter');
      w.byte((num << 1) | (den === 8 ? 1 : 0));
      const beats = Number(c.beats);
      if (!Number.isInteger(beats) || beats < 1 || beats > 64) unsupported('beats');
      w.byte(beats);
      w.byte(enumIndex(RHYTHMS, c.rhythm));
      // 和弦级力度：0 = 无；否则 0x80 | level+1<<4 | contour+1<<1 | accent
      const d = c.dynamics;
      w.byte(
        d
          ? 0x80 |
            (enumIndex(LEVELS, d.level, true) << 4) |
            (enumIndex(CONTOURS, d.contour, true) << 1) |
            (d.accent ? 1 : 0)
          : 0,
      );
    }
  }
  return w.done();
}

// ---------- 解码 ----------

export function decodeBinary(buf: Uint8Array): ShareFile {
  const r = new Reader(buf);
  if (r.byte() !== FORMAT_VERSION) corrupt();
  const pool: string[] = [];
  const poolSize = r.varint();
  for (let i = 0; i < poolSize; i++) pool.push(r.str());
  const pooled = (i: number): string => {
    if (i < 0 || i >= pool.length) corrupt();
    return pool[i];
  };

  const authorIdx = r.varint();
  const author = authorIdx > 0 ? pooled(authorIdx - 1) : undefined;
  const count = r.varint();
  const progressions: Progression[] = [];
  for (let n = 0; n < count; n++) {
    const name = pooled(r.varint());
    const defaultBpm = clampBpm(r.byte());
    const pd1 = r.byte();
    const pd2 = r.byte();
    const dynamics =
      pd1 !== 0
        ? ({
            ...(pd1 & 0x7f ? { mood: enumValue(MOODS, pd1 & 0x7f, true) } : {}),
            ...(pd2 >> 4 ? { base: enumValue(LEVELS, pd2 >> 4, true) } : {}),
            ...(pd2 & 0x0f ? { contour: enumValue(CONTOURS, pd2 & 0x0f, true) } : {}),
          } as Progression['dynamics'])
        : undefined;
    const chordCount = r.varint();
    const chords: Progression['chords'] = [];
    for (let k = 0; k < chordCount; k++) {
      const symbol = pooled(r.varint());
      const roman = pooled(r.varint());
      const root = enumValue(ROOTS, r.byte(), false)!;
      const quality = enumValue(QUALITIES, r.byte(), false)!;
      const bass = enumValue(ROOTS, r.byte(), true);
      const meterByte = r.byte();
      const numerator = meterByte >> 1;
      const denominator = meterByte & 1 ? 8 : 4;
      if (numerator < 2 || numerator > 9) corrupt();
      const beats = r.byte();
      const rhythm = enumValue(RHYTHMS, r.byte(), false)!;
      const dynByte = r.byte();
      const cd =
        dynByte !== 0
          ? ({
              ...((dynByte >> 4) & 0x07 ? { level: enumValue(LEVELS, (dynByte >> 4) & 0x07, true) } : {}),
              ...((dynByte >> 1) & 0x07 ? { contour: enumValue(CONTOURS, (dynByte >> 1) & 0x07, true) } : {}),
              ...(dynByte & 1 ? { accent: true as const } : {}),
            } as Progression['chords'][number]['dynamics'])
          : undefined;
      chords.push({
        symbol,
        roman,
        root: root as Progression['chords'][number]['root'],
        quality,
        meter: { numerator: numerator as 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9, denominator: denominator as 4 | 8 },
        beats,
        rhythm: rhythm as Progression['chords'][number]['rhythm'],
        ...(bass !== undefined ? { bass } : {}),
        ...(cd ? { dynamics: cd } : {}),
      });
    }
    progressions.push({
      id: '',
      category: 'custom',
      name,
      description: chords.map((c) => c.symbol).join(' - '),
      defaultBpm,
      chords,
      ...(dynamics ? { dynamics } : {}),
    });
  }
  return { version: 2, ...(author ? { author } : {}), progressions };
}
