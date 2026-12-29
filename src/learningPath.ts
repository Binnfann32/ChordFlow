/**
 * 上手体验与进阶路径：首次新手的对比式教学序列、回归用户的复习队列、
 * 五级关卡定义与门禁计算。本模块只做数据/计算，不触碰 DOM 与音频。
 */
import { buildReport, masteryOf, statsSnapshot, type MasteryInfo } from './stats';
import { nameToPc } from './theory';
import { CHORD_QUALITIES, QUALITY_CATALOG, type DifficultyTier } from './chordCatalog';

/** 新手对比式序列：固定根音上「明亮 → 暗 → 悬浮 → 挂留 → 收束」，再重复一轮巩固 */
export interface TeachingStep {
  quality: string;
  rootPc: number;
}

/**
 * 新手指型分组序列：同指型和弦连续练，不交叉穿插。
 * 指型标签不在这里硬编码——由调用方用 fingeringFor + fingeringShape 从实际解析出的
 * 和弦推导（见 app.ts teachShapeLabel），保证教学标签与实时指法永远同源；
 * 这里只固定「先练哪种手型、再练哪种」的顺序。
 */
const TEACHING_STEPS: TeachingStep[] = [
  // 组 1：双手三音标准手型（C 根音）
  { quality: 'maj', rootPc: 0 },
  { quality: 'm', rootPc: 0 },
  // 组 2：二度手型
  { quality: 'sus2', rootPc: 0 },
  // 组 3：四度手型
  { quality: 'sus4', rootPc: 0 },
  // 组 4：左手单音支撑（G / F 根音）
  { quality: 'maj', rootPc: 7 },
  { quality: 'm', rootPc: 7 },
  { quality: 'maj', rootPc: 5 },
  { quality: 'm', rootPc: 5 },
  // 组 5
  { quality: 'sus4', rootPc: 7 },
  { quality: 'sus4', rootPc: 5 },
  // 组 6
  { quality: 'sus2', rootPc: 7 },
  { quality: 'sus2', rootPc: 5 },
];
/** C → G → F：先在 C 建立听感标签，再迁移到两个最常见的属/下属方向 */
export const TEACHING_TOTAL_STEPS = TEACHING_STEPS.length;

/** 第几个教学步 → 具体的品质、根音与指型标签 */
export function teachingStepAt(index: number): TeachingStep {
  const i = ((index % TEACHING_TOTAL_STEPS) + TEACHING_TOTAL_STEPS) % TEACHING_TOTAL_STEPS;
  return TEACHING_STEPS[i];
}

/** 把教学步换算成统计单元代号（如 Cm、Gsus4） */
export function teachingUnitAt(index: number): string {
  const step = teachingStepAt(index);
  const names = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  const suffix: Record<string, string> = { maj: '', m: 'm', sus2: 'sus2', sus4: 'sus4' };
  return `${names[step.rootPc]}${suffix[step.quality] ?? ''}`;
}

/** 是否为一条全新的记录：没有任何和弦练习单元 */
export function isFirstTimeUser(): boolean {
  return Object.keys(statsSnapshot().units).length === 0;
}

/**
 * 回归用户前三题：隔天弱项优先，今日已练但未达标的次之。
 * 解析 symbol 为 rootPc + quality，供出题器直接构造目标和弦。
 */
export interface ReviewItem {
  unit: string;
  rootPc: number;
  quality: string;
}

/** 从权威品质目录生成「符号后缀 → quality id」映射；空后缀与 maj 都归到 maj */
const REVERSE_QUALITY: Record<string, string> = (() => {
  const map: Record<string, string> = { '': 'maj', maj: 'maj' };
  for (const q of QUALITY_CATALOG) map[q.label] = q.id;
  return map;
})();

export function parseUnit(unit: string): ReviewItem | null {
  const match = /^([A-G][#b]?)(.*)$/.exec(unit);
  if (!match) return null;
  const rootPc = nameToPc(match[1]);
  if (rootPc === null) return null;
  // 先整体匹配后缀，避免把 C6/9 的「6/9」误当斜杠低音；再回退去掉斜杠低音
  let quality = REVERSE_QUALITY[match[2]];
  if (!quality && unit.includes('/')) {
    const clean = unit.split('/')[0];
    const base = /^([A-G][#b]?)(.*)$/.exec(clean);
    if (base) quality = REVERSE_QUALITY[base[2]];
  }
  // 未知品质直接丢弃，避免 resolveChord 生成空和弦导致首屏空白
  if (!quality || !CHORD_QUALITIES[quality]) return null;
  return { unit, rootPc, quality };
}

/** 供回归用户启动时的前 N 题：弱项优先 + 今日未达标补练 */
export function buildReviewQueue(limit = 3): ReviewItem[] {
  const report = buildReport();
  const stale = [...report.weakest, ...report.recommendations]
    .filter((m: MasteryInfo) => !m.fresh && m.attempts > 0)
    .sort((a, b) => a.value - b.value);
  const freshIncomplete = report.weakest.filter((m: MasteryInfo) => m.fresh && m.value < 70);
  const units = [...stale, ...freshIncomplete].map((m) => m.unit);
  const seen = new Set<string>();
  const result: ReviewItem[] = [];
  for (const unit of units) {
    if (seen.has(unit)) continue;
    seen.add(unit);
    const parsed = parseUnit(unit);
    if (parsed) result.push(parsed);
    if (result.length >= limit) break;
  }
  return result;
}

/** 五级进阶关卡：以掌握度/行为为门禁，但只做推荐提示，不锁功能 */
export interface StageDef {
  id: number;
  title: string;
  hint: string;
  tier: DifficultyTier;
  /** 需要掌握度 >70 的和弦代号；为空时用行为型门禁 */
  units: string[];
  /** 行为型门禁：需要连对题数 / 打卡天数 */
  streakDays?: number;
}

export const STAGES: StageDef[] = [
  { id: 1, title: '四种基础色彩', hint: '固定 C：大、小、挂留、回到大', tier: 'beginner',
    units: ['C', 'Cm', 'Csus4', 'Csus2'] },
  { id: 2, title: '十二调漫游', hint: '守住色彩 · 走根音，扫完 12 个调', tier: 'intermediate', units: [] },
  { id: 3, title: '手型与听觉', hint: '手型变换 + 盲听，脱离键位看谱', tier: 'intermediate', units: [] },
  { id: 4, title: '进行与节奏', hint: '进行模式加节拍，连续 3 遍干净循环', tier: 'expert', units: [] },
  { id: 5, title: '当代 R&B 究极包', hint: '完成打卡，连胜 3 天解锁 10 套隐藏进行', tier: 'expert',
    units: [], streakDays: 3 },
];

/** 当前关卡：从第一关开始，取第一个尚未达标的关卡 */
export function currentStageIndex(stats = buildReport()): number {
  for (let i = 0; i < STAGES.length; i++) {
    const stage = STAGES[i];
    if (stage.units.length > 0) {
      const mastered = stage.units.every((u) => masteryOf(u).value > 70);
      if (!mastered) return i;
    } else if (stage.streakDays) {
      if (stats.streak < stage.streakDays) return i;
    } else {
      // 行为型关卡（2/3/4）：以练习单元覆盖广度作为近似门禁，
      // 未达标则停在该关，避免直接跳到最终关。
      const units = statsSnapshot().units;
      if (Object.keys(units).length < (i + 1) * 4) return i;
    }
  }
  return STAGES.length - 1;
}

/** 下一关还差哪几个和弦（用户可见的明确目标） */
export function stageGap(stageIndex: number): string[] {
  const stage = STAGES[stageIndex];
  if (!stage) return [];
  return stage.units.filter((u) => masteryOf(u).value <= 70);
}
