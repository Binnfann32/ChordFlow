/**
 * 和弦检测性能与一致性基线（Node 侧离线跑，不进浏览器）。
 *
 * 覆盖三条路径：
 *   1) scoreEvidence：自由弹奏每个 tick 都会调用的打分内核；
 *   2) FreeDetector：模拟 30 个柱式和弦、每个按住 600ms、100ms tick；
 *   3) convertSegmentToProgression：32 小节 MIDI 转和弦进行。
 * 同时输出结果指纹（sha256），改算法前后指纹必须一致。
 *
 * 运行：npm run bench:detect（或 node scripts/run-bench-detect.mjs）
 */
import { createHash } from 'node:crypto';
import { scoreEvidence, detectPlayed } from '../src/chordDetect.ts';
import { FreeDetector } from '../src/freeDetect.ts';
import { convertSegmentToProgression } from '../src/midiToProgression.ts';

const hash = createHash('sha256');
const feed = (v) => hash.update(typeof v === 'string' ? v : JSON.stringify(v));

/* 1) scoreEvidence */
const ev4 = [
  { pc: 0, weight: 1, lowestMidi: 60 },
  { pc: 4, weight: 1, lowestMidi: 64 },
  { pc: 7, weight: 1, lowestMidi: 67 },
  { pc: 11, weight: 1, lowestMidi: 71 },
];
const N = 3000;
for (let i = 0; i < 300; i++) scoreEvidence(ev4, {});
let t = performance.now();
for (let i = 0; i < N; i++) scoreEvidence(ev4, {});
const scoreMs = (performance.now() - t) / N;

/* 2) FreeDetector：30 个柱式和弦 */
const prog = [
  [60, 64, 67, 71],
  [57, 60, 64, 67],
  [62, 65, 69, 72],
  [55, 59, 62, 65],
  [60, 64, 67, 72],
];
const events = { stable: [], closed: [] };
const det = new FreeDetector({
  onStable: (a) => events.stable.push(a),
  onClosed: (a) => events.closed.push(a),
});
let now = 0;
const tickMs = [];
t = performance.now();
for (let k = 0; k < 30; k++) {
  const ch = prog[k % prog.length];
  for (const m of ch) det.noteOn(m, 90, now);
  for (let s = 0; s < 6; s++) {
    now += 100;
    const a = performance.now();
    det.tick(now);
    tickMs.push(performance.now() - a);
  }
  for (const m of ch) det.noteOff(m, now);
  now += 300;
  det.tick(now);
}
const freeMs = performance.now() - t;
tickMs.sort((a, b) => a - b);
const q = (p) => +tickMs[Math.floor(tickMs.length * p)].toFixed(3);

/* 3) MIDI → 和弦进行：32 小节 */
const notes = [];
for (let bar = 0; bar < 32; bar++) {
  for (let beat = 0; beat < 4; beat++) {
    for (const m of prog[bar % prog.length]) {
      notes.push({ midi: m, startBeat: bar * 4 + beat, durationBeats: 0.9, trackIndex: 0 });
    }
  }
}
t = performance.now();
const res = convertSegmentToProgression(notes, 0, 128, {});
const midiMs = performance.now() - t;

/* 指纹：所有品质 × 12 根音的完整和弦识别结果 + 上面三条路径的产出 */
for (let root = 0; root < 12; root++) {
  for (const pcs of [
    [0, 4, 7],
    [0, 3, 7],
    [0, 4, 7, 10],
    [0, 4, 7, 11],
    [0, 3, 7, 10],
    [0, 4, 7, 10, 14],
    [0, 3, 6, 10],
    [0, 5, 7, 10],
  ]) {
    const d = detectPlayed(pcs.map((p) => 60 + root + p));
    feed(d ? { title: d.title, subtitle: d.subtitle, notes: d.notes, confidence: d.confidence, alts: d.alternates } : null);
  }
}
const sc = scoreEvidence(ev4, {});
feed(sc.candidates.slice(0, 40).map((c) => [c.rootPc, c.quality, +c.total.toFixed(9), +c.confidence.toFixed(9), c.symbol]));
feed(events.stable.map((e) => [e.detection?.title, e.detection?.quality, e.detection?.rootPc]));
feed(events.closed.map((e) => [e.detection?.title, e.detection?.quality]));
feed(res.progression?.chords?.map((c) => [c.symbol, c.startBeat]));

console.log(JSON.stringify({
  scorePerCallMs: +scoreMs.toFixed(3),
  freeTotalMs: +freeMs.toFixed(1),
  freePerChordMs: +(freeMs / 30).toFixed(2),
  tickP50: q(0.5),
  tickP90: q(0.9),
  tickMax: tickMs[tickMs.length - 1],
  midiConvertMs: +midiMs.toFixed(1),
  chordsBuilt: res.progression?.chords?.length,
  eventsStable: events.stable.length,
  eventsClosed: events.closed.length,
  fingerprint: hash.digest('hex').slice(0, 16),
}, null, 1));