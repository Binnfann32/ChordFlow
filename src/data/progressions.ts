/**
 * 63 套内置和弦进行（五种风格）与 10 套隐藏进行（默认 C 大调 / A 小调基准）。
 * 数据结构与 PRD 2.2 Progression Schema 严格一致。
 *
 * 命名规范（生成/审查本文件时必须遵守）：
 * - 斜杠和弦直接在 symbol 中体现，如 G/B、Cmaj7/E；bass 字段同步填写。
 * - roman 使用规范的古典/流行罗马数字分析，如 V6、V6/5、V4/2、ii7b5、bVII13。
 * - 严禁把转位写成不存在的副属功能标记，如 V/vii、V7/vii、V7/IV。
 * - symbol 必须与 root + quality + bass 实际发音一致，roman 只负责分析说明。
 */
import type { ChordSpec } from '../voicing';
import { nameToPc } from '../theory';
import { DEFAULT_METER, DEFAULT_RHYTHM } from '../rhythm';
import type { Meter, RhythmPattern } from '../rhythm';
import {
  inferChordLevel,
  MOOD_DYNAMICS,
  type ChordDynamics,
  type DynamicsContour,
  type DynamicsLevel,
  type DynamicsMood,
  type ProgressionDynamics,
} from '../dynamics';

export type Category = 'rnb' | 'cls' | 'pop' | 'clx' | 'jpp' | 'nsx' | 'custom';

export interface Progression {
  id: string;
  category: Category;
  name: string;
  description: string;
  defaultBpm: number;
  chords: ChordSpec[];
  /** 显式调性中心（音名）；内置进行由曲库表给出，优先于首和弦猜测 */
  tonic?: string;
  /** 显式调式；与 tonic 一起供调性筛选使用 */
  mode?: 'major' | 'minor';
  /** 整条进行的力度 / 情感标注；内置曲库由装配层自动生成 */
  dynamics?: ProgressionDynamics;
}

type ProgressionSeed = Omit<Progression, 'tonic' | 'mode'> & {
  tonic?: string;
  mode?: 'major' | 'minor';
};

const c = (
  symbol: string,
  roman: string,
  root: string,
  quality: string,
  beats = 4,
  bass?: string,
  meter: Meter = DEFAULT_METER,
  rhythm: RhythmPattern = DEFAULT_RHYTHM
): ChordSpec => ({
  symbol,
  roman,
  root,
  quality,
  meter: { ...meter },
  beats,
  rhythm,
  ...(bass ? { bass } : {}),
});

/** J-Pop 专用构造：把节奏型前置，便于逐和弦设计离调情绪点 */
const jp = (
  symbol: string,
  roman: string,
  root: string,
  quality: string,
  rhythm: RhythmPattern,
  beats = 4,
  bass?: string,
  meter: Meter = DEFAULT_METER
): ChordSpec => c(symbol, roman, root, quality, beats, bass, meter, rhythm);

export const CATEGORY_LABELS: Record<Category, string> = {
  rnb: 'R&B / Neo-Soul',
  cls: '经典爵士与灵魂乐',
  pop: '现代流行 Pop',
  clx: '古典和声进行',
  jpp: '复杂华丽 J-Pop',
  nsx: '✦ 当代 R&B 究极包',
  custom: '我的自定义',
};

/**
 * 内置进行的真实调性中心。首和弦经常是 IV / ii / bVII，不能据此推断主音；
 * 此表是筛选与教学标注的唯一依据，新增进行必须在此登记。
 */
const PROGRESSION_KEYS: Record<string, { tonic: string; mode: 'major' | 'minor' }> = (() => {
  const map: Record<string, { tonic: string; mode: 'major' | 'minor' }> = {};
  const range = (prefix: string, from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => `${prefix}_${String(from + i).padStart(2, '0')}`);
  const assign = (ids: string[], tonic: string, mode: 'major' | 'minor') => {
    for (const id of ids) map[id] = { tonic, mode };
  };
  assign(range('rnb', 1, 26), 'C', 'major');
  assign(['rnb_07', 'rnb_14', 'rnb_17', 'rnb_19'], 'C', 'minor');
  assign(range('cls', 1, 7), 'C', 'major');
  assign(['cls_03'], 'C', 'minor');
  assign(range('pop', 1, 7), 'C', 'major');
  assign(range('clx', 1, 7), 'C', 'major');
  assign(['clx_02', 'clx_03', 'clx_05'], 'A', 'minor');
  assign(['clx_06'], 'C', 'minor');
  assign(range('jpp', 1, 16), 'C', 'major');
  assign(range('nsx', 1, 10), 'C', 'major');
  assign(['nsx_04', 'nsx_06', 'nsx_09'], 'C', 'minor');
  return map;
})();

const withKeys = (list: ProgressionSeed[]): Progression[] =>
  list.map((p) => {
    const key = PROGRESSION_KEYS[p.id] ?? { tonic: 'C', mode: 'major' as const };
    return { ...p, tonic: p.tonic ?? key.tonic, mode: p.mode ?? key.mode };
  });

/**
 * 调性筛选辅助：内置进行读取显式 tonic / mode；缺少字段的定制和弦进行才回退到
 * 首和弦 root/quality 猜测。不解析 roman（其中含中文注解与副属标记）。
 */
export function inferProgressionKey(p: Progression): { tonic: number; mode: 'major' | 'minor' } | null {
  // 统一收敛到 theory.ts 的 nameToPc：兼容 Cb/Fb/E#/B# 与 Db/Gb/G# 等异名根音，
  // 旧版内置的 12 音硬编码数组会漏筛 Db、Gb、G# 起头的定制和弦进行。
  let tonic = -1;
  if (p.tonic) {
    try { tonic = nameToPc(p.tonic); } catch { tonic = -1; }
    if (tonic < 0) return null;
  }
  const first = p.chords[0];
  let resolvedTonic = tonic;
  if (resolvedTonic < 0 && first?.root) {
    try { resolvedTonic = nameToPc(first.root); } catch { resolvedTonic = -1; }
  }
  if (resolvedTonic < 0) return null;
  const q = first?.quality || '';
  const fallbackMode: 'major' | 'minor' = q.startsWith('m') && !q.startsWith('maj') ? 'minor' : 'major';
  return { tonic: resolvedTonic, mode: p.mode ?? fallbackMode };
}

/** 判断进行是否符合调性筛选条件 */
export function matchesKeyFilter(
  p: Progression,
  tonic: number,
  mode: 'all' | 'major' | 'minor'
): boolean {
  if (tonic < 0 && mode === 'all') return true;
  const key = inferProgressionKey(p);
  if (!key) return false;
  if (tonic >= 0 && key.tonic !== tonic) return false;
  if (mode !== 'all' && key.mode !== mode) return false;
  return true;
}

const RNB: ProgressionSeed[] = [
  { id: 'rnb_01', category: 'rnb', name: '经典四度顺滑下行', description: 'IVmaj9 - iii7 - ii9 - Imaj9', defaultBpm: 68,
    chords: [c('Fmaj9', 'IVmaj9', 'F', 'maj9'), c('Em7', 'iii7', 'E', 'm7'), c('Dm9', 'ii9', 'D', 'm9'), c('Cmaj9', 'Imaj9', 'C', 'maj9')] },
  { id: 'rnb_02', category: 'rnb', name: '属七升九张力解决', description: 'Imaj9 - I7#9 - IVmaj9 - iv6', defaultBpm: 65,
    chords: [c('Cmaj9', 'Imaj9', 'C', 'maj9'), c('C7#9', 'I7#9', 'C', '7#9'), c('Fmaj9', 'IVmaj9', 'F', 'maj9'), c('Fm6', 'iv6', 'F', 'm6')] },
  { id: 'rnb_03', category: 'rnb', name: '慵懒小调循环', description: 'vi9 - V13 - IVmaj9 - iii7', defaultBpm: 72,
    chords: [c('Am9', 'vi9', 'A', 'm9'), c('G13', 'V13', 'G', '13'), c('Fmaj9', 'IVmaj9', 'F', 'maj9'), c('Em7', 'iii7', 'E', 'm7')] },
  { id: 'rnb_04', category: 'rnb', name: '替代属和弦半音阶', description: 'ii9 - bII13 - Imaj9 - VI7alt', defaultBpm: 66,
    chords: [c('Dm9', 'ii9', 'D', 'm9'), c('Db13', 'bII13', 'Db', '13'), c('Cmaj9', 'Imaj9', 'C', 'maj9'), c('A7alt', 'VI7alt', 'A', '7alt')] },
  { id: 'rnb_05', category: 'rnb', name: '悬浮十一和弦律动', description: 'IVmaj9 - V7sus4 - vi11 - V6（第一转位）', defaultBpm: 70,
    chords: [c('Fmaj9', 'IVmaj9', 'F', 'maj9'), c('G7sus4', 'V7sus4', 'G', '7sus4'), c('Am11', 'vi11', 'A', 'm11'), c('G/B', 'V6（第一转位）', 'G', 'maj', 4, 'B')] },
  { id: 'rnb_06', category: 'rnb', name: '深夜电钢漫步', description: 'iii7 - VI7#9 - ii9 - V13', defaultBpm: 64,
    chords: [c('Em7', 'iii7', 'E', 'm7'), c('A7#9', 'VI7#9', 'A', '7#9'), c('Dm9', 'ii9', 'D', 'm9'), c('G13', 'V13', 'G', '13')] },
  { id: 'rnb_07', category: 'rnb', name: '暗调布鲁斯转折', description: 'i9 - iv9 - bVIImaj9 - V7alt', defaultBpm: 68,
    chords: [c('Cm9', 'i9', 'C', 'm9'), c('Fm9', 'iv9', 'F', 'm9'), c('Bbmaj9', 'bVIImaj9', 'Bb', 'maj9'), c('G7alt', 'V7alt', 'G', '7alt')] },
  { id: 'rnb_08', category: 'rnb', name: '摩城阶梯上行', description: 'Imaj9 - ii9 - iii7 - IVmaj9', defaultBpm: 74,
    chords: [c('Cmaj9', 'Imaj9', 'C', 'maj9'), c('Dm9', 'ii9', 'D', 'm9'), c('Em7', 'iii7', 'E', 'm7'), c('Fmaj9', 'IVmaj9', 'F', 'maj9')] },
  { id: 'rnb_09', category: 'rnb', name: '借用降六级大九', description: 'Imaj9 - vi9 - bVImaj9 - V7sus4', defaultBpm: 66,
    chords: [c('Cmaj9', 'Imaj9', 'C', 'maj9'), c('Am9', 'vi9', 'A', 'm9'), c('Abmaj9', 'bVImaj9', 'Ab', 'maj9'), c('G7sus4', 'V7sus4', 'G', '7sus4')] },
  { id: 'rnb_10', category: 'rnb', name: '福音半音减七桥接', description: 'IVmaj9 - #IVdim7 - Imaj9 - VI7alt', defaultBpm: 64,
    chords: [c('Fmaj9', 'IVmaj9', 'F', 'maj9'), c('F#dim7', '#IVdim7', 'F#', 'dim7'), c('Cmaj9', 'Imaj9', 'C', 'maj9'), c('A7alt', 'VI7alt', 'A', '7alt')] },
  { id: 'rnb_11', category: 'rnb', name: '双小九平行漂移', description: 'vi9 - bvi9 - v9 - V13/IV - IVmaj9', defaultBpm: 68,
    chords: [c('Am9', 'vi9', 'A', 'm9'), c('Abm9', 'bvi9', 'Ab', 'm9'), c('Gm9', 'v9', 'G', 'm9'), c('C13', 'V13/IV', 'C', '13', 2), c('Fmaj9', 'IVmaj9', 'F', 'maj9', 2)] },
  { id: 'rnb_12', category: 'rnb', name: '现代卧室灵魂律动', description: 'IVmaj9 - III7alt - vi9 - V9/IV', defaultBpm: 75,
    chords: [c('Fmaj9', 'IVmaj9', 'F', 'maj9'), c('E7alt', 'III7alt', 'E', '7alt'), c('Am9', 'vi9', 'A', 'm9'), c('C9', 'V9/IV', 'C', '9')] },
  { id: 'rnb_13', category: 'rnb', name: '降三级色彩惊喜', description: 'ii9 - V13 - Imaj9 - bIIImaj9', defaultBpm: 70,
    chords: [c('Dm9', 'ii9', 'D', 'm9'), c('G13', 'V13', 'G', '13'), c('Cmaj9', 'Imaj9', 'C', 'maj9'), c('Ebmaj9', 'bIIImaj9', 'Eb', 'maj9')] },
  { id: 'rnb_14', category: 'rnb', name: '粘稠小十一摇摆', description: 'i11 - bVIImaj9 - bVImaj9 - V7#9', defaultBpm: 62,
    chords: [c('Cm11', 'i11', 'C', 'm11'), c('Bbmaj9', 'bVIImaj9', 'Bb', 'maj9'), c('Abmaj9', 'bVImaj9', 'Ab', 'maj9'), c('G7#9', 'V7#9', 'G', '7#9')] },
  { id: 'rnb_15', category: 'rnb', name: '属十三级联回转', description: 'iii7 - bIII13 - ii9 - bII13', defaultBpm: 66,
    chords: [c('Em7', 'iii7', 'E', 'm7'), c('Eb13', 'bIII13', 'Eb', '13'), c('Dm9', 'ii9', 'D', 'm9'), c('Db13', 'bII13', 'Db', '13')] },
  { id: 'rnb_16', category: 'rnb', name: '阳光福音四一进行', description: 'IVmaj9 - Imaj9 - ii9 - V7sus4', defaultBpm: 76,
    chords: [c('Fmaj9', 'IVmaj9', 'F', 'maj9'), c('Cmaj9', 'Imaj9', 'C', 'maj9'), c('Dm9', 'ii9', 'D', 'm9'), c('G7sus4', 'V7sus4', 'G', '7sus4')] },
  { id: 'rnb_17', category: 'rnb', name: '暗黑新灵魂乐循环', description: 'i9 - ii7b5 - V7alt - i11', defaultBpm: 65,
    chords: [c('Cm9', 'i9', 'C', 'm9'), c('Dm7b5', 'ii7b5', 'D', 'm7b5'), c('G7alt', 'V7alt', 'G', '7alt'), c('Cm11', 'i11', 'C', 'm11')] },
  { id: 'rnb_18', category: 'rnb', name: '悬置属和弦微光', description: 'Imaj9 - IV9 - iii7 - bIII9', defaultBpm: 71,
    chords: [c('Cmaj9', 'Imaj9', 'C', 'maj9'), c('F9', 'IV9', 'F', '9'), c('Em7', 'iii7', 'E', 'm7'), c('Eb9', 'bIII9', 'Eb', '9')] },
  { id: 'rnb_19', category: 'rnb', name: '午夜慢板小调对话', description: 'iv9 - bVIImaj9 - bIIImaj9 - ii7b5 - V7alt - i9', defaultBpm: 60,
    chords: [c('Fm9', 'iv9', 'F', 'm9'), c('Bbmaj9', 'bVIImaj9', 'Bb', 'maj9'), c('Ebmaj9', 'bIIImaj9', 'Eb', 'maj9', 2), c('Dm7b5', 'ii7b5', 'D', 'm7b5', 2), c('G7alt', 'V7alt', 'G', '7alt', 2), c('Cm9', 'i9', 'C', 'm9', 2)] },
  { id: 'rnb_20', category: 'rnb', name: '华丽七九收束进行', description: 'ii9 - V7sus4 - iii7 - VI7#9 - ii9 - V13 - Imaj9', defaultBpm: 68,
    chords: [c('Dm9', 'ii9', 'D', 'm9'), c('G7sus4', 'V7sus4', 'G', '7sus4'), c('Em7', 'iii7', 'E', 'm7'), c('A7#9', 'VI7#9', 'A', '7#9'), c('Dm9', 'ii9', 'D', 'm9'), c('G13', 'V13', 'G', '13'), c('Cmaj9', 'Imaj9', 'C', 'maj9', 8)] },
  // 当代 R&B / Neo-Soul 灵感：Kali Uchis 式迷幻灵魂、NewJeans《Hype Boy》式
  // ii–iii–vi 回旋与 V7/ii 回转、2020 年代 K-pop 的明亮悬浮感与切分低音线条。
  { id: 'rnb_21', category: 'rnb', name: '心跳妄想循环', description: 'ii9 - iii7 - vi9 - VI7（V7/ii）', defaultBpm: 98,
    chords: [c('Dm9', 'ii9', 'D', 'm9'), c('Em7', 'iii7', 'E', 'm7'), c('Am9', 'vi9', 'A', 'm9'), c('A7', 'VI7（V7/ii）', 'A', '7')] },
  { id: 'rnb_22', category: 'rnb', name: '霓虹夜色独白', description: 'bVII13 - Imaj9 - vi9 - ii11 - V7alt - Imaj9', defaultBpm: 68,
    // 拍数按小节重排：4+4+2+2+2+2=16，四个小节内无和弦跨小节。
    // 旧版 2+4+2+2+2+4 让第二个和弦横跨第 1/2 小节线。
    chords: [c('Bb13', 'bVII13（后门属七）', 'Bb', '13', 4), c('Cmaj9', 'Imaj9', 'C', 'maj9', 4), c('Am9', 'vi9', 'A', 'm9', 2), c('Dm11', 'ii11', 'D', 'm11', 2), c('G7alt', 'V7alt', 'G', '7alt', 2), c('Cmaj9', 'Imaj9', 'C', 'maj9', 2)] },
  { id: 'rnb_23', category: 'rnb', name: '新世代明亮脉冲', description: 'IVmaj7(#11) - V7sus4 - iii7 - vi9 - ii9 - V13 - Imaj9', defaultBpm: 88,
    chords: [c('Fmaj7(#11)', 'IVmaj7(#11)', 'F', 'maj7#11'), c('G7sus4', 'V7sus4', 'G', '7sus4'), c('Em7', 'iii7', 'E', 'm7'), c('Am9', 'vi9', 'A', 'm9'), c('Dm9', 'ii9', 'D', 'm9'), c('G13', 'V13', 'G', '13'), c('Cmaj9', 'Imaj9', 'C', 'maj9', 8)] },
  { id: 'rnb_24', category: 'rnb', name: '悬浮心跳切分', description: 'Iadd9 - V7sus4 - Imaj7 - vi9 - IVmaj9 - V7alt - ii9 - V7sus4', defaultBpm: 84,
    chords: [c('Cadd9', 'Iadd9', 'C', 'add9'), c('G7sus4', 'V7sus4', 'G', '7sus4'), c('Cmaj7', 'Imaj7（由 V7sus4 解决）', 'C', 'maj7'), c('Am9', 'vi9', 'A', 'm9'), c('Fmaj9', 'IVmaj9', 'F', 'maj9'), c('G7alt', 'V7alt', 'G', '7alt'), c('Dm9', 'ii9', 'D', 'm9'), c('G7sus4', 'V7sus4', 'G', '7sus4')] },
  { id: 'rnb_25', category: 'rnb', name: '低音滑行夜地铁', description: 'vi9 6/5（第一转位） - IVmaj9 - Imaj9 6/5（第一转位） - V13', defaultBpm: 74,
    chords: [c('Am9/C', 'vi9 6/5（第一转位）', 'A', 'm9', 4, 'C'), c('Fmaj9', 'IVmaj9', 'F', 'maj9'), c('Cmaj9/E', 'Imaj9 6/5（第一转位）', 'C', 'maj9', 4, 'E'), c('G13', 'V13', 'G', '13')] },
  { id: 'rnb_26', category: 'rnb', name: '半音下沉告别曲', description: 'iv6 - iii7 - ii9 - V7sus4 - I6/9 - V7/ii - ii9', defaultBpm: 62,
    chords: [c('Fm6', 'iv6（借用小调）', 'F', 'm6', 2), c('Em7', 'iii7', 'E', 'm7', 2), c('Dm9', 'ii9', 'D', 'm9', 2), c('G7sus4', 'V7sus4', 'G', '7sus4', 2), c('C6/9', 'I6/9', 'C', '6/9', 2), c('A7alt', 'V7/ii', 'A', '7alt', 2), c('Dm9', 'ii9', 'D', 'm9')] },
];

const CLS: ProgressionSeed[] = [
  { id: 'cls_01', category: 'cls', name: '黄金二五一进行', description: 'ii9 - V13 - Imaj9 - I6/9', defaultBpm: 76,
    chords: [c('Dm9', 'ii9', 'D', 'm9'), c('G13', 'V13', 'G', '13'), c('Cmaj9', 'Imaj9', 'C', 'maj9'), c('C6/9', 'I6/9', 'C', '6/9')] },
  { id: 'cls_02', category: 'cls', name: '一六二五标准循环', description: 'Imaj9 - VI7b13 - ii9 - V13', defaultBpm: 80,
    chords: [c('Cmaj9', 'Imaj9', 'C', 'maj9'), c('A7b13', 'VI7b13（V7b13/ii）', 'A', '7b13'), c('Dm9', 'ii9', 'D', 'm9'), c('G13', 'V13', 'G', '13')] },
  { id: 'cls_03', category: 'cls', name: '小调二五一解决', description: 'ii7b5 - V7b9 - i9 - bVI13', defaultBpm: 72,
    chords: [c('Dm7b5', 'ii7b5', 'D', 'm7b5'), c('G7b9', 'V7b9', 'G', '7b9'), c('Cm9', 'i9', 'C', 'm9'), c('Ab13', 'bVI13（小调回转）', 'Ab', '13')] },
  { id: 'cls_04', category: 'cls', name: '三六二五进阶进行', description: 'iii7 - VI7b9 - ii9 - V13', defaultBpm: 78,
    chords: [c('Em7', 'iii7', 'E', 'm7'), c('A7b9', 'VI7b9', 'A', '7b9'), c('Dm9', 'ii9', 'D', 'm9'), c('G13', 'V13', 'G', '13')] },
  { id: 'cls_05', category: 'cls', name: '减七经过上行连接', description: 'Imaj7 - #Idim7 - ii7 - #IIdim7', defaultBpm: 74,
    chords: [c('Cmaj7', 'Imaj7', 'C', 'maj7'), c('C#dim7', '#Idim7', 'C#', 'dim7'), c('Dm7', 'ii7', 'D', 'm7'), c('D#dim7', '#IIdim7', 'D#', 'dim7')] },
  { id: 'cls_06', category: 'cls', name: '福音灵魂乐进行', description: 'Imaj7 - V6/5/IV（副属第一转位） - IVmaj7 - #IVdim7', defaultBpm: 70,
    chords: [c('Cmaj7', 'Imaj7', 'C', 'maj7'), c('C7/E', 'V6/5/IV（副属第一转位）', 'C', '7', 4, 'E'), c('Fmaj7', 'IVmaj7', 'F', 'maj7'), c('F#dim7', '#IVdim7', 'F#', 'dim7')] },
  { id: 'cls_07', category: 'cls', name: '灵魂乐推进下行', description: 'Imaj9 - IV9 - iii7 - VI7#9', defaultBpm: 76,
    chords: [c('Cmaj9', 'Imaj9', 'C', 'maj9'), c('F9', 'IV9', 'F', '9'), c('Em7', 'iii7', 'E', 'm7'), c('A7#9', 'VI7#9', 'A', '7#9')] },
];

const POP: ProgressionSeed[] = [
  { id: 'pop_01', category: 'pop', name: '现代四和弦循环', description: 'Imaj9 - Vadd9 - vi9 - IVmaj9', defaultBpm: 82,
    chords: [c('Cmaj9', 'Imaj9', 'C', 'maj9'), c('Gadd9', 'Vadd9', 'G', 'add9'), c('Am9', 'vi9', 'A', 'm9'), c('Fmaj9', 'IVmaj9', 'F', 'maj9')] },
  { id: 'pop_02', category: 'pop', name: '抒情六四一五进行', description: 'vi9 - IVmaj9 - Imaj9 - Vadd9', defaultBpm: 78,
    chords: [c('Am9', 'vi9', 'A', 'm9'), c('Fmaj9', 'IVmaj9', 'F', 'maj9'), c('Cmaj9', 'Imaj9', 'C', 'maj9'), c('Gadd9', 'Vadd9', 'G', 'add9')] },
  { id: 'pop_03', category: 'pop', name: '阳光四五三六进行', description: 'IVmaj9 - V13 - iii7 - vi9', defaultBpm: 84,
    chords: [c('Fmaj9', 'IVmaj9', 'F', 'maj9'), c('G13', 'V13', 'G', '13'), c('Em7', 'iii7', 'E', 'm7'), c('Am9', 'vi9', 'A', 'm9')] },
  { id: 'pop_04', category: 'pop', name: '慢板钢琴叙事进行', description: 'Imaj7 - iii7 - IVmaj7 - iv6', defaultBpm: 72,
    chords: [c('Cmaj7', 'Imaj7', 'C', 'maj7'), c('Em7', 'iii7', 'E', 'm7'), c('Fmaj7', 'IVmaj7', 'F', 'maj7'), c('Fm6', 'iv6', 'F', 'm6')] },
  { id: 'pop_05', category: 'pop', name: '卡农流行简化版', description: 'Imaj9 - V6 - vi7 - iii7', defaultBpm: 76,
    chords: [c('Cmaj9', 'Imaj9', 'C', 'maj9'), c('G/B', 'V6（低音级进下行）', 'G', 'maj', 4, 'B'), c('Am7', 'vi7', 'A', 'm7'), c('Em7', 'iii7', 'E', 'm7')] },
  { id: 'pop_06', category: 'pop', name: '借用降七级色彩', description: 'Imaj9 - bVIImaj9 - IVmaj9 - Imaj9', defaultBpm: 80,
    chords: [c('Cmaj9', 'Imaj9', 'C', 'maj9'), c('Bbmaj9', 'bVIImaj9', 'Bb', 'maj9'), c('Fmaj9', 'IVmaj9', 'F', 'maj9'), c('Cmaj9', 'Imaj9', 'C', 'maj9')] },
  { id: 'pop_07', category: 'pop', name: '都市轻快律动', description: 'ii9 - V7sus4 - Imaj9 - vi9', defaultBpm: 85,
    chords: [c('Dm9', 'ii9', 'D', 'm9'), c('G7sus4', 'V7sus4', 'G', '7sus4'), c('Cmaj9', 'Imaj9', 'C', 'maj9'), c('Am9', 'vi9', 'A', 'm9')] },
];

const CLX: ProgressionSeed[] = [
  { id: 'clx_01', category: 'clx', name: '帕赫贝尔卡农全序', description: 'I - V - vi - iii - IV - I - IV - V', defaultBpm: 70,
    chords: [c('C', 'I', 'C', 'maj'), c('G', 'V', 'G', 'maj'), c('Am', 'vi', 'A', 'm'), c('Em', 'iii', 'E', 'm'), c('F', 'IV', 'F', 'maj'), c('C', 'I', 'C', 'maj'), c('F', 'IV', 'F', 'maj'), c('G', 'V', 'G', 'maj')] },
  { id: 'clx_02', category: 'clx', name: '安达卢西亚下行', description: 'i - bVII - bVI - V7', defaultBpm: 76,
    chords: [c('Am', 'i', 'A', 'm'), c('G', 'bVII', 'G', 'maj'), c('F', 'bVI', 'F', 'maj'), c('E7', 'V7', 'E', '7')] },
  { id: 'clx_03', category: 'clx', name: '自然/和声小调交替模进', description: 'i - iv - bVII - bIII - bVI - ii7b5 - V7 - i', defaultBpm: 74,
    chords: [c('Am', 'i', 'A', 'm'), c('Dm', 'iv', 'D', 'm'), c('G', 'bVII', 'G', 'maj'), c('C', 'bIII', 'C', 'maj'), c('F', 'bVI', 'F', 'maj'), c('Bm7b5', 'ii7b5', 'B', 'm7b5'), c('E7', 'V7', 'E', '7'), c('Am', 'i', 'A', 'm')] },
  { id: 'clx_04', category: 'clx', name: '巴洛克完全终止式', description: 'I - IV - I6/4（终止四六） - V7 - I - IV - V7 - I', defaultBpm: 68,
    chords: [c('C', 'I', 'C', 'maj'), c('F', 'IV', 'F', 'maj'), c('C/G', 'I6/4（终止四六）', 'C', 'maj', 4, 'G'), c('G7', 'V7', 'G', '7'), c('C', 'I', 'C', 'maj'), c('F', 'IV', 'F', 'maj'), c('G7', 'V7', 'G', '7'), c('C', 'I', 'C', 'maj')] },
  { id: 'clx_05', category: 'clx', name: '帕萨卡利亚低音进行', description: 'i - V6 - i4/2（第三转位） - iv6 - V7 - i - iv - V7', defaultBpm: 66,
    chords: [c('Am', 'i', 'A', 'm'), c('E/G#', 'V6（第一转位）', 'E', 'maj', 4, 'G#'), c('Am/G', 'i4/2（七音低音·第三转位）', 'A', 'm', 4, 'G'), c('Dm/F', 'iv6（第一转位）', 'D', 'm', 4, 'F'), c('E7', 'V7', 'E', '7'), c('Am', 'i', 'A', 'm'), c('Dm', 'iv', 'D', 'm'), c('E7', 'V7', 'E', '7')] },
  { id: 'clx_06', category: 'clx', name: '那不勒斯六和弦解决', description: 'i - N6（那不勒斯六） - V7 - i', defaultBpm: 65,
    chords: [c('Cm', 'i', 'C', 'm'), c('Db/F', 'N6（那不勒斯六）', 'Db', 'maj', 4, 'F'), c('G7', 'V7', 'G', '7'), c('Cm', 'i', 'C', 'm')] },
  { id: 'clx_07', category: 'clx', name: '变格庄严终止', description: 'I - vi - IV - iv - I - ii7 - V7 - I', defaultBpm: 66,
    chords: [c('C', 'I', 'C', 'maj'), c('Am', 'vi', 'A', 'm'), c('F', 'IV', 'F', 'maj'), c('Fm', 'iv', 'F', 'm'), c('C', 'I', 'C', 'maj'), c('Dm7', 'ii7', 'D', 'm7'), c('G7', 'V7', 'G', '7'), c('C', 'I', 'C', 'maj')] },
];

const JPP: ProgressionSeed[] = [
  // ---------- 王道定番：副属 + 切分，制造副歌推进感 ----------
  { id: 'jpp_01', category: 'jpp', name: '王道进行（4536 情绪推进）', description: 'IVmaj9 - V13 - iii7 - vi9', defaultBpm: 84,
    chords: [jp('Fmaj9', 'IVmaj9', 'F', 'maj9', 'rollUp', 4), jp('G13', 'V13', 'G', '13', 'rollDown', 4), jp('Em7', 'iii7', 'E', 'm7', 'rollUp', 4), jp('Am9', 'vi9', 'A', 'm9', 'rollDown', 4)] },
  { id: 'jpp_02', category: 'jpp', name: '小恶魔进行（变化属七色彩）', description: 'IVmaj9 - V7#9 - iii9 - vi9', defaultBpm: 86,
    chords: [jp('Fmaj9', 'IVmaj9', 'F', 'maj9', 'sustain', 4), jp('G7#9', 'V7#9', 'G', '7#9', 'syncopated', 4), jp('Em9', 'iii9', 'E', 'm9', 'sustain', 4), jp('Am9', 'vi9', 'A', 'm9', 'syncopated', 4)] },
  { id: 'jpp_03', category: 'jpp', name: '小室进行（6451 · 6/8 叙事）', description: 'vi9 - IVmaj7#11 - V13 - Imaj9', defaultBpm: 88,
    chords: [jp('Am9', 'vi9', 'A', 'm9', 'arpeggio4', 6, undefined, { numerator: 6, denominator: 8 }), jp('Fmaj7(#11)', 'IVmaj7(#11)', 'F', 'maj7#11', 'arpeggio4', 6, undefined, { numerator: 6, denominator: 8 }), jp('G13', 'V13', 'G', '13', 'arpeggio4', 6, undefined, { numerator: 6, denominator: 8 }), jp('Cmaj9', 'Imaj9', 'C', 'maj9', 'arpeggio4', 6, undefined, { numerator: 6, denominator: 8 })] },
  { id: 'jpp_04', category: 'jpp', name: '丸之内进行（副属张力）', description: 'IVmaj9 - V7b9/vi - vi9 - ii11 - V13', defaultBpm: 84,
    chords: [jp('Fmaj9', 'IVmaj9', 'F', 'maj9', 'arpeggio4', 4), jp('E7b9', 'V7b9/vi', 'E', '7b9', 'arpeggio4', 4), jp('Am9', 'vi9', 'A', 'm9', 'arpeggio4', 4), jp('Dm11', 'ii11', 'D', 'm11', 'arpeggio4', 2), jp('G13', 'V13', 'G', '13', 'arpeggio4', 2)] },
  { id: 'jpp_05', category: 'jpp', name: '王道进行接同主小调终止', description: 'IVmaj9 - V7#9/vi - vi11 - im9（同主小调借用） - V7b9（同主小调属） - im9（同主小调终止）', defaultBpm: 86,
    chords: [jp('Fmaj9', 'IVmaj9', 'F', 'maj9', 'sustain', 4), jp('E7#9', 'V7#9/vi', 'E', '7#9', 'sustain', 2), jp('Am11', 'vi11', 'A', 'm11', 'sustain', 2), jp('Cm9', 'im9（同主小调借用）', 'C', 'm9', 'sustain', 2), jp('G7b9', 'V7b9（同主小调属）', 'G', '7b9', 'sustain', 2), jp('Cm9', 'im9（同主小调终止）', 'C', 'm9', 'sustain', 4)] },
  { id: 'jpp_06', category: 'jpp', name: '卡农进行（低音级进下行）', description: 'Imaj7 - V6/5 - vi9 - iii6/5 - IVmaj9 - I6/5 - ii9 - V13', defaultBpm: 80,
    chords: [jp('Cmaj7', 'Imaj7', 'C', 'maj7', 'sustain', 2), jp('G7/B', 'V6/5（第一转位）', 'G', '7', 'syncopated', 2, 'B'), jp('Am9', 'vi9', 'A', 'm9', 'sustain', 2), jp('Em7/G', 'iii6/5（第一转位）', 'E', 'm7', 'syncopated', 2, 'G'), jp('Fmaj9', 'IVmaj9', 'F', 'maj9', 'sustain', 2), jp('Cmaj7/E', 'I6/5（第一转位）', 'C', 'maj7', 'syncopated', 2, 'E'), jp('Dm9', 'ii9', 'D', 'm9', 'sustain', 2), jp('G13', 'V13', 'G', '13', 'syncopated', 2)] },
  { id: 'jpp_07', category: 'jpp', name: '华丽副属推进（离调色彩）', description: 'IVmaj9 - V4/2（第三转位） - iii7 - V7alt/ii - ii9 - V13 - Imaj9', defaultBpm: 88,
    chords: [jp('Fmaj9', 'IVmaj9', 'F', 'maj9', 'sustain', 2), jp('G7/F', 'V4/2（七音低音·第三转位）', 'G', '7', 'syncopated', 2, 'F'), jp('Em7', 'iii7', 'E', 'm7', 'sustain', 2), jp('A7alt', 'V7alt/ii', 'A', '7alt', 'syncopated', 2), jp('Dm9', 'ii9', 'D', 'm9', 'sustain', 2), jp('G13', 'V13', 'G', '13', 'syncopated', 2), jp('Cmaj9', 'Imaj9', 'C', 'maj9', 'sustain', 4)] },
  { id: 'jpp_08', category: 'jpp', name: '动漫副歌高燃进行', description: 'IVmaj9 - V13 - iii7 - vi9 - ii9 - V7sus4 - Imaj9', defaultBpm: 90,
    chords: [jp('Fmaj9', 'IVmaj9', 'F', 'maj9', 'rollUp', 2), jp('G13', 'V13', 'G', '13', 'rollDown', 2), jp('Em7', 'iii7', 'E', 'm7', 'rollUp', 2), jp('Am9', 'vi9', 'A', 'm9', 'rollDown', 2), jp('Dm9', 'ii9', 'D', 'm9', 'rollUp', 2), jp('G7sus4', 'V7sus4', 'G', '7sus4', 'rollDown', 2), jp('Cmaj9', 'Imaj9', 'C', 'maj9', 'rollUp', 4)] },
  // ---------- 离调与色彩：中音/下中音借代与变化属七 ----------
  { id: 'jpp_09', category: 'jpp', name: '副属和弦链回转（V7/iii → V7/ii → V）', description: 'Imaj9 - V7b9/iii - iii9 - V7alt/ii - ii9 - V13', defaultBpm: 84,
    chords: [jp('Cmaj9', 'Imaj9', 'C', 'maj9', 'sustain', 4), jp('B7b9', 'V7b9/iii', 'B', '7b9', 'syncopated', 2), jp('Em9', 'iii9', 'E', 'm9', 'sustain', 2), jp('A7alt', 'V7alt/ii', 'A', '7alt', 'syncopated', 2), jp('Dm9', 'ii9', 'D', 'm9', 'sustain', 2), jp('G13', 'V13', 'G', '13', 'syncopated', 4)] },
  { id: 'jpp_10', category: 'jpp', name: '借用降六级降七级攀升', description: 'iv6 - bVImaj9 - bVII13 - Imaj9 - IVmaj9', defaultBpm: 82,
    chords: [jp('Fm6', 'iv6（借用小调）', 'F', 'm6', 'rollUp', 2), jp('Abmaj9', 'bVImaj9（借用）', 'Ab', 'maj9', 'rollDown', 2), jp('Bb13', 'bVII13（借用）', 'Bb', '13', 'rollUp', 4), jp('Cmaj9', 'Imaj9', 'C', 'maj9', 'rollDown', 4), jp('Fmaj9', 'IVmaj9', 'F', 'maj9', 'rollUp', 4)] },
  { id: 'jpp_11', category: 'jpp', name: '副属和弦链（连续五度离调）', description: 'Imaj9 - V7#9/ii - ii9 - V7b9', defaultBpm: 86,
    chords: [jp('Cmaj9', 'Imaj9', 'C', 'maj9', 'sustain', 4), jp('A7#9', 'V7#9/ii', 'A', '7#9', 'sustain', 4), jp('Dm9', 'ii9', 'D', 'm9', 'sustain', 4), jp('G7b9', 'V7b9', 'G', '7b9', 'sustain', 4)] },
  { id: 'jpp_12', category: 'jpp', name: 'Blackadder 黑爵士走向', description: 'Imaj9 - IVmaj7(#11) - bVII13 - V7alt', defaultBpm: 80,
    chords: [jp('Cmaj9', 'Imaj9', 'C', 'maj9', 'dotted', 4), jp('Fmaj7(#11)', 'IVmaj7(#11)', 'F', 'maj7#11', 'syncopated', 4), jp('Bb13', 'bVII13（后门属七）', 'Bb', '13', 'dotted', 4), jp('G7alt', 'V7alt', 'G', '7alt', 'syncopated', 4)] },
  { id: 'jpp_13', category: 'jpp', name: '涩谷系离调色彩（功能性回收）', description: 'Imaj9 - bIIImaj9 - bVImaj9 - iv9 - V7alt', defaultBpm: 84,
    chords: [jp('Cmaj9', 'Imaj9', 'C', 'maj9', 'sustain', 4), jp('Ebmaj9', 'bIIImaj9', 'Eb', 'maj9', 'sustain', 2), jp('Abmaj9', 'bVImaj9', 'Ab', 'maj9', 'sustain', 2), jp('Fm9', 'iv9（借用小调）', 'F', 'm9', 'sustain', 4), jp('G7alt', 'V7alt', 'G', '7alt', 'sustain', 4)] },
  { id: 'jpp_14', category: 'jpp', name: '透明感七九和弦流', description: 'IVmaj9 - V6/5（第一转位） - iii7 - vi11 - bII13/V - V7sus4 - Imaj9', defaultBpm: 82,
    chords: [jp('Fmaj9', 'IVmaj9', 'F', 'maj9', 'sustain', 2), jp('G7/B', 'V6/5（第一转位）', 'G', '7', 'sustain', 2, 'B'), jp('Em7', 'iii7', 'E', 'm7', 'sustain', 2), jp('Am11', 'vi11', 'A', 'm11', 'sustain', 2), jp('Ab13', 'bII13/V（subV7/V 替代属）', 'Ab', '13', 'sustain', 2), jp('G7sus4', 'V7sus4', 'G', '7sus4', 'sustain', 2), jp('Cmaj9', 'Imaj9', 'C', 'maj9', 'sustain', 4)] },
  { id: 'jpp_15', category: 'jpp', name: '小调疾走（副属离调）', description: 'vi9 - V6/5（第一转位） - Imaj9 - V7#9/vi - V7alt/ii - ii9 - V13 - Imaj9', defaultBpm: 88,
    chords: [jp('Am9', 'vi9', 'A', 'm9', 'arpeggio4', 2), jp('G7/B', 'V6/5（第一转位）', 'G', '7', 'arpeggio4', 2, 'B'), jp('Cmaj9', 'Imaj9', 'C', 'maj9', 'arpeggio4', 2), jp('E7#9', 'V7#9/vi', 'E', '7#9', 'arpeggio4', 2), jp('A7alt', 'V7alt/ii', 'A', '7alt', 'arpeggio4', 2), jp('Dm9', 'ii9', 'D', 'm9', 'arpeggio4', 2), jp('G13', 'V13', 'G', '13', 'arpeggio4', 2), jp('Cmaj9', 'Imaj9', 'C', 'maj9', 'arpeggio4', 2)] },
  { id: 'jpp_16', category: 'jpp', name: '梦幻终点半音落差', description: 'IVmaj9 - iv9 - iii7 - bIIIdim7 - ii9 - subV7/V - V13 - Imaj9', defaultBpm: 78,
    chords: [jp('Fmaj9', 'IVmaj9', 'F', 'maj9', 'sustain', 2), jp('Fm9', 'iv9（借用小调）', 'F', 'm9', 'sustain', 2), jp('Em7', 'iii7', 'E', 'm7', 'sustain', 2), jp('Ebdim7', 'bIIIdim7', 'Eb', 'dim7', 'sustain', 2), jp('Dm9', 'ii9', 'D', 'm9', 'sustain', 2), jp('Ab7alt', 'subV7/V', 'Ab', '7alt', 'sustain', 2), jp('G13', 'V13', 'G', '13', 'sustain', 2), jp('Cmaj9', 'Imaj9', 'C', 'maj9', 'sustain', 2)] },
];

/**
 * 当代 R&B 究极包：打卡奖励隐藏和弦进行（连胜 ≥3 天解锁）。
 * 前四套为 Neo-Soul 专家级语汇，后六套为当代 R&B 风格进行。
 * 专家级 voicing 语汇——超宽堆叠、变化延伸、低位斜杠低音。
 */
const NSX: ProgressionSeed[] = [
  { id: 'nsx_01', category: 'nsx', name: 'Neo-Soul · 变化属七链', description: 'ii11 - V13(#11) - Imaj9 - IVmaj7(#11)', defaultBpm: 72,
    chords: [c('Dm11', 'ii11', 'D', 'm11'), c('G13(#11)', 'V13(#11)', 'G', '13#11'), c('Cmaj9', 'Imaj9', 'C', 'maj9'), c('Fmaj7(#11)', 'IVmaj7(#11)', 'F', 'maj7#11')] },
  { id: 'nsx_02', category: 'nsx', name: 'Neo-Soul · 低位斜杠流动', description: 'Imaj9 6/5（第一转位） - iv9 4/2（第三转位） - bVII13 - Imaj9', defaultBpm: 70,
    chords: [c('Cmaj9/E', 'Imaj9 6/5（第一转位）', 'C', 'maj9', 4, 'E'), c('Fm9/Eb', 'iv9 4/2（七音低音·第三转位）', 'F', 'm9', 4, 'Eb'), c('Bb13', 'bVII13（后门属）', 'Bb', '13'), c('Cmaj9', 'Imaj9', 'C', 'maj9')] },
  { id: 'nsx_03', category: 'nsx', name: 'Neo-Soul · 四度堆叠语汇', description: 'IIIq - viq - iiq - Vq', defaultBpm: 74,
    chords: [c('Eq', 'IIIq（四度叠置）', 'E', 'quartal'), c('Aq', 'viq（四度叠置）', 'A', 'quartal'), c('Dq', 'iiq（四度叠置）', 'D', 'quartal'), c('Gq', 'Vq（四度叠置）', 'G', 'quartal')] },
  { id: 'nsx_04', category: 'nsx', name: 'Neo-Soul · 小调甘美下行', description: 'i11 - bIIImaj9 - bVImaj7(#11) - V7alt', defaultBpm: 72,
    chords: [c('Cm11', 'i11', 'C', 'm11'), c('Ebmaj9', 'bIIImaj9', 'Eb', 'maj9'), c('Abmaj7(#11)', 'bVImaj7(#11)', 'Ab', 'maj7#11'), c('G7alt', 'V7alt', 'G', '7alt')] },
  { id: 'nsx_05', category: 'nsx', name: '当代 R&B · 霓虹夜行', description: 'Imaj9 - vi9 - IVmaj7(#11) - V7sus4', defaultBpm: 70,
    chords: [c('Cmaj9', 'Imaj9', 'C', 'maj9'), c('Am9', 'vi9', 'A', 'm9'), c('Fmaj7(#11)', 'IVmaj7(#11)', 'F', 'maj7#11'), c('G7sus4', 'V7sus4', 'G', '7sus4')] },
  { id: 'nsx_06', category: 'nsx', name: '当代 R&B · 慢摇浮动', description: 'i9 - iv9 - bVImaj9 - V7alt', defaultBpm: 68,
    chords: [c('Cm9', 'i9', 'C', 'm9'), c('Fm9', 'iv9', 'F', 'm9'), c('Abmaj9', 'bVImaj9', 'Ab', 'maj9'), c('G7alt', 'V7alt', 'G', '7alt')] },
  { id: 'nsx_07', category: 'nsx', name: '当代 R&B · 斜杠低音线条', description: 'Imaj7 6/5（第一转位） - vi7 6/5（第一转位） - IVmaj9 - V7 6/5（第一转位）', defaultBpm: 72,
    chords: [c('Cmaj7/E', 'Imaj7 6/5（第一转位）', 'C', 'maj7', 4, 'E'), c('Am7/C', 'vi7 6/5（第一转位）', 'A', 'm7', 4, 'C'), c('Fmaj9', 'IVmaj9', 'F', 'maj9'), c('G7/B', 'V7 6/5（第一转位）', 'G', '7', 4, 'B')] },
  { id: 'nsx_08', category: 'nsx', name: '当代 R&B · 延伸属七回旋', description: 'iii11 - VI13(#11) - ii9 - V7alt', defaultBpm: 71,
    chords: [c('Em11', 'iii11', 'E', 'm11'), c('A13(#11)', 'VI13(#11)', 'A', '13#11'), c('Dm9', 'ii9', 'D', 'm9'), c('G7alt', 'V7alt', 'G', '7alt')] },
  { id: 'nsx_09', category: 'nsx', name: '当代 R&B · 慵懒小调色彩', description: 'i11 - bIIImaj7(#11) - iv9 - bVII13', defaultBpm: 69,
    chords: [c('Cm11', 'i11', 'C', 'm11'), c('Ebmaj7(#11)', 'bIIImaj7(#11)', 'Eb', 'maj7#11'), c('Fm9', 'iv9', 'F', 'm9'), c('Bb13', 'bVII13', 'Bb', '13')] },
  { id: 'nsx_10', category: 'nsx', name: '当代 R&B · 晨光回流', description: 'bVII13 - Imaj9 - vi11 - IVmaj7(#11)', defaultBpm: 73,
    chords: [c('Bb13', 'bVII13', 'Bb', '13'), c('Cmaj9', 'Imaj9', 'C', 'maj9'), c('Am11', 'vi11', 'A', 'm11'), c('Fmaj7(#11)', 'IVmaj7(#11)', 'F', 'maj7#11')] },
];

/** 风格默认节奏型：内置曲库无需逐条配置即可获得基础律动 */
const GROOVE_BY_CATEGORY: Record<Category, RhythmPattern> = {
  rnb: 'sustain',
  cls: 'sustain',
  pop: 'arpeggio4',
  clx: 'sustain',
  jpp: 'arpeggio4',
  nsx: 'sustain',
  custom: 'arpeggio4',
};

/**
 * 逐和弦编排：为每个和弦指定节奏型、力度等级、乐句轮廓与记谱重音。JPP 已在 chords 里
 * 用 jp() 逐和弦写死节奏，其余风格统一走这张表，避免把 symbol / roman 与演奏设计混在一起改。
 * 每条按 1~4 种节奏型设计：慢板/庄重条整首单节奏型慢弹，其余用 2/3/4 色交替增加听感变化，
 * 与 validate-progressions.mjs 的「最多 4 种」约束一致。
 */
type BeatSpec = [RhythmPattern, DynamicsLevel, DynamicsContour?];

interface ProgressionArrangement {
  /** 整条进行的情感性格与轮廓覆盖 */
  dynamics?: ProgressionDynamics;
  /** 与 chords 一一对应 */
  beats: BeatSpec[];
  /** 记谱重音的和弦下标（0 起） */
  accentAt?: number[];
}

const arrange = (
  dynamics: ProgressionDynamics | undefined,
  beats: BeatSpec[],
  accentAt?: number[]
): ProgressionArrangement => ({ ...(dynamics ? { dynamics } : {}), beats, ...(accentAt ? { accentAt } : {}) });

const ARRANGEMENT_BY_ID: Record<string, ProgressionArrangement> = {
  // ---------- R&B / Neo-Soul：附点为底，切分推张力；慢板整条长音慢弹 ----------
  rnb_01: arrange({ mood: 'warm', contour: 'diminuendo' }, [['arpeggio4', 'f'], ['arpeggio4', 'mf'], ['arpeggio4', 'mp'], ['arpeggio4', 'pp']], [0]),
  rnb_02: arrange({ mood: 'warm', contour: 'swell' }, [['dotted', 'p'], ['syncopated', 'mf'], ['dotted', 'f'], ['syncopated', 'mp']], [2]),
  rnb_03: arrange({ mood: 'warm', contour: 'swell' }, [['dotted', 'p'], ['syncopated', 'mp'], ['dotted', 'f'], ['syncopated', 'mp']], [2]),
  rnb_04: arrange({ mood: 'warm', contour: 'swell' }, [['arpeggio4', 'mp'], ['arpeggio4', 'f'], ['arpeggio4', 'mf'], ['arpeggio4', 'p']], [1]),
  rnb_05: arrange({ mood: 'dreamy', contour: 'swell' }, [['sustain', 'pp'], ['sustain', 'mp'], ['sustain', 'f'], ['sustain', 'pp']], [2]),
  rnb_06: arrange({ mood: 'warm', contour: 'swell' }, [['arpeggio4', 'p'], ['arpeggio4', 'mf'], ['arpeggio4', 'f'], ['arpeggio4', 'mp']], [2]),
  rnb_07: arrange({ mood: 'wistful', contour: 'crescendo' }, [['sustain', 'pp'], ['sustain', 'mp'], ['sustain', 'mf'], ['sustain', 'ff']], [3]),
  // 摩城阶梯上行：四拍一和弦，上行滚奏起、下行滚奏回，逐级推强。
  rnb_08: arrange({ mood: 'bright', contour: 'crescendo' }, [['rollUp', 'p'], ['rollDown', 'mp'], ['rollUp', 'f'], ['rollDown', 'ff']], [3]),
  rnb_09: arrange({ mood: 'warm', contour: 'swell' }, [['dotted', 'mp'], ['syncopated', 'mf'], ['dotted', 'f'], ['syncopated', 'p']], [2]),
  rnb_10: arrange({ mood: 'warm', contour: 'swell' }, [['arpeggio4', 'p'], ['arpeggio4', 'f'], ['arpeggio4', 'mp'], ['arpeggio4', 'mf']], [1]),
  rnb_11: arrange({ mood: 'dreamy', contour: 'swell' }, [['sustain', 'p'], ['sustain', 'mp'], ['sustain', 'f'], ['sustain', 'mf'], ['sustain', 'p']], [2]),
  // 卧室灵魂律动：上下行滚奏交替，力度先扬后收。
  rnb_12: arrange({ mood: 'warm', contour: 'swell' }, [['rollUp', 'mp'], ['rollDown', 'f'], ['rollUp', 'mf'], ['rollDown', 'p']], [1]),
  rnb_13: arrange({ mood: 'warm', contour: 'swell' }, [['dotted', 'p'], ['syncopated', 'mf'], ['dotted', 'f'], ['syncopated', 'p']], [2]),
  rnb_14: arrange({ mood: 'wistful', contour: 'crescendo' }, [['sustain', 'pp'], ['sustain', 'p'], ['sustain', 'mf'], ['sustain', 'ff']], [3]),
  rnb_15: arrange({ mood: 'warm', contour: 'swell' }, [['arpeggio4', 'mp'], ['arpeggio4', 'f'], ['arpeggio4', 'mp'], ['arpeggio4', 'p']], [1]),
  // 阳光福音四一：上下行滚奏交替，末尾 V7sus4 推到最强。
  rnb_16: arrange({ mood: 'bright', contour: 'crescendo' }, [['rollUp', 'p'], ['rollDown', 'mp'], ['rollUp', 'mf'], ['rollDown', 'ff']], [3]),
  rnb_17: arrange({ mood: 'wistful', contour: 'swell' }, [['sustain', 'mp'], ['sustain', 'mf'], ['sustain', 'f'], ['sustain', 'pp']], [2]),
  rnb_18: arrange({ mood: 'dreamy', contour: 'swell' }, [['sustain', 'pp'], ['sustain', 'mp'], ['sustain', 'f'], ['sustain', 'p']], [2]),
  rnb_19: arrange({ mood: 'wistful', contour: 'diminuendo' }, [['sustain', 'f'], ['sustain', 'mf'], ['sustain', 'mp'], ['sustain', 'mp'], ['sustain', 'p'], ['sustain', 'pp']], [0]),
  rnb_20: arrange({ mood: 'warm', contour: 'swell' }, [['dotted', 'p'], ['syncopated', 'mp'], ['dotted', 'mf'], ['syncopated', 'f'], ['dotted', 'mf'], ['syncopated', 'mp'], ['dotted', 'pp']], [3]),
  rnb_21: arrange({ mood: 'bright', contour: 'crescendo' }, [['arpeggio4', 'p'], ['arpeggio4', 'mp'], ['arpeggio4', 'mf'], ['arpeggio4', 'ff']], [3]),
  rnb_22: arrange({ mood: 'dreamy', contour: 'swell' }, [['sustain', 'p'], ['syncopated', 'mp'], ['sustain', 'mf'], ['syncopated', 'mp'], ['sustain', 'f'], ['syncopated', 'pp']], [4]),
  rnb_23: arrange({ mood: 'bright', contour: 'crescendo' }, [['arpeggio4', 'pp'], ['arpeggio4', 'p'], ['arpeggio4', 'mp'], ['arpeggio4', 'mp'], ['arpeggio4', 'mf'], ['arpeggio4', 'f'], ['arpeggio4', 'ff']], [6]),
  rnb_24: arrange({ mood: 'warm', contour: 'swell' }, [['dotted', 'p'], ['syncopated', 'mp'], ['dotted', 'mf'], ['syncopated', 'f'], ['dotted', 'mf'], ['syncopated', 'mp'], ['dotted', 'mp'], ['syncopated', 'pp']], [3]),
  rnb_25: arrange({ mood: 'dreamy', contour: 'swell' }, [['sustain', 'mp'], ['sustain', 'f'], ['sustain', 'mf'], ['sustain', 'pp']], [1]),
  rnb_26: arrange({ mood: 'wistful', contour: 'diminuendo' }, [['sustain', 'f'], ['sustain', 'mp'], ['sustain', 'mp'], ['sustain', 'p'], ['sustain', 'mp'], ['sustain', 'p'], ['sustain', 'pp']], [0]),

  // ---------- 经典爵士与灵魂乐：摇摆附点为底，切分属七推张力，个别条慢弹 ----------
  cls_01: arrange({ mood: 'warm', contour: 'swell' }, [['arpeggio4', 'p'], ['arpeggio4', 'f'], ['arpeggio4', 'mf'], ['arpeggio4', 'pp']], [1]),
  cls_02: arrange({ mood: 'warm', contour: 'swell' }, [['arpeggio4', 'mp'], ['arpeggio4', 'f'], ['arpeggio4', 'mf'], ['arpeggio4', 'p']], [1]),
  cls_03: arrange({ mood: 'solemn', contour: 'swell' }, [['sustain', 'pp'], ['sustain', 'mp'], ['sustain', 'f'], ['sustain', 'p']], [2]),
  cls_04: arrange({ mood: 'warm', contour: 'swell' }, [['arpeggio4', 'p'], ['arpeggio4', 'f'], ['arpeggio4', 'mf'], ['arpeggio4', 'p']], [1]),
  cls_05: arrange({ mood: 'warm', contour: 'swell' }, [['arpeggio4', 'mp'], ['arpeggio4', 'p'], ['arpeggio4', 'mp'], ['arpeggio4', 'f']], [3]),
  cls_06: arrange({ mood: 'warm', contour: 'swell' }, [['arpeggio4', 'mp'], ['arpeggio4', 'f'], ['arpeggio4', 'mf'], ['arpeggio4', 'p']], [1]),
  cls_07: arrange({ mood: 'warm', contour: 'crescendo' }, [['arpeggio4', 'pp'], ['arpeggio4', 'mp'], ['arpeggio4', 'mf'], ['arpeggio4', 'ff']], [3]),

  // ---------- 现代流行：短促律动为底，切分点亮副歌，抒情条慢速琶音 ----------
  pop_01: arrange({ mood: 'bright', contour: 'static' }, [['arpeggio4', 'mf'], ['arpeggio4', 'f'], ['arpeggio4', 'mp'], ['arpeggio4', 'mf']], [1]),
  pop_02: arrange({ mood: 'tender', contour: 'swell' }, [['sustain', 'pp'], ['sustain', 'mp'], ['sustain', 'f'], ['sustain', 'p']], [2]),
  pop_03: arrange({ mood: 'bright', contour: 'static' }, [['arpeggio4', 'mf'], ['arpeggio4', 'ff'], ['arpeggio4', 'mp'], ['arpeggio4', 'mf']], [1]),
  pop_04: arrange({ mood: 'tender', contour: 'swell' }, [['arpeggio4', 'pp'], ['arpeggio4', 'p'], ['arpeggio4', 'mf'], ['arpeggio4', 'p']], [2]),
  pop_05: arrange({ mood: 'warm', contour: 'swell' }, [['arpeggio4', 'p'], ['arpeggio4', 'mp'], ['arpeggio4', 'f'], ['arpeggio4', 'pp']], [2]),
  pop_06: arrange({ mood: 'bright', contour: 'swell' }, [['arpeggio4', 'mf'], ['arpeggio4', 'f'], ['arpeggio4', 'mp'], ['arpeggio4', 'p']], [1]),
  pop_07: arrange({ mood: 'bright', contour: 'static' }, [['arpeggio4', 'mf'], ['arpeggio4', 'f'], ['arpeggio4', 'mp'], ['arpeggio4', 'p']], [1]),

  // ---------- 古典和声：长音铺底，琶音/附点推动，终止条整首长音慢弹 ----------
  clx_01: arrange({ mood: 'solemn', contour: 'crescendo' }, [['sustain', 'pp'], ['sustain', 'p'], ['sustain', 'mp'], ['sustain', 'mp'], ['sustain', 'mf'], ['sustain', 'mf'], ['sustain', 'f'], ['sustain', 'ff']], [7]),
  clx_02: arrange({ mood: 'wistful', contour: 'swell' }, [['sustain', 'pp'], ['sustain', 'mp'], ['sustain', 'f'], ['sustain', 'p']], [2]),
  clx_03: arrange({ mood: 'solemn', contour: 'swell' }, [['sustain', 'p'], ['sustain', 'mp'], ['sustain', 'mf'], ['sustain', 'mf'], ['sustain', 'f'], ['sustain', 'mf'], ['sustain', 'ff'], ['sustain', 'p']], [6]),
  clx_04: arrange({ mood: 'solemn', contour: 'swell' }, [['sustain', 'pp'], ['sustain', 'p'], ['sustain', 'mp'], ['sustain', 'mf'], ['sustain', 'mp'], ['sustain', 'p'], ['sustain', 'mp'], ['sustain', 'pp']], [3]),
  clx_05: arrange({ mood: 'solemn', contour: 'swell' }, [['sustain', 'p'], ['sustain', 'mp'], ['sustain', 'mf'], ['sustain', 'mp'], ['sustain', 'f'], ['sustain', 'mf'], ['sustain', 'mp'], ['sustain', 'p']], [4]),
  clx_06: arrange({ mood: 'solemn', contour: 'crescendo' }, [['sustain', 'pp'], ['sustain', 'mp'], ['sustain', 'f'], ['sustain', 'ff']], [2]),
  clx_07: arrange({ mood: 'solemn', contour: 'swell' }, [['sustain', 'mf'], ['sustain', 'mp'], ['sustain', 'p'], ['sustain', 'pp'], ['sustain', 'mp'], ['sustain', 'mf'], ['sustain', 'f'], ['sustain', 'mp']], [6]),

  // ---------- 当代 R&B 究极包：切分/琶音/长音多色交替，梦幻克制 ----------
  nsx_01: arrange({ mood: 'dreamy', contour: 'swell' }, [['sustain', 'pp'], ['syncopated', 'mf'], ['sustain', 'f'], ['syncopated', 'p']], [2]),
  nsx_02: arrange({ mood: 'dreamy', contour: 'swell' }, [['arpeggio4', 'pp'], ['arpeggio4', 'mp'], ['arpeggio4', 'p'], ['arpeggio4', 'pp']], [1]),
  nsx_03: arrange({ mood: 'dreamy', contour: 'crescendo' }, [['sustain', 'pp'], ['syncopated', 'p'], ['sustain', 'mp'], ['syncopated', 'ff']], [3]),
  nsx_04: arrange({ mood: 'wistful', contour: 'swell' }, [['sustain', 'pp'], ['sustain', 'mf'], ['sustain', 'f'], ['sustain', 'p']], [2]),
  nsx_05: arrange({ mood: 'dreamy', contour: 'swell' }, [['sustain', 'p'], ['syncopated', 'mp'], ['sustain', 'f'], ['syncopated', 'mf']], [2]),
  nsx_06: arrange({ mood: 'dreamy', contour: 'swell' }, [['sustain', 'pp'], ['syncopated', 'mp'], ['sustain', 'f'], ['syncopated', 'p']], [2]),
  nsx_07: arrange({ mood: 'dreamy', contour: 'swell' }, [['sustain', 'p'], ['syncopated', 'mp'], ['sustain', 'f'], ['syncopated', 'mf']], [2]),
  nsx_08: arrange({ mood: 'dreamy', contour: 'swell' }, [['sustain', 'pp'], ['syncopated', 'f'], ['sustain', 'mp'], ['syncopated', 'p']], [1]),
  nsx_09: arrange({ mood: 'dreamy', contour: 'swell' }, [['sustain', 'pp'], ['sustain', 'p'], ['sustain', 'mf'], ['sustain', 'p']], [2]),
  nsx_10: arrange({ mood: 'warm', contour: 'diminuendo' }, [['arpeggio4', 'f'], ['arpeggio4', 'mf'], ['arpeggio4', 'mp'], ['arpeggio4', 'pp']], [0]),
};

/** 把逐和弦节奏 / 力度编排叠加到装配链上；缺省时保留批量默认值 */
const withArrangement = (list: Progression[]): Progression[] =>
  list.map((p) => {
    const arrangement = ARRANGEMENT_BY_ID[p.id];
    if (!arrangement) {
      if (p.category !== 'jpp' && p.category !== 'custom') {
        throw new Error(`[progressions] ${p.id}（${p.category}）缺少逐和弦节奏 / 情感编排`);
      }
      return p;
    }
    if (arrangement.beats.length !== p.chords.length) {
      throw new Error(
        `[progressions] ${p.id} 编排 ${arrangement.beats.length} 拍位与 ${p.chords.length} 个和弦不一致`
      );
    }
    const accents = new Set(arrangement.accentAt ?? []);
    return {
      ...p,
      ...(arrangement.dynamics ? { dynamics: { ...p.dynamics, ...arrangement.dynamics } } : {}),
      chords: p.chords.map((ch, i) => {
        const [rhythm, level, contour] = arrangement.beats[i];
        const dynamics: ChordDynamics = {
          ...ch.dynamics,
          level,
          ...(contour ? { contour } : {}),
          ...(accents.has(i) ? { accent: true } : {}),
        };
        return { ...ch, rhythm, dynamics };
      }),
    };
  });

/** 风格默认节奏型只填补未显式指定的和弦，保留逐和弦设计的情绪点 */
const withGroove = (list: Progression[], rhythm: RhythmPattern): Progression[] =>
  list.map((p) => {
    const groove = rhythm;
    return {
      ...p,
      chords: p.chords.map((ch) => ({ ...ch, rhythm: ch.rhythm === DEFAULT_RHYTHM ? groove : ch.rhythm })),
    };
  });

/** 风格默认情感：决定整条进行的基准力度与乐句轮廓 */
const MOOD_BY_CATEGORY: Record<Category, DynamicsMood> = {
  rnb: 'warm',
  cls: 'solemn',
  pop: 'bright',
  clx: 'solemn',
  jpp: 'yearning',
  nsx: 'dreamy',
  custom: 'warm',
};

/** 名称/描述带明确情绪指向的少数进行：覆盖风格默认，保留手工设计的表达意图 */
const MOOD_BY_ID: Partial<Record<string, DynamicsMood>> = {
  rnb_05: 'dreamy',
  jpp_01: 'yearning',
  nsx_04: 'wistful',
  nsx_09: 'dreamy',
  nsx_10: 'warm',
};

/**
 * 力度装配：先由情感性格定下整条进行的基准力度与乐句轮廓，
 * 再按和声功能（主 / 下属 / 属）与乐句位置推导每个和弦的记谱力度。
 * 数据里显式写出的 dynamics 优先，便于单独打磨特例。
 */
const withDynamics = (list: Progression[]): Progression[] =>
  list.map((p) => {
    const mood = p.dynamics?.mood ?? MOOD_BY_ID[p.id] ?? MOOD_BY_CATEGORY[p.category];
    const preset = MOOD_DYNAMICS[mood];
    const base = p.dynamics?.base ?? preset.base;
    const contour = p.dynamics?.contour ?? preset.contour;
    const phrase: ProgressionDynamics = { mood, base, contour };
    const count = p.chords.length;
    return {
      ...p,
      dynamics: phrase,
      chords: p.chords.map((ch, i) => ({
        ...ch,
        dynamics: {
          level: ch.dynamics?.level ?? inferChordLevel(ch.roman, i, count, base, contour),
          ...(ch.dynamics?.contour ? { contour: ch.dynamics.contour } : {}),
          ...(ch.dynamics?.accent ? { accent: true } : {}),
        },
      })),
    };
  });

export const NEO_SOUL_PACK: Progression[] = withDynamics(
  withArrangement(withGroove(withKeys(NSX), GROOVE_BY_CATEGORY.nsx))
);

export const BUILTIN_PROGRESSIONS: Progression[] = [
  ...withDynamics(withArrangement(withGroove(withKeys(RNB), GROOVE_BY_CATEGORY.rnb))),
  ...withDynamics(withArrangement(withGroove(withKeys(CLS), GROOVE_BY_CATEGORY.cls))),
  ...withDynamics(withArrangement(withGroove(withKeys(POP), GROOVE_BY_CATEGORY.pop))),
  ...withDynamics(withArrangement(withGroove(withKeys(CLX), GROOVE_BY_CATEGORY.clx))),
  ...withDynamics(withGroove(withKeys(JPP), GROOVE_BY_CATEGORY.jpp)),
];
