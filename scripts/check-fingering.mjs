/**
 * 指法 / 可弹性 / 键盘规格回归校验：
 * - 以 61 键为基准，49 / 37 / 25 键各自使用专属音域档案（48 品质 × 12 根音 × 4 规格 + 斜杠低音）；
 * - 目标音必须全部落在该规格的物理键域内，右手 ≤5 音且跨度 ≤ RH_MAX_SPAN；
 * - 指号契约：与右手音一一对应、取值 1~5、同一把位内严格递增（绝不出现重复的 5）；
 *   把位序号从 0 起且单调不减，换把处必有提示；
 * - 手型变换的每个变体在每种规格下同样受上述约束，且每个品质至少给出一个可练手型。
 *
 * 由 scripts/run-fingering-checks.mjs 通过 esbuild 打包后执行。
 */
import {
  RANGE_25,
  RANGE_37,
  RANGE_49,
  RANGE_61,
  RH_MAX_NOTES,
  RH_MAX_SPAN,
  buildChord,
  fingeringFor,
  fingeringShape,
  genVoicings,
  QUALITY_LABEL,
  resolveChord,
  resolveVariant,
} from '../src/voicing.ts';
import { KEYBOARD_RANGES } from '../src/keyboard.ts';
import { ALL_QUALITY_IDS, QUALITY_CATALOG } from '../src/chordCatalog.ts';
import { TEACHING_TOTAL_STEPS, teachingStepAt } from '../src/learningPath.ts';
import { nameToPc } from '../src/theory.ts';

const ROOT_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const RANGES = [
  ['61 键', 61, RANGE_61],
  ['49 键', 49, RANGE_49],
  ['37 键', 37, RANGE_37],
  ['25 键', 25, RANGE_25],
];

let bad = 0;
const fail = (message) => {
  console.error(`[FAIL] ${message}`);
  bad++;
};

/** 指号契约：把位内严格递增 + 把位序号单调 + 取值合法 */
function checkFingering(label, ch) {
  const f = fingeringFor(ch);
  if (f.rh.length !== ch.rh.length) {
    fail(`${label}: 右手指号数量 ${f.rh.length} ≠ 右手音数 ${ch.rh.length}`);
    return f;
  }
  if (f.lh.length !== ch.lh.length) {
    fail(`${label}: 左手指号数量 ${f.lh.length} ≠ 左手音数 ${ch.lh.length}`);
  }
  if (f.rhPositions.length !== ch.rh.length) {
    fail(`${label}: 把位序号数量 ${f.rhPositions.length} ≠ 右手音数 ${ch.rh.length}`);
    return f;
  }
  if (f.rhPositions[0] !== 0) fail(`${label}: 把位序号未从 0 开始`);
  for (let i = 0; i < f.rh.length; i++) {
    const finger = f.rh[i];
    if (!Number.isInteger(finger) || finger < 1 || finger > 5) {
      fail(`${label}: 第 ${i + 1} 个右手指号 ${finger} 越界`);
      continue;
    }
    if (i === 0) continue;
    if (f.rhPositions[i] < f.rhPositions[i - 1]) {
      fail(`${label}: 把位序号回退（${f.rhPositions[i - 1]} → ${f.rhPositions[i]}）`);
    }
    if (f.rhPositions[i] === f.rhPositions[i - 1] && finger <= f.rh[i - 1]) {
      fail(`${label}: 同一把位内指号未递增（${f.rh[i - 1]} → ${finger}）`);
    }
  }
  const positions = new Set(f.rhPositions);
  if (positions.size > 1 && !f.hint) fail(`${label}: 存在换把但没有提示`);
  const shape = fingeringShape(f);
  if (!shape.rh.length) fail(`${label}: 指型标签为空`);
  return f;
}

/** 单手可弹 + 键盘物理音域：五指之内、八度把位之内、所有目标音都在该规格键域内 */
function checkPlayable(label, all, rh, view) {
  if (rh.length > RH_MAX_NOTES) {
    fail(`${label}: 右手 ${rh.length} 个音，超过单手可按的 ${RH_MAX_NOTES} 个`);
  }
  const span = rh[rh.length - 1] - rh[0];
  if (span > RH_MAX_SPAN) {
    fail(`${label}: 右手跨度 ${span} 半音，超过单把位 ${RH_MAX_SPAN} 半音`);
  }
  const outside = all.filter((m) => m < view.low || m > view.high);
  if (outside.length) {
    fail(`${label}: 目标音 ${outside.join(',')} 越出 ${view.low}-${view.high} 键域`);
  }
  if (new Set(rh).size !== rh.length) fail(`${label}: 右手目标音重复 ${rh.join(',')}`);
}

const meter = { numerator: 4, denominator: 4 };
const rhythm = 'sustain';
let chordCount = 0;
let variantCount = 0;
const noteCountHistogram = new Map();

for (const [rangeName, size, range] of RANGES) {
  const view = KEYBOARD_RANGES[size];
  for (const quality of ALL_QUALITY_IDS) {
    const label = QUALITY_CATALOG.find((q) => q.id === quality)?.label ?? quality;
    for (const root of ROOT_NAMES) {
      const spec = {
        symbol: `${root}${label}`,
        roman: '',
        root,
        quality,
        meter: { ...meter },
        beats: 4,
        rhythm,
      };
      let ch;
      try {
        ch = resolveChord(spec, null, range);
      } catch (error) {
        fail(`${rangeName} ${spec.symbol}: 解析失败 ${error.message}`);
        continue;
      }
      chordCount++;
      checkPlayable(`${rangeName} ${spec.symbol}`, ch.all, ch.rh, view);
      checkFingering(`${rangeName} ${spec.symbol}`, ch);
      noteCountHistogram.set(ch.rh.length, (noteCountHistogram.get(ch.rh.length) ?? 0) + 1);
      // 斜杠低音：右手仍需守住可弹性
      if (root !== 'E') {
        const slashSpec = { ...spec, bass: 'E' };
        try {
          const slash = resolveChord(slashSpec, ch.rh, range);
          chordCount++;
          checkPlayable(`${rangeName} ${slashSpec.symbol}/E`, slash.all, slash.rh, view);
          checkFingering(`${rangeName} ${slashSpec.symbol}/E`, slash);
        } catch (error) {
          fail(`${rangeName} ${slashSpec.symbol}/E: 解析失败 ${error.message}`);
        }
      }
    }
  }
}

// 手型变换：每个品质至少一个手型，且在每种键盘规格下都可弹、指号合规
for (const [rangeName, size, range] of RANGES) {
  const view = KEYBOARD_RANGES[size];
  for (const quality of ALL_QUALITY_IDS) {
    const variants = genVoicings(quality);
    if (variants.length === 0) {
      fail(`${quality}: 没有任何可练手型`);
      continue;
    }
    for (const variant of variants) {
      const spec = {
        symbol: `C${quality}`,
        roman: '',
        root: 'C',
        quality,
        meter: { ...meter },
        beats: 4,
        rhythm,
      };
      let ch;
      try {
        ch = resolveVariant(spec, variant, null, range);
      } catch (error) {
        fail(`${rangeName} ${quality} / ${variant.id}: 解析失败 ${error.message}`);
        continue;
      }
      variantCount++;
      checkPlayable(`${rangeName} ${quality} / ${variant.id}`, ch.all, ch.rh, view);
      checkFingering(`${rangeName} ${quality} / ${variant.id}`, ch);
    }
  }
}

// 教学步骤：指型标签由实际指法推导（不再有第二份硬编码）
for (let i = 0; i < TEACHING_TOTAL_STEPS; i++) {
  const step = teachingStepAt(i);
  const root = ROOT_NAMES[step.rootPc];
  const spec = {
    symbol: `${root}${QUALITY_LABEL[step.quality] ?? step.quality}`,
    roman: '',
    root,
    quality: step.quality,
    meter: { ...meter },
    beats: 4,
    rhythm,
  };
  const ch = resolveChord(spec, null, RANGE_61);
  const shape = fingeringShape(fingeringFor(ch));
  if (!shape.lh || !shape.rh) fail(`教学步骤 ${i + 1}: 指型标签为空`);
  console.log(`[OK] 教学步骤 ${i + 1} ${spec.symbol}: 左${shape.lh} + 右${shape.rh}`);
}

// 显式回归：历史上会给出「1-2-3-4-5-5」重复小指的三个品质
for (const quality of ['13sus4', '13#11', '7#5#11']) {
  const built = buildChord(nameToPc('C'), quality);
  const spec = {
    symbol: `C${quality}`,
    roman: '',
    root: 'C',
    quality,
    meter: { ...meter },
    beats: 4,
    rhythm,
  };
  const ch = resolveChord(spec, null, RANGE_61);
  const f = fingeringFor(ch);
  const dup = f.rh.some((v, i) => i > 0 && f.rhPositions[i] === f.rhPositions[i - 1] && v === f.rh[i - 1]);
  if (dup) fail(`${quality}: 仍出现同一把位内的重复指号 ${f.rh.join('-')}`);
  console.log(
    `[OK] ${quality}: 左手 ${ch.lh.join(' ')} / 右手 ${ch.rh.join(' ')} → 指号 ${fingeringShape(f).lh} + ${fingeringShape(f).rh}（声明 ${built.rhOffsets.length} 音）`
  );
  const narrowCh = resolveChord(spec, null, RANGE_37);
  const narrowF = fingeringFor(narrowCh);
  console.log(
    `     37 键：左手 ${narrowCh.lh.join(' ')} / 右手 ${narrowCh.rh.join(' ')} → 指号 ${fingeringShape(narrowF).lh} + ${fingeringShape(narrowF).rh}`
  );
}

const histogram = [...noteCountHistogram.entries()]
  .sort((a, b) => a[0] - b[0])
  .map(([n, count]) => `${n} 音×${count}`)
  .join('，');
console.log(`右手音数分布：${histogram}`);
console.log(`已校验：${chordCount} 个和弦 / ${variantCount} 个手型变体`);
console.log(bad === 0 ? '[OK] 指法与单手可弹性校验通过' : `[FAIL] 共 ${bad} 项`);
process.exit(bad === 0 ? 0 : 1);
