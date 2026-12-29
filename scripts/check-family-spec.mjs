/**
 * 核对 QUALITY_CATALOG 的 48 项与用户规格表逐条一致（六族 / 48 品质 / aug11 更名）。
 * 用 esbuild 打包后执行；校验通过即可作为重构的回归护栏。
 */
import { COLOR_FAMILIES, QUALITY_CATALOG, familyOfQuality } from '../src/chordCatalog.ts';

const EXPECT = {
  major: ['maj', '6', 'add9', 'add11', 'maj7', 'maj9', '6/9', 'maj13', 'maj7#11'],
  minor: ['m', 'm6', 'madd9', 'm7', 'm9', 'm11', 'm13', 'mMaj7', 'm7#5', 'm9b13'],
  dominant: ['7', '9', '11', '13', '7#11', '13#11'],
  altered: ['7b9', '7#9', '7b13', '13b9', '7alt', 'aug', 'aug7', 'augMaj7', 'maj9#5', '7#5#11'],
  diminished: ['dim', 'dim7', 'm7b5', 'm11b5', 'dimMaj7'],
  sus: ['sus2', 'sus4', '7sus4', '9sus4', '13sus4', 'quartal', 'soWhat', '5'],
};

let bad = 0;
const seen = new Set();
for (const [fam, ids] of Object.entries(EXPECT)) {
  for (const id of ids) {
    seen.add(id);
    const actual = familyOfQuality(id);
    if (actual !== fam) {
      console.error(`[FAIL] ${id} 期望族 ${fam}，实际 ${actual}`);
      bad++;
    }
  }
}
for (const q of QUALITY_CATALOG) {
  if (!seen.has(q.id)) {
    console.error(`[FAIL] 目录中多余的品质：${q.id}`);
    bad++;
  }
}
console.log(`目录品质总数：${QUALITY_CATALOG.length}（期望 48）`);
console.log(`规格表品质总数：${seen.size}（期望 48）`);
if (QUALITY_CATALOG.length !== 48 || seen.size !== 48) {
  console.error('[FAIL] 数量不符');
  bad++;
}
console.log(`色彩族数量：${COLOR_FAMILIES.length}（期望 6）`);
if (COLOR_FAMILIES.length !== 6) bad++;
if (QUALITY_CATALOG.some((q) => q.id === 'aug11')) {
  console.error('[FAIL] aug11 未更名');
  bad++;
}
console.log(bad === 0 ? '[OK] 六族 / 48 品质归类与规格表完全一致' : `[FAIL] 共 ${bad} 处不一致`);
process.exit(bad === 0 ? 0 : 1);
