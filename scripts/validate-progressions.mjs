/**
 * 和弦进行静态校验：
 * - 每条进行的总拍数、最短和弦、节奏型数量；
 * - 斜杠和弦实际发声是否包含根音；
 * - 和弦符号首音是否与 root 一致；
 * - 罗马数字首级数是否与声明调性一致（跳过副属 / 转位 / 特殊标记）；
 * - 逐个和弦跑一遍 voicing + rhythm，确保不会产生空事件或越界事件。
 *
 * 由 scripts/run-progression-checks.mjs 通过 esbuild 打包后执行。
 */
import { BUILTIN_PROGRESSIONS, NEO_SOUL_PACK } from '../src/data/progressions.ts';
import { resolveChord } from '../src/voicing.ts';
import { nameToPc, mod12 } from '../src/theory.ts';
import { buildRhythmEvents } from '../src/rhythm.ts';

// 本项目的小调进行也使用“平行大调级数 + 显式降号”的写法（bIII / bVI / bVII），
// 因此统一按大调音阶计算，再叠加 roman 中的 b / #。
const SCALE = [0, 2, 4, 5, 7, 9, 11];
const ROMAN_DEGREE = {
  i: 1,
  ii: 2,
  iii: 3,
  iv: 4,
  v: 5,
  vi: 6,
  vii: 7,
};

const progressions = [...BUILTIN_PROGRESSIONS, ...NEO_SOUL_PACK];
const errors = [];
let chordCount = 0;
let eventCount = 0;

function fail(progression, message) {
  errors.push(`${progression.id}: ${message}`);
}

function parseRoman(roman) {
  if (/^N/.test(roman) || /^subV/i.test(roman)) return null;
  const match = /^([b#]*)([ivIV]+)/.exec(roman);
  if (!match) return null;
  // 斜杠后跟字母表示副属 / 离调目标；跟数字才是转位，仍可校验首级数
  if (/\/[A-Za-z]/.test(roman.slice(match[0].length))) return null;
  const degree = ROMAN_DEGREE[match[2].toLowerCase()];
  if (!degree) return null;
  const accidental = [...match[1]].reduce(
    (sum, char) => sum + (char === 'b' ? -1 : 1),
    0
  );
  return { degree, accidental };
}

const seenIds = new Set();

for (const progression of progressions) {
  if (seenIds.has(progression.id)) fail(progression, '重复的进行 id');
  seenIds.add(progression.id);

  if (!progression.tonic || !progression.mode) {
    fail(progression, '缺少 tonic / mode');
    continue;
  }

  const totalBeats = progression.chords.reduce((sum, chord) => sum + chord.beats, 0);
  const isSixEight = progression.chords.every(
    (chord) => chord.meter.numerator === 6 && chord.meter.denominator === 8
  );
  const allowedTotals = isSixEight ? [24] : [16, 32];
  if (!allowedTotals.includes(totalBeats)) {
    fail(progression, `总拍数 ${totalBeats} 不在允许值 ${allowedTotals.join(' / ')}`);
  }

  const rhythmCount = new Set(progression.chords.map((chord) => chord.rhythm)).size;
  if (rhythmCount > 4) {
    fail(progression, `使用了 ${rhythmCount} 种节奏型，最多允许 4 种`);
  }

  const tonicPc = nameToPc(progression.tonic);
  let previousRh = null;

  progression.chords.forEach((chord, index) => {
    chordCount++;

    if (chord.beats < 2) {
      fail(progression, `第 ${index + 1} 个和弦 ${chord.symbol} 只有 ${chord.beats} 拍`);
    }

    const symbolRoot = /^([A-G](?:#|b)?)/.exec(chord.symbol)?.[1];
    if (!symbolRoot) {
      fail(progression, `第 ${index + 1} 个和弦符号 ${chord.symbol} 无法解析首音`);
    } else if (nameToPc(symbolRoot) !== nameToPc(chord.root)) {
      fail(
        progression,
        `第 ${index + 1} 个和弦 ${chord.symbol} 的首音与 root=${chord.root} 不一致`
      );
    }

    const roman = parseRoman(chord.roman);
    if (roman) {
      const expectedPc = mod12(
        tonicPc + SCALE[roman.degree - 1] + roman.accidental
      );
      const actualPc = nameToPc(chord.root);
      if (expectedPc !== actualPc) {
        fail(
          progression,
          `第 ${index + 1} 个和弦 ${chord.symbol} 的 roman=${chord.roman} 与 root=${chord.root} 不匹配`
        );
      }
    }

    let resolved;
    try {
      resolved = resolveChord(chord, previousRh);
      previousRh = resolved.rh;
    } catch (error) {
      fail(progression, `第 ${index + 1} 个和弦 ${chord.symbol} 解析失败：${error.message}`);
      return;
    }

    if (chord.bass) {
      const rootPc = nameToPc(chord.root);
      if (!resolved.all.some((note) => mod12(note) === rootPc)) {
        fail(progression, `斜杠和弦 ${chord.symbol} 实际发声缺少根音 ${chord.root}`);
      }
    }

    let events;
    try {
      events = buildRhythmEvents(resolved.all, chord, {
        index,
        count: progression.chords.length,
        phrase: progression.dynamics,
      });
    } catch (error) {
      fail(progression, `第 ${index + 1} 个和弦 ${chord.symbol} 节奏生成失败：${error.message}`);
      return;
    }

    eventCount += events.length;
    if (events.length === 0) {
      fail(progression, `第 ${index + 1} 个和弦 ${chord.symbol} 没有生成节奏事件`);
    }

    for (const event of events) {
      if (
        !Number.isFinite(event.offsetBeats) ||
        event.offsetBeats < 0 ||
        event.offsetBeats >= chord.beats
      ) {
        fail(
          progression,
          `第 ${index + 1} 个和弦 ${chord.symbol} 的事件偏移越界：${event.offsetBeats} / ${chord.beats}`
        );
        break;
      }
      if (!Number.isFinite(event.durationBeats) || event.durationBeats <= 0) {
        fail(
          progression,
          `第 ${index + 1} 个和弦 ${chord.symbol} 的事件时值非法：${event.durationBeats}`
        );
        break;
      }
    }
  });
}

if (errors.length > 0) {
  console.error(`[FAIL] 和弦进行校验失败：${errors.length} 项`);
  for (const error of errors) console.error(`  - ${error}`);
  process.exitCode = 1;
} else {
  console.log(
    `[OK] 和弦进行校验通过：${progressions.length} 条进行 / ${chordCount} 个和弦 / ${eventCount} 个节奏事件`
  );
}
