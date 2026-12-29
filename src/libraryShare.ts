/**
 * 曲库导入/导出：JSON 文件 + 分享码。
 * 分享码 = `ChoFlo:` + deflate(二进制编码) + base64url，二进制编解码在 shareCodec.ts：
 * 枚举字段变索引、自由文本进字符串池，比 JSON 分享码短 50% 以上。
 * 分享码不是密码学加密，只是压缩编码，方便贴到聊天和社交平台。
 * 旧 `ChordFlow:` JSON 分享码保留只读解码，兼作枚举外数据的回退格式。
 * 让懂乐理的用户自建"周杰伦进行"、"City Pop 进行"并互相导入，
 * 形成社区自生长内容生态。导入数据经 Schema 白名单校验，非法条目跳过。
 */
import type { Progression, Category } from './data/progressions';
import { decodeBinary, encodeBinary } from './shareCodec';
import { QUALITY_RH } from './voicing';
import { clampBeats, isValidMeter, normalizeRhythm, type Meter, type RhythmPattern } from './rhythm';
import {
  DYNAMICS_CONTOURS,
  DYNAMICS_LEVELS,
  DYNAMICS_MOODS,
  type ChordDynamics,
  type ProgressionDynamics,
} from './dynamics';
import { clampBpm } from './constants';
import { t, tr, trf } from './i18n';

const SHARE_PREFIX = 'ChoFlo:';
/** 上一版 JSON 分享码前缀：保留解码，兼作二进制编码失败时的回退格式 */
const JSON_PREFIX = 'ChordFlow:';
/** 更早已停用的前缀：只用于给出明确的错误提示 */
const LEGACY_PREFIX = 'CTSHARE';

/** 根音/低音白名单：覆盖 theory.nameToPc 可解析的全部升降拼写（含 Db/D#/G# 等 Neo-Soul 进行在用的音名） */
const VALID_ROOTS = new Set([
  'C', 'C#', 'Db', 'D', 'D#', 'Eb', 'E', 'F', 'F#', 'Gb', 'G', 'G#', 'Ab', 'A', 'A#', 'Bb', 'B',
]);
const VALID_QUALITIES = new Set(Object.keys(QUALITY_RH));
const VALID_CATS: Category[] = ['rnb', 'cls', 'pop', 'clx', 'jpp', 'nsx', 'custom'];

/** 单条进行的和弦数量上限：与「转成进行」的 16 小节区间上限对齐 */
const MAX_SHARE_CHORDS = 16;

const inList = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (list as readonly string[]).includes(value);

function sanitizeChordDynamics(raw: unknown): ChordDynamics | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const d = raw as Record<string, unknown>;
  return {
    ...(inList(DYNAMICS_LEVELS, d.level) ? { level: d.level } : {}),
    ...(inList(DYNAMICS_CONTOURS, d.contour) ? { contour: d.contour } : {}),
    ...(d.accent === true ? { accent: true } : {}),
  };
}

function sanitizeProgressionDynamics(raw: unknown): ProgressionDynamics | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const d = raw as Record<string, unknown>;
  return {
    ...(inList(DYNAMICS_MOODS, d.mood) ? { mood: d.mood } : {}),
    ...(inList(DYNAMICS_LEVELS, d.base) ? { base: d.base } : {}),
    ...(inList(DYNAMICS_CONTOURS, d.contour) ? { contour: d.contour } : {}),
  };
}

export interface ShareFile {
  version: 2;
  /** JSON 文件保留导出时间；分享码省略它，省一点字符 */
  exportedAt?: string;
  author?: string;
  progressions: Progression[];
}

export interface ImportResult {
  ok: Progression[];
  skipped: { name: string; reason: string }[];
}

// ---------- 分享码编解码 ----------

function bytesToB64url(bytes: Uint8Array): string {
  let bin = '';
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlToBytes(text: string): Uint8Array {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream === 'undefined') return bytes; // 降级：不压缩
  const cs = new CompressionStream('deflate-raw');
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(cs);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** 自建曲库 → 分享码（可粘贴到任何文本渠道传播） */
export async function encodeShare(progressions: Progression[], author?: string): Promise<string> {
  try {
    // 新格式：二进制编码（枚举索引 + 字符串池），远比 JSON 紧凑
    const compressed = await deflate(encodeBinary(progressions, author));
    return SHARE_PREFIX + bytesToB64url(compressed);
  } catch {
    // 枚举表之外的值（如未来新增品质未同步）：回退 JSON 分享码，导出永不被阻断
    const file: ShareFile = {
      version: 2,
      ...(author ? { author } : {}),
      progressions,
    };
    const compressed = await deflate(new TextEncoder().encode(JSON.stringify(file)));
    return JSON_PREFIX + bytesToB64url(compressed);
  }
}

/** 解析分享码或 JSON 字符串 → ShareFile */
export async function decodeShare(text: string): Promise<ShareFile> {
  const trimmed = text.trim();
  if (trimmed.startsWith(LEGACY_PREFIX)) {
    throw new Error(t('share.legacy-share-codes'));
  }
  // 社交平台可能把长码折行：base64url 里的空白没有意义，先清掉再解
  const payloadOf = (prefix: string) => trimmed.slice(prefix.length).replace(/\s+/g, '');
  if (trimmed.startsWith(SHARE_PREFIX)) {
    try {
      const raw = await inflate(b64urlToBytes(payloadOf(SHARE_PREFIX)));
      return decodeBinary(raw);
    } catch {
      throw new Error(t('share.share-code-is-corrupted'));
    }
  }
  if (trimmed.startsWith(JSON_PREFIX)) {
    const raw = await inflate(b64urlToBytes(payloadOf(JSON_PREFIX)));
    return JSON.parse(new TextDecoder().decode(raw)) as ShareFile;
  }
  return JSON.parse(trimmed) as ShareFile;
}

// ---------- Schema 校验 ----------

function validateChord(c: unknown): string | null {
  if (!c || typeof c !== 'object') return t('share.chord-entry-missing');
  const s = c as Record<string, unknown>;
  if (typeof s.symbol !== 'string' || s.symbol.length === 0 || s.symbol.length > 16) return t('share.invalid-symbol');
  if (typeof s.roman !== 'string' || s.roman.length > 40) return t('share.invalid-roman');
  if (!VALID_ROOTS.has(String(s.root))) return t('share.root-is-not-allowed', String(s.root));
  if (!VALID_QUALITIES.has(String(s.quality))) return t('share.quality-is-not-allowed', String(s.quality));
  if (!isValidMeter(s.meter)) return t('share.invalid-meter');
  if (!normalizeRhythm(s.rhythm)) return t('share.invalid-rhythm');
  const beats = Number(s.beats);
  if (!Number.isInteger(beats) || beats < 1 || beats > 64) return t('share.beats-must-be-between');
  if (s.bass !== undefined && !VALID_ROOTS.has(String(s.bass))) return t('share.bass-is-not-allowed', String(s.bass));
  if (s.dynamics !== undefined) {
    if (!s.dynamics || typeof s.dynamics !== 'object') return t('share.invalid-dynamics');
    const d = s.dynamics as Record<string, unknown>;
    if (d.level !== undefined && !inList(DYNAMICS_LEVELS, d.level)) return t('share.invalid-dynamic-level');
    if (d.contour !== undefined && !inList(DYNAMICS_CONTOURS, d.contour)) return t('share.invalid-dynamic-contour');
    if (d.accent !== undefined && typeof d.accent !== 'boolean') return t('share.invalid-accent-flag');
  }
  return null;
}

/**
 * 校验并规范化导入数据：
 * - id 冲突自动重映射（custom_<时间戳>_<序号>）；
 * - category 强制 custom（导入内容一律归入"我的曲库"）；
 * - 和弦数量 2~16（与「转成进行」的 16 小节上限对齐），非法条目跳过并给出原因。
 */
export function validateShare(file: ShareFile): ImportResult {
  const ok: Progression[] = [];
  const skipped: { name: string; reason: string }[] = [];
  if (!file || file.version !== 2) {
    return { ok, skipped: [{ name: t('share.whole-file'), reason: t('share.share-code-version-mismatch') }] };
  }
  if (!Array.isArray(file.progressions)) {
    return { ok, skipped: [{ name: t('share.whole-file'), reason: t('share.missing-progressions-array') }] };
  }
  const stamp = Date.now();
  let idx = 0;
  for (const p of file.progressions) {
    const name = typeof p?.name === 'string' ? p.name : t('share.unnamed');
    const fail = (reason: string) => skipped.push({ name, reason });
    if (!p || typeof p !== 'object') {
      fail(t('share.entry-missing'));
      continue;
    }
    if (!Array.isArray(p.chords) || p.chords.length < 2 || p.chords.length > MAX_SHARE_CHORDS) {
      fail(t('share.chord-count-is-out', Array.isArray(p.chords) ? p.chords.length : 0, String(MAX_SHARE_CHORDS)));
      continue;
    }
    const chords: Progression['chords'] = [];
    let bad: string | null = null;
    for (const ch of p.chords) {
      const err = validateChord(ch);
      if (err) {
        bad = err;
        break;
      }
      const s = ch as unknown as Record<string, unknown>;
      chords.push({
        symbol: String(s.symbol),
        roman: String(s.roman),
        root: String(s.root),
        quality: String(s.quality),
        meter: { ...(s.meter as Meter) },
        beats: clampBeats(Number(s.beats)),
        rhythm: normalizeRhythm(s.rhythm) as RhythmPattern,
        ...(s.bass !== undefined ? { bass: String(s.bass) } : {}),
        ...(sanitizeChordDynamics(s.dynamics) ? { dynamics: sanitizeChordDynamics(s.dynamics) } : {}),
      });
    }
    if (bad) {
      fail(bad);
      continue;
    }
    ok.push({
      id: `custom_${stamp}_${idx++}`,
      category: 'custom',
      name: String(p.name).slice(0, 30),
      description: chords.map((x) => x.symbol).join(' - '),
      defaultBpm: clampBpm(Number(p.defaultBpm) || 80),
      chords,
      ...(sanitizeProgressionDynamics(p.dynamics) ? { dynamics: sanitizeProgressionDynamics(p.dynamics) } : {}),
    });
  }
  return { ok, skipped };
}

// ---------- 文件下载 ----------

/** 导出为 .json 文件下载 */
export function downloadShareFile(filename: string, progressions: Progression[], author?: string): void {
  const file: ShareFile = {
    version: 2,
    exportedAt: new Date().toISOString(),
    ...(author ? { author } : {}),
    progressions,
  };
  const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 类型守卫：任意值是否为合法 Category（供导入容错） */
export function isCategory(v: unknown): v is Category {
  return VALID_CATS.includes(v as Category);
}
