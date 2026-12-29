/**
 * 标准 MIDI 文件（SMF format 0/1）轻量解析器。
 *
 * 只保留“跟弹”需要的字段：轨道、音高、起止拍、力度、速度与拍号。
 * 不解析控制器、弯音、歌词、版权等事件；这些不影响时间线播放。
 *
 * 报错文案会原样进「导入失败」的提示，统一走 i18n；本文件里有个局部变量叫 tr（轨道读取器），
 * 所以这里用 t / t 的别名，避免遮蔽。
 */
import { t } from '../i18n';

export interface MidiNote {
  midi: number;
  /** 以四分音符为一拍的起始拍 */
  startBeat: number;
  /** 持续拍数 */
  durationBeats: number;
  /** 0~1 */
  velocity: number;
  trackIndex: number;
  channel: number;
}

export interface MidiTrack {
  index: number;
  name: string;
  notes: MidiNote[];
}

export interface TempoPoint {
  beat: number;
  bpm: number;
}

export interface TimeSignaturePoint {
  beat: number;
  beats: number;
  beatType: number;
}

export interface MidiSong {
  title: string;
  artist: string;
  /** MIDI 文本中写出的建议 BPM；没有则由第一个 tempo 元事件给出 */
  suggestedBpm: number;
  format: number;
  /** 每四分音符的 tick 数 */
  ppq: number;
  tracks: MidiTrack[];
  tempoMap: TempoPoint[];
  timeSignatures: TimeSignaturePoint[];
  /** 全曲结束拍（含尾部空轨） */
  totalBeats: number;
  initialBpm: number;
  initialTime: [number, number];
}

class ByteReader {
  pos = 0;

  constructor(private readonly view: DataView, private readonly end: number, start = 0) {
    this.pos = start;
  }

  get remaining(): number {
    return this.end - this.pos;
  }

  u8(): number {
    if (this.pos >= this.end) throw new Error(t('app.incomplete-midi-data'));
    return this.view.getUint8(this.pos++);
  }

  u16(): number {
    if (this.pos + 2 > this.end) throw new Error(t('app.incomplete-midi-data'));
    const v = this.view.getUint16(this.pos);
    this.pos += 2;
    return v;
  }

  u32(): number {
    if (this.pos + 4 > this.end) throw new Error(t('app.incomplete-midi-data'));
    const v = this.view.getUint32(this.pos);
    this.pos += 4;
    return v;
  }

  /** MIDI 可变长整数（每字节 7 位，最高位为续位） */
  varint(): number {
    let value = 0;
    for (let i = 0; i < 4; i++) {
      const b = this.u8();
      value = (value << 7) | (b & 0x7f);
      if ((b & 0x80) === 0) return value;
    }
    throw new Error(t('app.malformed-midi-variable-length'));
  }

  bytes(len: number): Uint8Array {
    if (this.pos + len > this.end) throw new Error(t('app.incomplete-midi-data'));
    const out = this.view.buffer.slice(this.view.byteOffset + this.pos, this.view.byteOffset + this.pos + len);
    this.pos += len;
    return new Uint8Array(out);
  }

  skip(len: number): void {
    if (this.pos + len > this.end) throw new Error(t('app.incomplete-midi-data'));
    this.pos += len;
  }
}

function readChunkId(r: ByteReader): string {
  const b = r.bytes(4);
  return String.fromCharCode(...b);
}

function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes).trim();
  } catch {
    return String.fromCharCode(...bytes).trim();
  }
}

interface OpenNote {
  midi: number;
  startTick: number;
  velocity: number;
  channel: number;
}

/** 解析一个 MTrk 块，返回该轨音符与全局速度/拍号信息 */
function parseTrack(
  r: ByteReader,
  trackIndex: number,
  ppq: number,
  tempoMap: TempoPoint[],
  timeSignatures: TimeSignaturePoint[]
): { name: string; notes: MidiNote[]; endTick: number; texts: string[] } {
  const notes: MidiNote[] = [];
  const open = new Map<string, OpenNote[]>();
  const texts: string[] = [];
  let tick = 0;
  let endTick = 0;
  let running = 0;
  let name = '';

  while (r.remaining > 0) {
    tick += r.varint();
    endTick = Math.max(endTick, tick);
    const first = r.u8();
    let status = first;
    if (first < 0x80) {
      // running status：当前字节其实是第一个数据字节
      status = running;
      r.pos -= 1;
    } else if (first < 0xf0) {
      running = first;
    }

    if (status === 0xff) {
      const type = r.u8();
      const len = r.varint();
      const data = r.bytes(len);
      if (type === 0x01 || type === 0x02 || type === 0x03 || type === 0x05) {
        // 文本 / 版权 / 轨道名 / 歌词：后续统一提取曲名、歌手与建议 BPM
        const text = decodeText(data);
        if (text) {
          texts.push(text);
          if (type === 0x03) name = text;
        }
      } else if (type === 0x51 && data.length >= 3) {
        const micros = (data[0] << 16) | (data[1] << 8) | data[2];
        if (micros > 0) tempoMap.push({ beat: tick / ppq, bpm: 60_000_000 / micros });
      } else if (type === 0x58 && data.length >= 2) {
        timeSignatures.push({
          beat: tick / ppq,
          beats: data[0] || 4,
          beatType: 2 ** (data[1] || 2),
        });
      } else if (type === 0x2f) {
        break;
      }
      continue;
    }

    if (status === 0xf0 || status === 0xf7) {
      const len = r.varint();
      r.skip(len);
      continue;
    }

    const kind = status >> 4;
    const channel = status & 0x0f;
    if (kind === 0x8 || kind === 0x9) {
      const midi = r.u8();
      const velocity = r.u8();
      const key = `${channel}:${midi}`;
      if (kind === 0x9 && velocity > 0) {
        const list = open.get(key);
        const note = { midi, startTick: tick, velocity, channel };
        if (list) list.push(note);
        else open.set(key, [note]);
      } else {
        const list = open.get(key);
        const note = list?.shift();
        if (note) {
          notes.push({
            midi: note.midi,
            startBeat: note.startTick / ppq,
            durationBeats: Math.max(1 / ppq, (tick - note.startTick) / ppq),
            velocity: note.velocity / 127,
            trackIndex,
            channel,
          });
          if (list && list.length === 0) open.delete(key);
        }
      }
    } else if (kind === 0xa || kind === 0xb || kind === 0xe) {
      r.skip(2);
    } else if (kind === 0xc || kind === 0xd) {
      r.skip(1);
    } else {
      // 未知状态：无法可靠继续解析当前轨，直接结束该轨
      break;
    }
  }

  // 没有 Note Off 的悬空音符：以轨道结束位置收尾
  for (const list of open.values()) {
    for (const note of list) {
      notes.push({
        midi: note.midi,
        startBeat: note.startTick / ppq,
        durationBeats: Math.max(1 / ppq, (endTick - note.startTick) / ppq),
        velocity: note.velocity / 127,
        trackIndex,
        channel: note.channel,
      });
    }
  }

  notes.sort((a, b) => a.startBeat - b.startBeat || a.midi - b.midi);
  return { name, notes, endTick, texts };
}

/** 从 MIDI 文本元事件里提取「键：值」字段 */
function metaField(texts: string[], keys: string[]): string {
  for (const text of texts) {
    for (const key of keys) {
      const re = new RegExp(`(?:^|[\\s,，;；|/·—-])${key}\\s*[:：]\\s*([^\\n,，;；]+)`, 'i');
      const found = re.exec(text);
      if (found?.[1]?.trim()) return found[1].trim();
    }
  }
  return '';
}

/** 从文本元事件里提取显式写出的建议 BPM（没有时由 tempo 元事件兜底） */
function metaBpm(texts: string[]): number | null {
  for (const text of texts) {
    const found = /(?:建议\s*)?BPM\s*[:：]?\s*(\d{2,3})/i.exec(text);
    if (found) {
      const bpm = Number(found[1]);
      if (bpm > 0) return bpm;
    }
  }
  return null;
}

/** 兼容常见的「曲名 - 歌手」单行写法 */
function metaTitleArtist(texts: string[]): { title: string; artist: string } | null {
  for (const text of texts) {
    if (/BPM|tempo|track|轨道/i.test(text)) continue;
    const found = /^\s*([^:\n]{1,80}?)\s*[-–—]\s*([^:\n]{1,80}?)\s*$/.exec(text);
    if (found?.[1]?.trim() && found?.[2]?.trim()) {
      return { title: found[1].trim(), artist: found[2].trim() };
    }
  }
  return null;
}

/**
 * 解析 SMF。失败时抛出用户可读的 Error。
 * @param buffer 文件二进制
 * @param fileName 文件名，用于缺省标题
 */
export function parseMidiFile(buffer: ArrayBuffer, fileName = t('app.untitled-midi')): MidiSong {
  const view = new DataView(buffer);
  const r = new ByteReader(view, buffer.byteLength);
  if (readChunkId(r) !== 'MThd') throw new Error(t('app.valid-midi-file-missing'));
  const headerLen = r.u32();
  if (headerLen < 6) throw new Error(t('app.unexpected-midi-header-length'));
  const headerEnd = r.pos + headerLen;
  const format = r.u16();
  const trackCount = r.u16();
  const division = r.u16();
  r.pos = headerEnd;
  if (format > 1) throw new Error(t('app.midi-format'));
  if (division & 0x8000) throw new Error(t('app.smpte-time-division'));
  if (division <= 0) throw new Error(t('app.unexpected-midi-time-division'));

  const tempoMap: TempoPoint[] = [];
  const timeSignatures: TimeSignaturePoint[] = [];
  const tracks: MidiTrack[] = [];
  const metaTexts: string[] = [];
  let endTick = 0;
  let parsedTracks = 0;

  while (r.remaining >= 8 && parsedTracks < trackCount) {
    const id = readChunkId(r);
    const len = r.u32();
    if (id !== 'MTrk') {
      r.skip(len);
      continue;
    }
    const end = r.pos + len;
    if (end > buffer.byteLength) throw new Error(t('app.unexpected-midi-track-length'));
    const tr = new ByteReader(view, end, r.pos);
    const parsed = parseTrack(tr, tracks.length, division, tempoMap, timeSignatures);
    tracks.push({
      index: tracks.length,
      name: parsed.name || t('app.track', String(tracks.length + 1)),
      notes: parsed.notes,
    });
    endTick = Math.max(endTick, parsed.endTick);
    metaTexts.push(...parsed.texts);
    r.pos = end;
    parsedTracks++;
  }

  if (tracks.length === 0) throw new Error(t('app.midi-file-has'));
  if (!tracks.some((t) => t.notes.length > 0)) throw new Error(t('app.midi-file-has-2'));

  tempoMap.sort((a, b) => a.beat - b.beat);
  // 同一拍重复速度：以后出现的为准
  const tempos: TempoPoint[] = [];
  for (const p of tempoMap) {
    if (tempos.length && Math.abs(tempos[tempos.length - 1].beat - p.beat) < 1e-9) tempos[tempos.length - 1] = p;
    else tempos.push(p);
  }
  if (tempos.length === 0 || tempos[0].beat > 0) tempos.unshift({ beat: 0, bpm: 120 });
  if (tempos[0].bpm <= 0) tempos[0].bpm = 120;

  timeSignatures.sort((a, b) => a.beat - b.beat);
  if (timeSignatures.length === 0) timeSignatures.push({ beat: 0, beats: 4, beatType: 4 });

  const totalBeats = Math.max(endTick / division, ...tracks.flatMap((t) => t.notes.map((n) => n.startBeat + n.durationBeats)));
  const fileTitle = fileName.replace(/\.[^.]+$/, '').trim() || t('app.untitled-midi');
  const paired = metaTitleArtist(metaTexts);
  const namedTrack = tracks.find((t) => t.name && !/^(轨道|track)\s*\d+$/i.test(t.name))?.name ?? '';
  const title = metaField(metaTexts, ['曲名', '歌名', '标题', 'title', 'song']) || paired?.title || namedTrack || fileTitle;
  const artist = metaField(metaTexts, ['歌手', '艺人', '演唱', 'artist', 'performer', 'by']) || paired?.artist || '';
  const suggestedBpm = metaBpm(metaTexts) ?? tempos[0].bpm;

  return {
    title,
    artist,
    suggestedBpm,
    format,
    ppq: division,
    tracks,
    tempoMap: tempos,
    timeSignatures,
    totalBeats: Math.max(1 / division, totalBeats),
    initialBpm: tempos[0].bpm,
    initialTime: [timeSignatures[0].beats, timeSignatures[0].beatType],
  };
}

/** 某一拍对应的绝对秒数（含速度变化） */
export function secondsAtBeat(song: MidiSong, beat: number): number {
  let sec = 0;
  let lastBeat = 0;
  let bpm = 120;
  for (const p of song.tempoMap) {
    if (p.beat <= 0) {
      bpm = p.bpm;
      continue;
    }
    if (p.beat >= beat) break;
    sec += (p.beat - lastBeat) * (60 / bpm);
    lastBeat = p.beat;
    bpm = p.bpm;
  }
  return sec + Math.max(0, beat - lastBeat) * (60 / bpm);
}

/** 绝对秒数反推拍号（用于播放头；二分搜索保证速度变化下也单调） */
export function beatAtSeconds(song: MidiSong, seconds: number): number {
  let lo = 0;
  let hi = song.totalBeats;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (secondsAtBeat(song, mid) < seconds) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** 某拍所在小节的拍号 */
export function timeSignatureAt(song: MidiSong, beat: number): TimeSignaturePoint {
  let current = song.timeSignatures[0];
  for (const sig of song.timeSignatures) {
    if (sig.beat <= beat) current = sig;
    else break;
  }
  return current;
}
