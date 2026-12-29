/**
 * 严格校验：73 条内置进行的节奏型必须是以下五种「进行级模式」之一。
 *   1) ARP 整条全 arpeggio4
 *   2) SUS 整条全 sustain
 *   3) SS  sustain(第1/3/5…) + syncopated(第2/4/6…) 交替
 *   4) DS  dotted(第1/3/5…)  + syncopated(第2/4/6…) 交替
 *   5) ROLL rollUp / rollDown 逐和弦上下行滚奏交替（可任一方向起拍）
 * 任何混搭（例如 arpeggio4 与 sustain 同条、syncopated 出现在奇数位）都判失败。
 * 自定义进行不受约束（用户自由编辑）。
 */
import { BUILTIN_PROGRESSIONS, NEO_SOUL_PACK } from '../src/data/progressions.ts';

// BUILTIN_PROGRESSIONS 不含 nsx；nsx 由 NEO_SOUL_PACK 单独导出。两者合并才是完整 73 条。
const ALL_PROGRESSIONS = [...BUILTIN_PROGRESSIONS, ...NEO_SOUL_PACK];

const ALLOWED = new Set(['arpeggio4', 'sustain', 'syncopated', 'dotted', 'rollUp', 'rollDown']);

function classify(rhythms) {
  const n = rhythms.length;
  const all = (r) => rhythms.every((x) => x === r);
  if (all('arpeggio4')) return 'ARP(全琶音)';
  if (all('sustain')) return 'SUS(全长音)';

  let altSustain = true;   // 奇 sustain / 偶 syncopated
  let altDotted = true;    // 奇 dotted / 偶 syncopated
  for (let i = 0; i < n; i++) {
    const odd = i % 2 === 0;
    const r = rhythms[i];
    if (odd ? r !== 'sustain' : r !== 'syncopated') altSustain = false;
    if (odd ? r !== 'dotted' : r !== 'syncopated') altDotted = false;
  }
  if (altSustain && n >= 2) return 'SS(sustain/sync 交替)';
  if (altDotted && n >= 2) return 'DS(dotted/sync 交替)';

  let rollUpStart = true;
  let rollDownStart = true;
  for (let i = 0; i < n; i++) {
    const r = rhythms[i];
    if (r !== (i % 2 === 0 ? 'rollUp' : 'rollDown')) rollUpStart = false;
    if (r !== (i % 2 === 0 ? 'rollDown' : 'rollUp')) rollDownStart = false;
  }
  if ((rollUpStart || rollDownStart) && n >= 2) return 'ROLL(上行/下行滚奏交替)';
  return null;
}

let fail = 0;
const tally = {};
for (const p of ALL_PROGRESSIONS) {
  const rhythms = p.chords.map((ch) => ch.rhythm);
  const bad = rhythms.filter((r) => !ALLOWED.has(r));
  if (bad.length) {
    console.error(`[FAIL] ${p.id} 含非法节奏型: ${bad.join(',')}`);
    fail++;
    continue;
  }
  const mode = classify(rhythms);
  if (!mode) {
    console.error(`[FAIL] ${p.id} 不符合五种节奏模式之一: [${rhythms.join(', ')}]`);
    fail++;
    continue;
  }
  tally[mode] = (tally[mode] || 0) + 1;
  console.log(`[OK] ${p.id.padEnd(8)} ${mode.padEnd(24)} [${rhythms.join(', ')}]`);
}

console.log(`\n模式分布: ${JSON.stringify(tally)}`);
console.log(`已校验 ${ALL_PROGRESSIONS.length} 条内置进行`);
if (fail) {
  console.error(`\n${fail} 条不符合五种节奏模式，校验失败`);
  process.exit(1);
}
console.log('全部通过：每条内置进行严格属于五种节奏模式之一');
