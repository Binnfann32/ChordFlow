/**
 * 验证新增 / 更名的和弦品质能正确发声（buildChord 不抛错）且能被实时识别（detectPlayed 命中）。
 */
import { detectPlayed } from '../src/chordDetect.ts';
import { buildChord, genVoicings } from '../src/voicing.ts';
import { QUALITY_CATALOG } from '../src/chordCatalog.ts';

// quality → 应当被识别出的完整音级集合（C 根音，mod12）
const CASES = {
  m13: [0, 3, 7, 10, 14, 17, 21],
  '13b9': [0, 4, 7, 10, 13, 21],
  m11b5: [0, 3, 6, 10, 17],
  '9sus4': [0, 5, 7, 14],
  '13sus4': [0, 5, 7, 10, 14, 21],
  '7#5#11': [0, 4, 8, 10, 14, 18],
  maj9: [0, 4, 7, 11, 14],
  m9: [0, 3, 7, 10, 14],
  '13': [0, 4, 7, 10, 14, 21],
  aug: [0, 4, 8],
  '7b9': [0, 4, 7, 10, 13],
  quartal: [0, 5, 10, 15],
  soWhat: [0, 5, 10, 15, 19],
};

let bad = 0;
for (const [quality, pcs] of Object.entries(CASES)) {
  // 1) 发声：buildChord 不应抛「未知和弦性质」
  try {
    const built = buildChord(0, quality);
    const voicings = genVoicings(quality);
    if (!built.rhOffsets.length) {
      console.error(`[FAIL] ${quality}: 右手音程为空`);
      bad++;
    }
    if (!voicings.length) {
      console.error(`[FAIL] ${quality}: 没有可用手型`);
      bad++;
    }
  } catch (e) {
    console.error(`[FAIL] ${quality} 发声失败：${e.message}`);
    bad++;
    continue;
  }
  // 2) 识别：按完整音级按下，应识别回同一品质
  const notes = pcs.map((p) => 60 + p);
  const d = detectPlayed(notes);
  if (!d || d.kind !== 'chord') {
    console.error(`[FAIL] ${quality}: 未识别为和弦`);
    bad++;
    continue;
  }
  if (d.quality !== quality) {
    console.error(`[FAIL] ${quality}: 识别成了 ${d.quality}（${d.title}）`);
    bad++;
    continue;
  }
  console.log(`[OK] ${quality} → ${d.title}（发声 ${buildChord(0, quality).rhOffsets.length} 音 / ${genVoicings(quality).length} 手型）`);
}

// 3) 全部 48 个品质都能发声
let failed = 0;
for (const q of QUALITY_CATALOG) {
  try {
    buildChord(0, q.id);
    genVoicings(q.id);
  } catch (e) {
    console.error(`[FAIL] ${q.id} 发声失败：${e.message}`);
    failed++;
  }
}
console.log(`全部 ${QUALITY_CATALOG.length} 个品质发声检查：${failed === 0 ? '全部通过' : failed + ' 个失败'}`);
bad += failed;

// 强力和弦 '5' 只有两个音：默认双音走「音程」分支（既有设计），
// 只有把练习范围限定为 5 时才按和弦识别，这里按该路径验证。
{
  const d = detectPlayed([60, 67], { family: 'all', quality: '5', root: -1, inversions: true });
  const ok = d && d.kind === 'chord' && d.quality === '5';
  console.log(ok ? '[OK] 5（限定范围下识别为强力和弦）' : `[FAIL] 5 识别异常：${d?.title}`);
  if (!ok) bad++;
}

console.log(bad === 0 ? '[OK] 新增 / 更名品质的发声与识别均正确' : `[FAIL] 共 ${bad} 处问题`);
process.exit(bad === 0 ? 0 : 1);
