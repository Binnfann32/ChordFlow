/**
 * 全局硬性限制常量。
 *
 * 这些值是单一事实来源（single source of truth），一经定义即冻结：
 * 任何运行时逻辑、用户配置、导入文件都不得动态调整这里的上下限，
 * 只能通过 clampBpm() 把外部输入收敛到合法区间。
 */

/**
 * 和弦 / 音符检测判定窗口（单位：毫秒）。
 *
 * 判定链：最后一次键事件 → 等待 DEBOUNCE_MS 聚合 → 音符集合达标 →
 *         等待 HOLD_MS 保持 → onAchieved() 真正记为达成。
 *
 * 失效临界（和弦进行跟练、按拍推进场景）：
 * - 4/4 拍单拍时长 T = 60000 / BPM ms；判定链 W = 150 ms。
 * - 当 W >= T 时判定会跨越下一拍，抢拍的新键事件会重置聚合窗口，
 *   导致保持计时被反复取消、判定与节拍推进错位。
 * - 临界 BPM = 60000 / 150 = 400；160 BPM 时 T = 375 ms，
 *   W 仅占 40%，余量 225 ms，因此 BPM_LIMIT.MAX 固定为 160 有充分余量。
 * - 拍号分母为 8 时单拍 T = 30000 / BPM ms，理论临界降至 ≈ 200 BPM，
 *   仍远高于 160；内置曲库均为 4/4，编辑器可选 6/8、7/8、9/8 时
 *   判定链同样落在单拍内。
 */
export const DETECTION_WINDOW = Object.freeze({
  /** 键事件聚合（防抖）窗口：等待手指落稳后再比对音符集合 */
  DEBOUNCE_MS: 50,
  /** 判定达成后的保持窗口：集合持续达标才真正记为达成 */
  HOLD_MS: 100,
  /** 判定链总长 = DEBOUNCE_MS + HOLD_MS */
  TOTAL_MS: 150,
} as const);

/** BPM 硬性上下限：冻结后不可被配置、导入或运行时逻辑动态调整 */
export const BPM_LIMIT = Object.freeze({
  MIN: 40,
  MAX: 160,
} as const);

/**
 * 把任意 BPM 输入收敛到硬限制区间。
 * 非有限值回退到 fallback（默认下限），小数四舍五入。
 * 这是全项目唯一允许产生合法 BPM 的入口。
 */
export function clampBpm(value: number, fallback: number = BPM_LIMIT.MIN): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(BPM_LIMIT.MAX, Math.max(BPM_LIMIT.MIN, n));
}
