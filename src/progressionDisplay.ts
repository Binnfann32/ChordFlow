/**
 * 进行显示折叠：把相邻「显示身份」相同的和弦并成一个视觉单位。
 * 只影响展示（轮盘胶囊、拍数比例条），不改练习与编辑的底层分段，
 * 因此拍子计时、逐段判定与二次拆分都保持原样。
 */

export interface DisplayGroup<T> {
  items: T[];
  firstIndex: number;
  key: string;
}

export interface CollapsedDisplay<T> {
  groups: DisplayGroup<T>[];
  /** 原始和弦索引 → 合并后显示组索引 */
  indexToGroup: number[];
}

export function collapseAdjacent<T>(
  items: T[],
  keyOf: (item: T, index: number) => string
): CollapsedDisplay<T> {
  const groups: DisplayGroup<T>[] = [];
  const indexToGroup: number[] = [];
  items.forEach((item, i) => {
    const key = keyOf(item, i);
    const last = groups[groups.length - 1];
    if (last && last.key === key) {
      last.items.push(item);
    } else {
      groups.push({ items: [item], firstIndex: i, key });
    }
    indexToGroup[i] = groups.length - 1;
  });
  return { groups, indexToGroup };
}
