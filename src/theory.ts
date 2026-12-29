/** 基础乐理工具：音级回绕、音名、MIDI 转换 */

/** 统一音级回绕：任意整数映射到 0–11（全项目唯一实现） */
export const mod12 = (n: number): number => ((n % 12) + 12) % 12;

export const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;
export const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'] as const;

/** R&B / 爵士语境偏好降半音写法的音级 */
const FLAT_PREFER = new Set([1, 3, 6, 8, 10]);

/** 升号环境根音：字面含 #，或 E/A/D/G/B 这组升号大调（及其关系小调） */
const SHARP_ROOTS = new Set(['E', 'A', 'D', 'G', 'B']);

/**
 * 由和弦根音判断黑键拼写是否该用升号（E/G#、C#dim7、E7#9 等）。
 * 第二参数可传和弦品质：小调品质（m、m7、m9…）的天然调号多为降号，
 * 此时即使根音落在 SHARP_ROOTS 里（如 Dm / Gm），也应保留 Bb / Eb 而非 A# / D#。
 */
export function preferSharpRoot(root: string, quality?: string): boolean {
  const r = root.trim();
  if (r.includes('#')) return true;
  if (r.includes('b')) return false;
  const isMinorQuality = !!quality && /^m(?!aj)/.test(quality);
  if (isMinorQuality) return false;
  return SHARP_ROOTS.has(r);
}

export function pcName(pc: number, preferFlat = true): string {
  const p = mod12(pc);
  return (preferFlat && FLAT_PREFER.has(p) ? FLAT_NAMES : SHARP_NAMES)[p];
}

/**
 * MIDI 音高转音名。第二参数可传 boolean（显式偏好），
 * 也可直接传和弦根音字符串：此时按升号/降号环境自动选择黑键写法。
 */
export function midiToName(
  midi: number,
  preferFlat: boolean | string = true,
  quality?: string
): string {
  const p = mod12(midi);
  const flat = typeof preferFlat === 'string'
    ? !preferSharpRoot(preferFlat, quality)
    : preferFlat;
  const name = (flat && FLAT_PREFER.has(p) ? FLAT_NAMES : SHARP_NAMES)[p];
  return `${name}${Math.floor(midi / 12) - 1}`;
}

const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'] as const;
const NATURAL_PCS = [0, 2, 4, 5, 7, 9, 11] as const;

/**
 * 按和弦度数拼写实际 MIDI 音高：root 决定起始字母，degree 决定目标字母，
 * 实际音级决定升降号。可正确写出 C7#9 的 D#、Caug 的 G#、Cdim7 的 Bbb。
 */
export function spellChordTone(midi: number, root: string, degree: string): string {
  const rootMatch = /^([A-G])(?:#|b)?$/.exec(root.trim());
  const degreeMatch = /^(\d+)$/.exec(degree.replace(/^[b#]+/, ''));
  if (!rootMatch || !degreeMatch) return midiToName(midi, root);
  const rootLetter = LETTERS.indexOf(rootMatch[1] as (typeof LETTERS)[number]);
  const degreeNumber = Number(degreeMatch[1]);
  const letterIndex = (rootLetter + degreeNumber - 1) % 7;
  const letter = LETTERS[letterIndex];
  const naturalPc = NATURAL_PCS[letterIndex];
  const targetPc = mod12(midi);
  // 取目标音级与自然字母之间最短的升降距离；减七可得到 bb，增九可得到 #。
  const accidental = mod12(targetPc - naturalPc + 6) - 6;
  const marks = accidental < 0 ? 'b'.repeat(-accidental) : '#'.repeat(accidental);
  const absoluteNatural = naturalPc + accidental;
  const octave = Math.floor(midi / 12) - 1 - Math.floor(absoluteNatural / 12);
  return `${letter}${marks}${octave}`;
}

/**
 * 将根音名解析为音级 0-11。
 * 除常规 12 升 / 12 降名外，还支持 Cb / Fb / E# / B# 与重升降（C##、Bbb 等）：
 * 先按字母找到自然音级，再把 # / b 的个数累加进去。
 */
export function nameToPc(name: string): number {
  const n = name.trim();
  const m = /^([A-Ga-g])([#b]*)$/.exec(n);
  if (!m) throw new Error(`无法解析音名：${name}`);
  const letter = m[1].toUpperCase();
  const natural: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  let pc = natural[letter];
  for (const mark of m[2]) pc += mark === '#' ? 1 : -1;
  return mod12(pc);
}

/** 显示用音程标签（按半音偏移） */
const INTERVAL_LABELS: Record<number, string> = {
  0: '1', 1: 'b9', 2: '9', 3: 'b3', 4: '3', 5: '4', 6: 'b5',
  7: '5', 8: '#5', 9: '6', 10: 'b7', 11: '7',
  13: 'b9', 14: '9', 15: '#9', 17: '11', 18: '#11', 20: 'b13', 21: '13',
};

export function intervalLabel(offset: number): string {
  return INTERVAL_LABELS[((offset % 24) + 24) % 24] ?? String(offset);
}
