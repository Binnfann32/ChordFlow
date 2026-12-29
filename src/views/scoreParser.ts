/**
 * 学谱视图的谱例数据模型与 MusicXML 轻量解析器。
 *
 * 只解析 L1 单音识谱所需的字段：音高（step/alter/octave）、时值（type）、
 * 拍号、调号、谱号。忽略多声部、装饰音、连音、歌词等进阶记谱元素——
 * 这些属于 L2/L3 范围，当前视图不判定也不渲染。
 * 解析使用浏览器原生 DOMParser，不引入额外依赖。
 *
 * 报错文案会原样进「导入失败」的提示，统一走 i18n。
 */
import { t, tr } from '../i18n';

export type NoteDuration = 'w' | 'h' | 'q' | '8' | '16';

export interface ScoreNote {
  /** MIDI 音高，休止符为 null */
  midi: number | null;
  /** VexFlow 时值代码 */
  duration: NoteDuration;
  /** 音名 C/D/E/F/G/A/B，休止符为 'R' */
  step: string;
  /** 升降：−1 降、0 自然、+1 升 */
  alter: number;
  /** 八度 */
  octave: number;
  /** 是否休止符（渲染但跳过判定） */
  rest: boolean;
}

export interface ScoreExercise {
  id: string;
  title: string;
  /** VexFlow 谱号：'treble' | 'bass' */
  clef: 'treble' | 'bass';
  /** 调号升降数（fifths），如 0=C、1=G、−1=F */
  fifths: number;
  /** 拍号 [beats, beatType]，如 [4,4] */
  time: [number, number];
  bpm: number;
  notes: ScoreNote[];
}

const STEP_TO_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** 时值 → 以四分音符为 1 的拍数（L2 时值判定用） */
export const DURATION_BEATS: Record<NoteDuration, number> = {
  w: 4,
  h: 2,
  q: 1,
  '8': 0.5,
  '16': 0.25,
};

/** 时值的中文/英文可读名（反馈文案用） */
export const DURATION_LABEL: Record<NoteDuration, [string, string]> = {
  w: ['全音符', 'whole'],
  h: ['二分音符', 'half'],
  q: ['四分音符', 'quarter'],
  '8': ['八分音符', 'eighth'],
  '16': ['十六分音符', 'sixteenth'],
};

/** 按 BPM 把音符时值换算成毫秒（beatType=4 时一拍=一个四分音符） */
export function durationMs(duration: NoteDuration, bpm: number, beatType = 4): number {
  const quarterMs = 60000 / bpm;
  const quarterBeats = DURATION_BEATS[duration] * (4 / beatType);
  return quarterMs * quarterBeats;
}

/** 把音名 + 升降 + 八度换算成 MIDI 音高 */
function toMidi(step: string, alter: number, octave: number): number {
  const pc = STEP_TO_PC[step.toUpperCase()];
  if (pc === undefined || !Number.isFinite(octave)) return NaN;
  return (octave + 1) * 12 + pc + alter;
}

/** MusicXML <type> → VexFlow 时值代码 */
function durationCode(type: string | null): NoteDuration {
  switch (type) {
    case 'whole': return 'w';
    case 'half': return 'h';
    case 'eighth': return '8';
    case '16th': return '16';
    case 'quarter':
    default: return 'q';
  }
}

/**
 * 解析 MusicXML 字符串，生成谱例。
 * 失败时抛出带用户可读原因的 Error。
 */
export function parseMusicXML(xml: string): ScoreExercise {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error(t('score.malformed-xml'));
  const root = doc.querySelector('score-partwise') ?? doc.querySelector('score-timewise');
  if (!root) throw new Error(t('score.valid-musicxml-file-missing'));

  // 全局属性：只取第一个 part 的第一个 measure（单谱表练习）
  const firstMeasure = root.querySelector('part measure');
  if (!firstMeasure) throw new Error(t('score.score-is-empty'));
  const attr = firstMeasure.querySelector('attributes');
  const fifths = Number(attr?.querySelector('key fifths')?.textContent ?? 0) || 0;
  const beats = Number(attr?.querySelector('time beats')?.textContent ?? 4) || 4;
  const beatType = Number(attr?.querySelector('time beat-type')?.textContent ?? 4) || 4;
  const sign = attr?.querySelector('clef sign')?.textContent ?? 'G';
  const clef: 'treble' | 'bass' = sign === 'F' ? 'bass' : 'treble';

  const notes: ScoreNote[] = [];
  // 只扫描第一个 part 的 note（跳过 chord 音：L1 只练单音旋律）
  const firstPart = root.querySelector('part');
  const noteEls = firstPart ? Array.from(firstPart.querySelectorAll('measure note')) : [];
  for (const noteEl of noteEls) {
    if (noteEl.querySelector('chord')) continue;
    const rest = !!noteEl.querySelector('rest');
    const pitch = noteEl.querySelector('pitch');
    const step = pitch?.querySelector('step')?.textContent?.trim().toUpperCase() ?? 'R';
    const alter = Number(pitch?.querySelector('alter')?.textContent ?? 0) || 0;
    const octave = Number(pitch?.querySelector('octave')?.textContent ?? 4) || 4;
    const midi = rest ? null : toMidi(step, alter, octave);
    if (!rest && !Number.isFinite(midi)) continue;
    notes.push({
      midi,
      duration: durationCode(noteEl.querySelector('type')?.textContent?.trim() ?? null),
      step,
      alter,
      octave,
      rest,
    });
  }
  if (notes.filter((n) => !n.rest).length === 0) throw new Error(t('score.score-has-no-playable'));

  const title =
    root.querySelector('work work-title')?.textContent?.trim() ||
    root.querySelector('movement-title')?.textContent?.trim() ||
    t('score.imported-score');

  return {
    id: `imported-${Date.now()}`,
    title,
    clef,
    fifths,
    time: [beats, beatType],
    bpm: 80,
    notes,
  };
}

/**
 * 内置练习曲：精选两首，构成清晰的两级难度梯度。
 * ① 全曲仅 C/D/E 三音，训练重心全放在时值（四分 vs 二分）；
 * ② 带时值的一指禅版《欢乐颂》：旋律限制在 C4~G4，单指可弹，四分 + 二分组合。
 * 界面只显示「示例1 / 示例2」简称，更多谱号/调号范例通过曲谱（xml）导入承担。
 */
export const BUILTIN_SCORES: ScoreExercise[] = [
  {
    id: 'example1',
    title: '示例1',
    clef: 'treble',
    fifths: 0,
    time: [4, 4],
    bpm: 72,
    notes: [
      { midi: 60, duration: 'q', step: 'C', alter: 0, octave: 4, rest: false },
      { midi: 60, duration: 'q', step: 'C', alter: 0, octave: 4, rest: false },
      { midi: 62, duration: 'h', step: 'D', alter: 0, octave: 4, rest: false },
      { midi: 64, duration: 'q', step: 'E', alter: 0, octave: 4, rest: false },
      { midi: 64, duration: 'q', step: 'E', alter: 0, octave: 4, rest: false },
      { midi: 62, duration: 'h', step: 'D', alter: 0, octave: 4, rest: false },
    ],
  },
  {
    id: 'example2',
    title: '示例2',
    clef: 'treble',
    fifths: 0,
    time: [4, 4],
    bpm: 76,
    notes: [
      // 欢乐颂前两个乐句（共 30 音）：E E F G | G F E D | C C D E | E(二分) D D
      { midi: 64, duration: 'q', step: 'E', alter: 0, octave: 4, rest: false },
      { midi: 64, duration: 'q', step: 'E', alter: 0, octave: 4, rest: false },
      { midi: 65, duration: 'q', step: 'F', alter: 0, octave: 4, rest: false },
      { midi: 67, duration: 'q', step: 'G', alter: 0, octave: 4, rest: false },
      { midi: 67, duration: 'q', step: 'G', alter: 0, octave: 4, rest: false },
      { midi: 65, duration: 'q', step: 'F', alter: 0, octave: 4, rest: false },
      { midi: 64, duration: 'q', step: 'E', alter: 0, octave: 4, rest: false },
      { midi: 62, duration: 'q', step: 'D', alter: 0, octave: 4, rest: false },
      { midi: 60, duration: 'q', step: 'C', alter: 0, octave: 4, rest: false },
      { midi: 60, duration: 'q', step: 'C', alter: 0, octave: 4, rest: false },
      { midi: 62, duration: 'q', step: 'D', alter: 0, octave: 4, rest: false },
      { midi: 64, duration: 'q', step: 'E', alter: 0, octave: 4, rest: false },
      { midi: 64, duration: 'h', step: 'E', alter: 0, octave: 4, rest: false },
      { midi: 62, duration: 'q', step: 'D', alter: 0, octave: 4, rest: false },
      { midi: 62, duration: 'h', step: 'D', alter: 0, octave: 4, rest: false },
      // 第二乐句：E E F G | G F E D | C C D E | D(二分) C C
      { midi: 64, duration: 'q', step: 'E', alter: 0, octave: 4, rest: false },
      { midi: 64, duration: 'q', step: 'E', alter: 0, octave: 4, rest: false },
      { midi: 65, duration: 'q', step: 'F', alter: 0, octave: 4, rest: false },
      { midi: 67, duration: 'q', step: 'G', alter: 0, octave: 4, rest: false },
      { midi: 67, duration: 'q', step: 'G', alter: 0, octave: 4, rest: false },
      { midi: 65, duration: 'q', step: 'F', alter: 0, octave: 4, rest: false },
      { midi: 64, duration: 'q', step: 'E', alter: 0, octave: 4, rest: false },
      { midi: 62, duration: 'q', step: 'D', alter: 0, octave: 4, rest: false },
      { midi: 60, duration: 'q', step: 'C', alter: 0, octave: 4, rest: false },
      { midi: 60, duration: 'q', step: 'C', alter: 0, octave: 4, rest: false },
      { midi: 62, duration: 'q', step: 'D', alter: 0, octave: 4, rest: false },
      { midi: 64, duration: 'q', step: 'E', alter: 0, octave: 4, rest: false },
      { midi: 62, duration: 'h', step: 'D', alter: 0, octave: 4, rest: false },
      { midi: 60, duration: 'q', step: 'C', alter: 0, octave: 4, rest: false },
      { midi: 60, duration: 'h', step: 'C', alter: 0, octave: 4, rest: false },
    ],
  },
];
