/**
 * 有限音域下的根音兜底（25 / 37 键控制器）。
 *
 * 问题：toChord 生成的左手根音可能落在实体键盘之外；宽松判定仍把根音音级列为必需，
 * 视觉上也把目标高亮在弹不到的键上，于是"看得见提示却弹不到、弹不出就判不过"。
 * 本模块在目标生成阶段一次性算出可弹版本，判定阶段只读预计算结果，不为每次按键增加开销。
 *
 * 策略优先级（先到先用，和声代价递增）：
 *  1. foldRoot —— 仅低音（根音或斜杠低音）越界：±12 折进音域，和弦其余音不动；和声完全不变。
 *  2. foldAll  —— 多个音越界：逐个折进音域，冲突时尝试相邻八度；音级集合不变、和声不变。
 *  3. invert   —— 低音折叠后与右手撞键且无空余八度：改用和弦内另一音（优先五度）作低音，
 *                即自动转位；音级集合不变，辅助行标注替代低音。
 *  4. omitRoot —— 以上都不可行：根音从"必需音级"移除但保留在"允许音级"，
 *                仍要求三度（定义大小调）在场；这是爵士 comping 的常见做法。
 *
 * 关闭兜底（enabled=false）时原样返回，退回旧的"强制宽松"行为。
 */
import { mod12 } from './theory';

export type KeyboardSize = 25 | 37 | 49 | 61 | 88;
export interface KbRange {
  low: number;
  high: number;
}

export type FallbackKind = 'none' | 'foldRoot' | 'foldAll' | 'invert' | 'omitRoot';

export interface FallbackInput {
  lh: number[];
  rh: number[];
  rootPc: number;
  bassPc: number | null;
  range: KbRange;
  enabled: boolean;
}

export interface FallbackResult {
  lh: number[];
  rh: number[];
  /** 达成判定必须出现的音级（省略根音时不含根音） */
  requiredPcs: Set<number>;
  /** 允许出现且不报错的音级（始终包含被省略的根音） */
  allowedPcs: Set<number>;
  kind: FallbackKind;
  /** 说明文案的符号键，交给 t() 翻译后展示 */
  noteKey: string;
  /** 转位替代低音的音级；null 表示无替代 */
  substitutedBassPc: number | null;
}

/** 在音域内找一个与 occupied 不冲突的同音级音，优先靠近原始音高 */
function placeInRange(
  note: number,
  range: KbRange,
  occupied: Set<number>
): number | null {
  const candidates: number[] = [];
  for (let m = range.low; m <= range.high; m++) {
    if (mod12(m) === mod12(note)) candidates.push(m);
  }
  candidates.sort((a, b) => Math.abs(a - note) - Math.abs(b - note));
  for (const m of candidates) if (!occupied.has(m)) return m;
  return null;
}

export function applyRangeFallback(input: FallbackInput): FallbackResult {
  const { lh, rh, rootPc, bassPc, range, enabled } = input;
  const all = [...lh, ...rh];
  const basePcs = new Set(all.map(mod12));
  const base: FallbackResult = {
    lh,
    rh,
    requiredPcs: basePcs,
    allowedPcs: new Set(basePcs),
    kind: 'none',
    noteKey: '',
    substitutedBassPc: null,
  };
  const inRange = (m: number): boolean => m >= range.low && m <= range.high;

  if (!enabled || all.every(inRange)) return base;

  const occupiedRh = new Set(rh.filter(inRange));

  // P1：只有低音（根音或斜杠低音）越界，单独折叠它
  const outsideLh = lh.filter((m) => !inRange(m));
  const outsideRh = rh.filter((m) => !inRange(m));
  if (outsideLh.length > 0 && outsideRh.length === 0 && outsideLh.length === lh.length) {
    const folded: number[] = [];
    let ok = true;
    for (const m of lh) {
      if (inRange(m)) {
        folded.push(m);
        continue;
      }
      const spot = placeInRange(m, range, occupiedRh);
      if (spot === null) {
        ok = false;
        break;
      }
      occupiedRh.add(spot);
      folded.push(spot);
    }
    if (ok && folded.every(inRange)) {
      return {
        ...base,
        lh: folded,
        kind: 'foldRoot',
        noteKey: 'app.root-folded-into-playable',
      };
    }
  }

  // P2：多个音越界——逐个找同音级空位，保持所有音符（含八度叠置）
  const occupied = new Set<number>();
  const foldLh: number[] = [];
  const foldRh: number[] = [];
  let foldOk = true;
  for (const m of lh) {
    const spot = inRange(m) && !occupied.has(m) ? m : placeInRange(m, range, occupied);
    if (spot === null) { foldOk = false; break; }
    occupied.add(spot);
    foldLh.push(spot);
  }
  if (foldOk) {
    for (const m of rh) {
      const spot = inRange(m) && !occupied.has(m) ? m : placeInRange(m, range, occupied);
      if (spot === null) { foldOk = false; break; }
      occupied.add(spot);
      foldRh.push(spot);
    }
  }
  if (foldOk && foldLh.length === lh.length && foldRh.length === rh.length) {
    return {
      ...base,
      lh: foldLh,
      rh: foldRh,
      kind: 'foldAll',
      noteKey: 'app.chord-folded-into-playable',
    };
  }

  // P3：低音找不到空位——用和弦内另一音替代低音（自动转位）
  const fifthPc = mod12(rootPc + 7);
  const thirdPc = basePcs.has(mod12(rootPc + 4)) ? mod12(rootPc + 4) : mod12(rootPc + 3);
  const rank = (pc: number): number => (pc === fifthPc ? 0 : pc === thirdPc ? 1 : 2);
  const bassCandidates = [...basePcs]
    .filter((pc) => pc !== rootPc && pc !== bassPc)
    .sort((a, b) => rank(a) - rank(b));
  for (const pc of bassCandidates) {
    for (let substitute = range.low; substitute <= range.high; substitute++) {
      if (mod12(substitute) !== pc || occupiedRh.has(substitute)) continue;
      const invertedLh = lh.map((m) => (inRange(m) ? m : substitute));
      if (invertedLh.every(inRange) && new Set(invertedLh).size === new Set(lh).size) {
        return {
          ...base,
          lh: invertedLh,
          kind: 'invert',
          noteKey: 'app.root-out-of-reach',
          substitutedBassPc: pc,
        };
      }
    }
  }

  // P4：根音省略——仍允许弹根音，但达成只要求其余音级（必须保留三度）
  const required = new Set([...basePcs].filter((pc) => pc !== rootPc));
  if (required.size >= 3 && required.has(thirdPc)) {
    return {
      ...base,
      requiredPcs: required,
      kind: 'omitRoot',
      noteKey: 'app.root-out-of-range',
    };
  }

  // 极端情况：连三度都无法保留，原样返回并沿用旧的强制宽松
  return base;
}
