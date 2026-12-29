/**
 * 本地电钢采样生成脚本（方案 B：Tone.Sampler 轻量采样）
 * 生成 public/samples/ep/ 下的 C3.wav / G3.wav / C4.wav / G4.wav / C5.wav
 * 合成简易电钢（Rhodes 风格）泛音衰减波形，总体积 < 500KB，完全离线可用。
 * 运行：npm run gen:samples
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(__dirname, '..', 'public', 'samples', 'ep');

const SR = 44100;
const DUR = 1.1; // 秒
const NOTES = [
  { name: 'C3', freq: 130.81 },
  { name: 'G3', freq: 196.0 },
  { name: 'C4', freq: 261.63 },
  { name: 'G4', freq: 393.88 },
  { name: 'C5', freq: 523.25 },
];

// 泛音表：[倍频, 初始幅度, 衰减系数]
const HARMONICS = [
  [1, 1.0, 3.2],
  [2, 0.45, 4.5],
  [3, 0.18, 6.0],
  [4, 0.08, 7.5],
];

function synth(freq) {
  const n = Math.floor(SR * DUR);
  const buf = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let s = 0;
    for (const [mult, amp, decay] of HARMONICS) {
      s += amp * Math.exp(-decay * t) * Math.sin(2 * Math.PI * freq * mult * t);
    }
    // 电钢特有的轻微铃音泛音（快速衰减高频）
    s += 0.12 * Math.exp(-28 * t) * Math.sin(2 * Math.PI * freq * 6.02 * t);
    // 攻击瞬态包络（8ms 起音，防止爆音）
    const attack = Math.min(1, t / 0.008);
    // 极轻微颤音模拟琴体共振
    const trem = 1 + 0.06 * Math.sin(2 * Math.PI * 4.6 * t) * Math.exp(-1.5 * t);
    buf[i] = s * attack * trem;
  }
  // 归一化到 0.82 峰值
  let peak = 0;
  for (const v of buf) peak = Math.max(peak, Math.abs(v));
  const g = peak > 0 ? 0.82 / peak : 1;
  const pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    pcm[i] = Math.max(-32768, Math.min(32767, Math.round(buf[i] * g * 32767)));
  }
  return pcm;
}

function writeWav(pcm) {
  const n = pcm.length;
  const dataSize = n * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const str = (off, s) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  str(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, SR, true);
  view.setUint32(28, SR * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  str(36, 'data');
  view.setUint32(40, dataSize, true);
  for (let i = 0; i < n; i++) view.setInt16(44 + i * 2, pcm[i], true);
  return Buffer.from(buffer);
}

mkdirSync(OUT_DIR, { recursive: true });
let total = 0;
for (const note of NOTES) {
  const wav = writeWav(synth(note.freq));
  const file = join(OUT_DIR, `${note.name}.wav`);
  writeFileSync(file, wav);
  total += wav.length;
  console.log(`已生成 ${file}（${(wav.length / 1024).toFixed(1)} KB）`);
}
console.log(`采样总大小：${(total / 1024).toFixed(1)} KB`);
