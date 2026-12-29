/**
 * 自由弹奏和弦识别引擎（src/freeDetect.ts + src/chordDetect.ts）回归测试。
 * 用脚本化演奏事件驱动引擎（时间完全由测试喂入，不依赖真实时钟），
 * 覆盖：分解 / 连弹换和弦 / 柱式反复 / 扫弦上下行 / 经过音 / 无根音 / 强力和弦 /
 *      升降号拼写 / 延音踏板 / 音阶与旋律不误报 / 超快分解 / riff / 单音 / 音程。
 * 由 scripts/run-free-detect-checks.mjs 打包后执行。
 */
import { FreeDetector, FREE_DETECT, WINDOW_PROFILES } from '../src/freeDetect.ts';
import { tierOfQuality, entryTierForQuality, DIFFICULTY_TIERS } from '../src/chordCatalog.ts';

let bad = 0;
function check(name, cond, detail = '') {
  if (!cond) {
    bad++;
    console.error(`[FAIL] ${name}${detail ? ' — ' + detail : ''}`);
  } else {
    console.log(`[OK]   ${name}`);
  }
}

/** 一个回放实例：记录所有 stable / closed 事件，时间用虚拟时钟推进 */
function makeRig(profile = 'standard') {
  const events = { stable: [], closed: [] };
  let now = 0;
  const det = new FreeDetector({
    onStable: (a) => events.stable.push(a),
    onClosed: (a) => events.closed.push(a),
  });
  det.setWindow(profile);
  const adv = (to) => {
    for (let guard = 0; guard < 5000; guard++) {
      const dl = det.nextDeadline();
      if (dl === null || dl > to) break;
      now = Math.max(dl, now);
      det.tick(now);
    }
    now = Math.max(now, to);
  };
  return {
    det,
    events,
    get now() {
      return now;
    },
    noteOn(t, midi, vel = 96, dur = 200) {
      adv(t);
      now = t;
      det.noteOn(midi, vel, t);
      adv(t + dur);
      now = Math.max(now, t + dur);
      det.noteOff(midi, t + dur);
    },
    block(t, midis, gap = 8, dur = 250) {
      adv(t);
      now = t;
      midis.forEach((m, i) => det.noteOn(m, 96, t + i * gap));
      adv(t + dur);
      now = Math.max(now, t + dur);
      midis.forEach((m) => det.noteOff(m, t + dur));
    },
    pedal(t, down) {
      adv(t);
      now = t;
      det.pedalChange(down, t);
    },
    /** 按真实时间顺序回放任意重叠 / 踏板事件，避免单音 helper 的伪乱序 */
    play(notes, pedal = false) {
      const timeline = [];
      for (const [m, t, dur] of notes) {
        timeline.push([t, 'on', m]);
        timeline.push([t + dur, 'off', m]);
      }
      if (pedal) {
        timeline.push([0, 'ped', true]);
        timeline.push([Math.max(...timeline.map((x) => x[0])) + 20, 'ped', false]);
      }
      timeline.sort((a, b) => a[0] - b[0]);
      for (const [t, kind, m] of timeline) {
        adv(t);
        now = t;
        if (kind === 'on') det.noteOn(m, 96, t);
        else if (kind === 'off') det.noteOff(m, t);
        else det.pedalChange(m, t);
      }
      adv(now + 6000);
    },
    advance(to) {
      adv(to);
    },
    reset(t = 0) {
      det.reset(t);
      events.stable.length = 0;
      events.closed.length = 0;
      now = t;
    },
  };
}

const isGuessable = (a) =>
  a.kind === 'chord' && !a.unclear && !!a.quality && (a.confidence ?? 0) >= 0.5 && a.articulation !== 'melody';

/* ---------- 1. 上行分解 C: C3 E3 G3 C4，160ms/音，松手不等待 ---------- */
{
  const r = makeRig();
  [48, 52, 55, 60].forEach((m, i) => r.noteOn(i * 160, m, 96, 140));
  r.advance(4000);
  const c = r.events.closed;
  check('1. C 上行分解：定稿 1 段为 C', c.length === 1 && c[0].title === 'C', JSON.stringify(c.map((x) => x.title)));
  check('1. 型态为上行分解', c[0]?.articulation === 'arpeggio-up', c[0]?.articulation);
  check('1. 置信度 ≥ 0.5', (c[0]?.confidence ?? 0) >= 0.5, String(c[0]?.confidence));
  check('1. 稳定提示在定稿前给出', r.events.stable.some((s) => s.title === 'C'));
}

/* ---------- 2. 不留空隙连弹 C→Am→F→G（每和弦 3 音分解，160ms/音） ---------- */
{
  const r = makeRig();
  const seq = [
    [48, 52, 55],
    [45, 48, 52],
    [41, 45, 48],
    [43, 47, 50],
  ];
  let t = 0;
  for (const notes of seq) {
    notes.forEach((m, i) => r.noteOn(t + i * 160, m, 96, 150));
    t += notes.length * 160;
  }
  r.advance(t + 4000);
  const titles = r.events.closed.map((x) => x.title);
  check('2. 连弹四和弦逐个定稿为 C/Am/F/G', JSON.stringify(titles) === JSON.stringify(['C', 'Am', 'F', 'G']), JSON.stringify(titles));
  check('2. 不出现上一和弦残留拼出的假和弦（Fmaj9 / Dm13）', !titles.some((x) => /maj9|m13|Dm/.test(x)));
  check('2. 未关闭的提示不影响后续段继续出结果', r.events.closed.length === 4);
}

/* ---------- 3. 柱式 C 敲三下（每下 400ms 间隔） ---------- */
{
  const r = makeRig();
  for (let i = 0; i < 3; i++) r.block(i * 400, [48, 52, 55, 60]);
  r.advance(4000);
  const c = r.events.closed;
  check('3. 柱式反复合并为同一段 C', c.length === 1 && c[0].title === 'C', JSON.stringify(c.map((x) => x.title)));
  check('3. 型态为 block', c[0]?.articulation === 'block', c[0]?.articulation);
  check('3. 同一段稳定提示不重复轰炸', r.events.stable.length === 1, String(r.events.stable.length));
}

/* ---------- 4. 扫弦：快速上行（25ms）与慢速上行（80ms），以及下行 ---------- */
{
  const r = makeRig();
  r.block(0, [48, 52, 55, 60, 64], 25, 400);
  r.advance(5000);
  check('4. 快速扫弦 → strum-asc', r.events.closed[0]?.articulation === 'strum-asc', r.events.closed[0]?.articulation);
  check('4. 快速扫弦和弦为 C', r.events.closed[0]?.title === 'C', r.events.closed[0]?.title);
}
{
  const r = makeRig();
  r.block(0, [48, 52, 55, 60, 64], 80, 500);
  r.advance(5000);
  check('4. 慢速扫弦 → strum-asc', r.events.closed[0]?.articulation === 'strum-asc', r.events.closed[0]?.articulation);
}
{
  const r = makeRig();
  r.block(0, [64, 60, 55, 52, 48], 30, 500);
  r.advance(5000);
  check('4. 下行扫弦 → strum-desc', r.events.closed[0]?.articulation === 'strum-desc', r.events.closed[0]?.articulation);
}

/* ---------- 5. 柱式 + 短促经过音 D5（40ms 后轻点松开） ---------- */
{
  const r = makeRig();
  r.block(0, [48, 52, 55], 8, 300);
  r.noteOn(40, 74, 80, 40);
  r.advance(5000);
  const c = r.events.closed;
  check('5. 经过音不改变和弦 C', c.length === 1 && c[0].title === 'C', JSON.stringify(c.map((x) => x.title)));
  check('5. 型态标记为 mixed', c[0]?.articulation === 'mixed', c[0]?.articulation);
}

/* ---------- 6. 无根音 C9 排列 E3 Bb3 D4 G4 ---------- */
{
  const r = makeRig();
  r.block(0, [52, 58, 62, 67]);
  r.advance(5000);
  const c = r.events.closed[0];
  check('6. 无根音 C9：主读法 Em7(b5)', c?.title === 'Em7(b5)', c?.title);
  check('6. 备选读法含 C9', !!c?.alternates?.some((x) => /C9/.test(x.title)), JSON.stringify(c?.alternates));
}

/* ---------- 7. 强力和弦 C3 G3 ---------- */
{
  const r = makeRig();
  r.block(0, [48, 55]);
  r.advance(5000);
  const c = r.events.closed[0];
  check('7. 两音纯五度 → C5', c?.kind === 'chord' && c?.title === 'C5', `${c?.kind}/${c?.title}`);
  check('7. 置信度高', (c?.confidence ?? 0) >= 0.85, String(c?.confidence));
}

/* ---------- 8. D♭maj7 拼写（降号调优先降号） ---------- */
{
  const r = makeRig();
  r.block(0, [61, 65, 68, 72]);
  r.advance(5000);
  const c = r.events.closed[0];
  check('8. Db maj7 → Dbmaj7', c?.title === 'Dbmaj7', c?.title);
}

/* ---------- 9. 延音踏板：踩住踏板每 600ms 换一个和弦 C→Am→F ---------- */
{
  const r = makeRig();
  r.pedal(10, true);
  r.block(100, [48, 52, 55], 8, 200);
  r.block(700, [45, 48, 52], 8, 200);
  r.block(1300, [41, 45, 48], 8, 200);
  r.pedal(1600, false);
  r.advance(7000);
  const titles = r.events.closed.map((x) => x.title);
  check('9. 踏板连弹仍然逐个识别 C/Am/F', JSON.stringify(titles) === JSON.stringify(['C', 'Am', 'F']), JSON.stringify(titles));
}

/* ---------- 10. C 大调音阶跑动 C4..C5（140ms/音） ---------- */
{
  const r = makeRig();
  for (let i = 0; i < 8; i++) r.noteOn(i * 140, 60 + i, 90, 120);
  r.advance(5000);
  const c = r.events.closed;
  check('10. 音阶不猜成和弦（全部 unclear 或非和弦）', c.every((x) => x.kind !== 'chord' || x.unclear === true), JSON.stringify(c.map((x) => `${x.kind}:${x.title}:${x.unclear}`)));
  check('10. 不产生可猜提示', !r.events.stable.some(isGuessable));
}

/* ---------- 11. 32 分音符超快分解 C（62ms/音，两遍） ---------- */
{
  const r = makeRig();
  const notes = [48, 52, 55, 60, 64, 48, 52, 55, 60, 64];
  notes.forEach((m, i) => r.noteOn(i * 62, m, 96, 60));
  r.advance(5000);
  const c = r.events.closed;
  check('11. 超快上行（62ms/音）仍识别为 C', c.length === 1 && c[0].title === 'C', JSON.stringify(c.map((x) => x.title)));
  // 62ms 一音的单向长扫在听感上介于「很快的扫弦」与「很快的分解」之间，两种型态都算合理；
  // 有来有回的 32 分音符分解必须判为 arpeggio，而不是扫弦。
  check('11. 单向快扫型态为扫弦或分解', ['strum-asc', 'arpeggio-up', 'arpeggio'].includes(c[0]?.articulation ?? ''), c[0]?.articulation);
}
{
  const r = makeRig();
  // 一拍内来回走的快速分解（110ms/音，超过扫弦步进阈值，不会并成一次扫弦）
  const zig = [60, 64, 67, 72, 76, 79, 76, 72, 67, 64];
  zig.forEach((m, i) => r.noteOn(i * 110, m, 96, 100));
  r.advance(5000);
  const c = r.events.closed;
  check('11b. 快速往复分解 C 识别为 C 且型态为分解', c.length === 1 && c[0].title === 'C' && (c[0].articulation ?? '').startsWith('arpeggio'), `${c.map((x) => `${x.title}:${x.articulation}`)}`);
}

/* ---------- 12. 单音旋律 C4 D4 E4 G4 E4 D4 C4 ---------- */
{
  const r = makeRig();
  [60, 62, 64, 67, 64, 62, 60].forEach((m, i) => r.noteOn(i * 300, m, 96, 250));
  r.advance(5000);
  check('12. 旋律不给出可猜和弦提示', !r.events.stable.some(isGuessable), JSON.stringify(r.events.stable.map((x) => x.title)));
  check('12. 旋律段落不定稿为确定和弦', r.events.closed.every((x) => x.kind !== 'chord' || x.unclear === true), JSON.stringify(r.events.closed.map((x) => `${x.title}:${x.unclear}`)));
}

/* ---------- 13. Riff 动机：C2 C3 Eb3 G3 反复两遍 ---------- */
{
  const r = makeRig();
  const motif = [36, 48, 51, 55];
  [0, 1].forEach((rep) => motif.forEach((m, i) => r.noteOn(rep * 640 + i * 140, m, 96, 130)));
  r.advance(5000);
  const c = r.events.closed;
  check('13. Riff 识别为 Cm', c.length >= 1 && c[0].title === 'Cm', JSON.stringify(c.map((x) => x.title)));
  check('13. 型态为 riff', c.some((x) => x.articulation === 'riff'), JSON.stringify(c.map((x) => x.articulation)));
}

/* ---------- 14. 单音长按 / 同时两音（音程） ---------- */
{
  const r = makeRig();
  r.noteOn(0, 60, 96, 600);
  r.advance(4000);
  check('14. 单音 → kind note', r.events.closed[0]?.kind === 'note', r.events.closed[0]?.kind);
  r.reset(5000);
  r.block(5000, [60, 64], 8, 400);
  r.advance(9000);
  check('14. 同一瞬间两音 → kind interval', r.events.closed[0]?.kind === 'interval', r.events.closed[0]?.kind);
}

/* ---------- 15. 档位映射：猜到的和弦 → 训练档（「按同档位练」的入口依据） ---------- */
{
  const cases = [
    ['maj', 'beginner'],
    ['m', 'beginner'],
    ['sus4', 'beginner'], // 池子里仍在，只是自由弹奏的入口会把它推到中等（见下）
    ['maj7', 'intermediate'],
    ['m7', 'intermediate'],
    ['7', 'intermediate'],
    ['maj9', 'expert'],
    ['9', 'expert'],
    ['7b9', 'expert'],
    ['m7b5', 'intermediate'], // 半减归中等，只有 alt / 延伸类才是专家
  ];
  for (const [quality, want] of cases) {
    const got = tierOfQuality(quality);
    check(`15. ${quality} → ${want}`, got === want, String(got));
  }
  check('15. 未知品质没有档位', tierOfQuality('nope') === undefined);
  // 训练池必须真的含有它：否则点进去第一题会落空
  for (const [quality, tier] of cases) {
    check(`15. ${quality} 在该档池内`, DIFFICULTY_TIERS[tier].includes(quality));
  }
  // 入口档：挂留不进新手，其余照旧；且落点档位必须真的装得下它
  const entries = [
    ['maj', 'beginner'],
    ['m', 'beginner'],
    ['dim', 'beginner'],
    ['sus2', 'intermediate'],
    ['sus4', 'intermediate'],
    ['7sus4', 'expert'],
    ['maj7', 'intermediate'],
    ['9', 'expert'],
    ['7alt', 'expert'],
  ];
  for (const [quality, want] of entries) {
    const got = entryTierForQuality(quality);
    check(`15. 入口 ${quality} → ${want}`, got === want, String(got));
    check(`15. 入口 ${quality} 在该档池内`, DIFFICULTY_TIERS[want].includes(quality));
  }
  check('15. 入口未知品质没有档位', entryTierForQuality('nope') === undefined);
}

/* ---------- 16. 慢速上行分解：同一和弦不被拆成「低音 + 上部和弦」 ---------- */
for (const step of [250, 300, 350]) {
  const r = makeRig();
  // Fmaj9 默认排列 F2 C3 A3 C4 E4 G4，从低到高一个一个键慢慢铺开
  [41, 48, 57, 60, 64, 67].forEach((m, i) => r.noteOn(i * step, m, 96, step - 30));
  r.advance(6000);
  const c = r.events.closed;
  check(`16. Fmaj9 慢速分解 ${step}ms/音 → 单段 Fmaj9`,
    c.length === 1 && c[0].title === 'Fmaj9' && c[0].articulation === 'arpeggio-up',
    JSON.stringify(c.map((x) => `${x.title}:${x.articulation}`)));
}
{
  const r = makeRig();
  [48, 52, 55, 59].forEach((m, i) => r.noteOn(i * 250, m, 96, 220));
  r.advance(6000);
  check('16. Cmaj7 慢速分解不拆成 C + Em', r.events.closed.length === 1 && r.events.closed[0].title === 'Cmaj7',
    JSON.stringify(r.events.closed.map((x) => x.title)));
}

/* ---------- 17. 阈值自检：常量没有被误改 ---------- */
check('17. SAME_ATTACK_MS = 45', FREE_DETECT.SAME_ATTACK_MS === 45);
check('17. STABLE_HINT_MS = 280', FREE_DETECT.STABLE_HINT_MS === 280);
check('17. SILENCE_MS = 520', FREE_DETECT.SILENCE_MS === 520);
check('17. 新手窗口 900ms', WINDOW_PROFILES.beginner.stableHintMs === 900 && WINDOW_PROFILES.beginner.silenceMs === 900);
check('17. 标准窗口沿用默认', WINDOW_PROFILES.standard.stableHintMs === 280 && WINDOW_PROFILES.standard.silenceMs === 520);

/* ---------- 18. 新手档宽容节奏窗口：前后两音间隔容许到 900ms ---------- */
for (const step of [600, 800]) {
  const r = makeRig('beginner');
  [41, 48, 57, 60, 64, 67].forEach((m, i) => r.noteOn(i * step, m, 96, step - 30));
  r.advance(6000);
  const c = r.events.closed;
  check(`18. 新手档 Fmaj9 ${step}ms/音仍为单段 Fmaj9`,
    c.length === 1 && c[0].title === 'Fmaj9' && c[0].articulation === 'arpeggio-up',
    JSON.stringify(c.map((x) => `${x.title}:${x.articulation}`)));
  check(`18. 新手档 Fmaj9 ${step}ms/音先给稳定提示再定稿`,
    r.events.stable.some((s) => !s.closed && s.title === 'Fmaj9'));
}
{
  const r = makeRig('beginner');
  [53, 57, 60, 64, 67].forEach((m, i) => r.noteOn(i * 200, m, 96, 190));
  const end = 4 * 200 + 190;
  r.advance(end + 500);
  check('18. 新手档停手 500ms 不急着出猜和弦提示', r.events.stable.length === 0);
  r.advance(end + 950);
  check('18. 新手档停手 900ms 才出 Fmaj9 提示', r.events.stable.some((s) => s.title === 'Fmaj9'));
}
{
  const r = makeRig('beginner');
  [48, 52, 55, 43, 47, 50].forEach((m, i) => r.noteOn(i * 200 + (i >= 3 ? 700 : 0), m, 96, 190));
  r.advance(6000);
  const titles = r.events.closed.map((x) => x.title);
  check('18. 新手档隔 700ms 换和弦仍能分段 C → G', JSON.stringify(titles) === JSON.stringify(['C', 'G']), JSON.stringify(titles));
}
{
  const r = makeRig('standard');
  [41, 48, 57, 60, 64, 67].forEach((m, i) => r.noteOn(i * 600, m, 96, 570));
  r.advance(6000);
  check('18. 中等/专家档仍按 520ms 硬边界拆开', r.events.closed.length > 1, String(r.events.closed.length));
}

/* ---------- 19. 同一组音四种演奏方式收敛到同一个和弦 ---------- */
// 截图里的 7 个音 F3 A3 C4 E4 G4 A4 C5：柱式 / 一指禅 / 踏板连奏 / 低音短按
const SEVEN = [53, 57, 60, 64, 67, 69, 72];
{
  const r = makeRig('beginner');
  r.play(SEVEN.map((m, i) => [m, i * 8, 2000]));
  check('19. 柱式 → Fmaj9', r.events.closed.length === 1 && r.events.closed[0].title === 'Fmaj9',
    JSON.stringify(r.events.closed.map((x) => x.title)));
}
{
  const r = makeRig('beginner');
  r.play(SEVEN.map((m, i) => [m, i * 300, 280]));
  check('19. 一指禅 300ms/音 → Fmaj9', r.events.closed.length === 1 && r.events.closed[0].title === 'Fmaj9',
    JSON.stringify(r.events.closed.map((x) => x.title)));
}
{
  const r = makeRig('beginner');
  r.play(SEVEN.map((m, i) => [m, i * 1000, 400]), true);
  check('19. 踏板 1000ms/音连奏 → Fmaj9', r.events.closed.length === 1 && r.events.closed[0].title === 'Fmaj9',
    JSON.stringify(r.events.closed.map((x) => x.title)));
}
{
  const r = makeRig('beginner');
  r.play(SEVEN.map((m, i) => [m, i * 8, i === 0 ? 100 : 2000]));
  check('19. 低音短按 100ms 不再抹掉 F → Fmaj9', r.events.closed.length === 1 && r.events.closed[0].title === 'Fmaj9',
    JSON.stringify(r.events.closed.map((x) => x.title)));
}
{
  const r = makeRig('standard');
  // 间隔 1000ms > 标准 520ms 窗口，但相邻音发声重叠 200ms，靠 sustain 桥接归为同段
  r.play(SEVEN.map((m, i) => [m, i * 1000, 1200]));
  check('19. 标准档间隔 1000ms 但 sustain 重叠 → 单段 Fmaj9',
    r.events.closed.length === 1 && r.events.closed[0].title === 'Fmaj9',
    JSON.stringify(r.events.closed.map((x) => x.title)));
}
{
  const r = makeRig('beginner');
  r.play([
    [48, 0, 1500], [52, 100, 1400], [55, 200, 1300],
    [43, 700, 1500], [47, 800, 1400], [50, 900, 1300],
  ], true);
  const titles = r.events.closed.map((x) => x.title);
  check('19. 踏板延音下低音回落仍拆成 C → G', JSON.stringify(titles) === JSON.stringify(['C', 'G']), JSON.stringify(titles));
}

/* ---------- 20. 最近 attack 兜底与新手提示前置 ---------- */
{
  const r = makeRig('standard');
  r.play(SEVEN.map((m, i) => [m, i * 600, 100]));
  const s = r.events.stable;
  check('20. 标准档 600ms/音纯断奏靠最近 attack 兜底出 Fmaj9 且仅一次',
    s.length === 1 && s[0].title === 'Fmaj9' && s[0].confidence <= 0.56,
    JSON.stringify(s.map((x) => `${x.title}:${x.confidence?.toFixed(2)}`)));
}
{
  const r = makeRig('beginner');
  r.play([[53, 0, 100], [57, 600, 100]]);
  check('20. 新手档两音后停手不猜半截和弦', r.events.stable.length === 0,
    JSON.stringify(r.events.stable.map((x) => x.title)));
}
{
  const r = makeRig('standard');
  r.play([60, 62, 64, 67, 64, 62, 60].map((m, i) => [m, i * 600, 100]));
  check('20. 慢速断奏音阶不被兜底误猜成和弦', r.events.stable.length === 0,
    JSON.stringify(r.events.stable.map((x) => x.title)));
}

/* ---------- 21. 中途错音回正：错音不污染和弦结果 ---------- */
{
  // 分解 Cmaj7 中途误触 F3，随后继续弹对 G3 B3
  const r = makeRig('standard');
  [48, 52, 53, 55, 59].forEach((m, i) => r.noteOn(i * 160, m, 96, 140));
  r.advance(4000);
  const c = r.events.closed;
  check('21. Cmaj7 分解中途误触 F → 仍识为 Cmaj7', c.length === 1 && c[0].title === 'Cmaj7', JSON.stringify(c.map((x) => x.title)));
  check('21. 错音不进入识别音名 / 型态', c[0]?.notes?.join(' ') === 'C3 E3 G3 B3' && c[0]?.articulation === 'arpeggio-up',
    `${c[0]?.notes?.join(' ')} / ${c[0]?.articulation}`);
}
{
  // 三和弦分解 C E G 中误触 F 再弹 G
  const r = makeRig('standard');
  [48, 52, 53, 55].forEach((m, i) => r.noteOn(i * 160, m, 96, 140));
  r.advance(4000);
  const c = r.events.closed;
  check('21. C 分解 C E F G → 还原为 C', c.length === 1 && c[0].title === 'C', JSON.stringify(c.map((x) => x.title)));
}
{
  // 柱式 C 误触 F，随后重新弹对整组 C；不应留下 Cadd11 段落
  const r = makeRig('standard');
  r.block(0, [48, 52, 55]);
  r.noteOn(500, 53, 90, 120);
  r.block(800, [48, 52, 55]);
  r.advance(4000);
  const titles = r.events.closed.map((x) => x.title);
  check('21. 柱式错音后重弹对整组 → 只定稿 C', JSON.stringify(titles) === JSON.stringify(['C']), JSON.stringify(titles));
}
{
  // 认真弹出的 Fmaj9 仍须完整保留九音，不被当成错音降成 Fmaj7
  const r = makeRig('beginner');
  const SEVEN = [53, 57, 60, 64, 67, 69, 72];
  r.play(SEVEN.map((m, i) => [m, i * 300, 280]));
  check('21. Fmaj9 分解不因纠错规则降成 Fmaj7', r.events.closed[0]?.title === 'Fmaj9',
    JSON.stringify(r.events.closed.map((x) => x.title)));
}

console.log(bad === 0 ? '\n[OK] 自由弹奏识别回归测试全部通过' : `\n[FAIL] 共 ${bad} 条未通过`);
process.exit(bad === 0 ? 0 : 1);