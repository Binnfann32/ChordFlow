/**
 * 虚拟钢琴键盘组件（高对比实体层，第三层景深）。
 * - 25 键（C3–C5）/ 37 键（C3–C6）/ 49 键（C2–C6）/ 61 键（C2–C7）/ 88 键（A0–C8）五档视口；
 * - 左手钴蓝 / 右手松石绿双色目标高亮 + 音名标注；
 * - 下一和弦虚线预提示、按错朱红警示、按对翠绿确认光效；
 * - C4 中央锚点常驻小圆点。
 */
import { midiToName } from './theory';

export interface KbRange {
  low: number;
  high: number;
}

export const KEYBOARD_RANGES: Record<25 | 37 | 49 | 61 | 88, KbRange> = {
  25: { low: 48, high: 72 }, // C3 – C5：25 键迷你控制器常见音域（两个八度）
  37: { low: 48, high: 84 }, // C3 – C6：标准 37 键控制器实际音域（与实体键盘一一对应）
  49: { low: 36, high: 84 }, // C2 – C6：标准 49 键控制器实际音域（消除 61 视图右侧死键区）
  61: { low: 36, high: 96 }, // C2 – C7：5 个八度 = 36 白键 + 25 黑键 = 61 键
  88: { low: 21, high: 108 }, // A0 – C8
};

const BLACK_PCS = new Set([1, 3, 6, 8, 10]);

export class Keyboard {
  private container: HTMLElement;
  private keys = new Map<number, HTMLElement>();
  private whiteCount = 0;
  private onPointerNote: ((midi: number, down: boolean, event?: PointerEvent) => void) | null = null;
  private currentTarget: { lh: number[]; rh: number[] } | null = null;
  private nextVisible = false;
  /** 预告键的 MIDI 集合（setNext 写入）；用来判断按住的目标键里哪些「不属于下一和弦、该松手」 */
  private nextSet = new Set<number>();
  /** 上次触发交接动画的目标签名；仅在目标音集合变化时播放，避免重绘误触发 */
  private lastFlowSignature = '';
  /** 上一次真实显示过的目标。app.ts 会先 clearAllMarks() 再 setTarget()，届时
   *  currentTarget 已被清空，交接动画必须靠这份独立快照才知道"旧和弦是谁" */
  private lastShown: { lh: number[]; rh: number[] } | null = null;
  /** 当前生效 BPM：换和弦动效时长按它的拍长推算。app 写顶栏 BPM，跟弹写 activeBpm × 速度 */
  private tempo = 96;
  private handoverTimers: number[] = [];
  /** 本轮交接涉及的琴键；上一轮收敛清理时用它判断该不该跳过着色 */
  private handoverEls = new Set<HTMLElement>();
  /** 上一屏虚线预告的签名，仅对"新出现"的预告键播放一次呼吸 */
  private lastNextSignature = '';
  /** 当前渲染的音域，自由弹奏按它把"越往高音越淡"换算成 0~1 的浓度 */
  private range: KbRange = KEYBOARD_RANGES[37];

  constructor(container: HTMLElement) {
    this.container = container;
    this.syncNextBreath();
  }

  setPointerHandler(fn: (midi: number, down: boolean, event?: PointerEvent) => void): void {
    this.onPointerNote = fn;
  }

  /** 键盘整体禁用态（启动音乐播放期间置灰并阻断指针交互） */
  setDisabled(on: boolean): void {
    this.container.classList.toggle('disabled', on);
    if (on) {
      this.container
        .querySelectorAll('.key.pressed, .key.release-cue')
        .forEach((el) => el.classList.remove('pressed', 'release-cue'));
    }
  }

  /**
   * 写入当前生效 BPM，仅影响换和弦动效的节奏。
   * 单和弦 / 和弦进行 / 演示传顶栏 BPM；跟弹传 activeBpm × 速度滑块（绑节拍时即顶栏 BPM）。
   */
  setTempo(bpm: number): void {
    if (Number.isFinite(bpm) && bpm > 0) this.tempo = Math.min(240, Math.max(30, bpm));
    this.syncNextBreath();
  }

  /**
   * 预告光框与松手提示的呼吸周期 = 一拍（夹在 420~1400ms）：
   * 节拍器开着时倒数第二拍起亮，正好一拍亮一次、亮两下就轮换。
   */
  private syncNextBreath(): void {
    const beat = 60000 / this.tempo;
    this.container.style.setProperty('--next-breath-ms', `${Math.round(Math.min(1400, Math.max(420, beat)))}ms`);
  }

  render(size: 25 | 37 | 49 | 61 | 88): void {
    const { low, high } = KEYBOARD_RANGES[size];
    this.range = KEYBOARD_RANGES[size];
    this.clearHandoverTimers();
    this.container.innerHTML = '';
    this.keys.clear();
    this.currentTarget = null;
    this.nextVisible = false;
    this.nextSet.clear();
    this.lastFlowSignature = '';
    this.lastShown = null;
    this.lastNextSignature = '';
    this.handoverEls.clear();

    const whites: number[] = [];
    for (let m = low; m <= high; m++) {
      if (!BLACK_PCS.has(m % 12)) whites.push(m);
    }
    this.whiteCount = whites.length;
    const ww = 100 / this.whiteCount; // 单个白键宽度百分比

    for (const m of whites) {
      const el = this.createKey(m, false, whites.indexOf(m));
      this.container.appendChild(el);
    }

    // 黑键绝对定位：置于其左侧白键与右侧白键交界处
    let wIndex = -1;
    for (let m = low; m <= high; m++) {
      if (!BLACK_PCS.has(m % 12)) {
        wIndex++;
        continue;
      }
      const el = this.createKey(m, true, wIndex);
      const bw = ww * 0.62;
      el.style.width = `${bw}%`;
      el.style.left = `${(wIndex + 1) * ww - bw / 2}%`;
      this.container.appendChild(el);
    }
  }

  private createKey(midi: number, isBlack: boolean, order: number): HTMLElement {
    const el = document.createElement('div');
    el.className = `key ${isBlack ? 'black' : 'white'}`;
    el.dataset.midi = String(midi);
    if (midi === 60) {
      el.classList.add('c4-anchor');
      const dot = document.createElement('span');
      dot.className = 'anchor-dot';
      el.appendChild(dot);
      // C4 文字标签用真实子元素渲染：伪元素 ::after 会被 arp-next 呼吸框占用，
      // 两者层叠合并会导致呼吸框只覆盖键宽的一半（left:50% + inset 合并）
      const label = document.createElement('span');
      label.className = 'anchor-label';
      label.textContent = 'C4';
      el.appendChild(label);
    }
    const label = document.createElement('span');
    label.className = 'note-label';
    label.textContent = midiToName(midi);
    el.appendChild(label);
    // 波浪入场动画：从左到右逐键延迟。
    // 延迟必须走自定义属性而不是 inline animation-delay——后者优先级高于样式表，
    // 会把后续的虚线呼吸、交接等动画的延迟一起污染成 0~550ms 的错落
    // 动画挂在一次性的 .kb-born 上（播完即摘），不挂 .key 基础态：
    // 否则任何把 animation 换成 none / 别的动画的规则被摘掉时，浏览器会重播一遍出生波浪
    const bornDelay = Math.min(order * 7, 550);
    el.style.setProperty('--kb-in-delay', `${bornDelay}ms`);
    el.classList.add('kb-born');
    window.setTimeout(() => el.classList.remove('kb-born'), bornDelay + 520);

    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      // 把指针事件一并传出：调用方按落点纵向位置换算力度
      this.onPointerNote?.(midi, true, e);
    });
    el.addEventListener('pointerup', () => this.onPointerNote?.(midi, false));
    el.addEventListener('pointercancel', () => this.onPointerNote?.(midi, false));
    this.keys.set(midi, el);
    return el;
  }

  private key(midi: number): HTMLElement | undefined {
    return this.keys.get(midi);
  }

  /** 按压反馈；velocity (0-1) 控制确认光效亮度 */
  pressed(midi: number, on: boolean, velocity = 1): void {
    const el = this.key(midi);
    if (!el) return;
    el.classList.toggle('pressed', on);
    if (on) {
      el.style.setProperty('--press-intensity', String(0.35 + 0.65 * Math.min(1, Math.max(0, velocity))));
      this.syncReleaseCue(el, midi);
    } else {
      el.style.removeProperty('--press-intensity');
      el.style.removeProperty('--press-lvl');
      el.style.removeProperty('--press-tone');
      el.classList.remove('release-cue');
    }
  }

  /** 自由弹奏专用着色开关：只有这个模式下按压才是主题色分级 + 按住时长光晕 */
  setTint(on: boolean): void {
    this.container.classList.toggle('press-tint', on);
  }

  /**
   * 给仍在按住的键上色：根音最浓（1.0），同和弦的其余音淡一档，越往高音越淡。
   * rootMidi 为识别出的根音；没有识别结果时退化成「按住的最低音当根音」，
   * 保证任何时候按下都有可读的主次，而不是一片同色。
   */
  tintHeld(held: Iterable<number>, rootMidi: number | null): void {
    const notes: number[] = [];
    for (const m of held) if (this.keys.has(m)) notes.push(m);
    if (notes.length === 0) return;
    const root = rootMidi !== null && notes.includes(rootMidi) ? rootMidi : Math.min(...notes);
    const span = Math.max(1, this.range.high - this.range.low);
    for (const m of notes) {
      const el = this.keys.get(m);
      if (!el || !el.classList.contains('pressed')) continue;
      const t = Math.min(1, Math.max(0, (m - this.range.low) / span));
      // 根音只做轻微衰减，保证高音区也压得住其余音；其余音衰减更陡，让「越高越淡」看得出来
      const lvl = m === root ? 1 - 0.15 * t : 0.62 - 0.42 * t;
      el.style.setProperty('--press-lvl', lvl.toFixed(3));
    }
  }

  /** 目标键位高亮（当前和弦）；可选传入左右手指号与右手把位序号，渲染到琴键标签旁的指法徽章 */
  setTarget(
    lh: number[] | null,
    rh: number[] | null,
    lhFingers?: number[],
    rhFingers?: number[],
    rhPositions?: number[]
  ): void {
    this.clearTargetMarks();
    if (!lh || !rh) {
      this.currentTarget = null;
      this.lastFlowSignature = '';
      this.lastShown = null;
      this.clearHandover();
      return;
    }
    this.currentTarget = { lh, rh };
    const signature = `${[...lh].sort((a, b) => a - b).join(',')}|${[...rh].sort((a, b) => a - b).join(',')}`;
    const changed = signature !== this.lastFlowSignature;
    this.lastFlowSignature = signature;
    const addBadge = (midi: number, finger: number | undefined, shifted = false) => {
      if (!finger) return;
      const el = this.key(midi);
      if (!el) return;
      const badge = document.createElement('span');
      // 换把把位的起始音单独着色：同一把位内指号严格递增，回落只可能发生在换把处
      badge.className = shifted ? 'finger-badge shift' : 'finger-badge';
      badge.textContent = String(finger);
      el.appendChild(badge);
    };
    lh.forEach((m, i) => {
      this.key(m)?.classList.add('t-lh');
      addBadge(m, lhFingers?.[i]);
    });
    rh.forEach((m, i) => {
      this.key(m)?.classList.add('t-rh');
      addBadge(m, rhFingers?.[i], i > 0 && rhPositions?.[i] !== rhPositions?.[i - 1]);
    });
    // 切换到下一个和弦：旧目标灯灭退场 → 新目标从左到右点亮
    if (changed && lh.length > 0 && rh.length > 0) this.handover(this.lastShown, lh, rh);
    this.lastShown = { lh: [...lh], rh: [...rh] };
    this.syncReleaseCues();
  }

  /**
   * 交接时长按拍长（60000 / BPM）推算，不再按上次切换间隔猜档位。
   * 一拍内分配：旧键淡出约 0.30 拍，新键淡入约 0.55 拍；
   * gap 为负值 = 两段交叠（新键在旧键还没完全淡完时就开始亮起），
   * 避免先灭一片再亮一片的空档感。整段收尾约在 0.85 拍内，下一拍之前落定。
   * 上下限兜底极端 BPM。
   */
  private pickHandoverTier(): {
    exitDur: number;
    exitStep: number;
    exitCap: number;
    gap: number;
    enterDur: number;
    enterStep: number;
    enterCap: number;
    glowDur: number;
  } {
    const beat = 60000 / this.tempo;
    const exitDur = Math.min(320, Math.max(100, Math.round(beat * 0.3)));
    const enterDur = Math.min(520, Math.max(160, Math.round(beat * 0.55)));
    return {
      exitDur,
      exitStep: Math.round(beat * 0.014),
      exitCap: Math.round(beat * 0.06),
      gap: -Math.min(Math.round(exitDur * 0.55), Math.round(beat * 0.16)),
      enterDur,
      enterStep: Math.round(beat * 0.03),
      enterCap: Math.round(beat * 0.14),
      // 外光晕落定比色块淡入慢约 1.2 倍（在色块基础上再慢 2/3），保底 280ms 保证外扩可感；更高 BPM 仍按拍长跟随
      glowDur: Math.max(280, Math.round(enterDur * 20 / 9)),
    };
  }

  private clearHandoverTimers(): void {
    for (const t of this.handoverTimers) window.clearTimeout(t);
    this.handoverTimers = [];
  }

  /** 摘掉某个键上的交接相关类与变量，便于新一轮复用同一枚键 */
  private resetHandoverKey(el: HTMLElement): void {
    el.classList.remove('ho-exit', 'ho-enter', 'ho-enter-on', 'ho-settle');
    el.style.removeProperty('--ho-delay');
    el.style.removeProperty('--ho-exit-dur');
    el.style.removeProperty('--ho-enter-dur');
    el.style.removeProperty('--ho-glow-dur');
    el.style.removeProperty('--ho-exit-color');
  }

  /** 清空交接痕迹（切模式、清标记、键盘重建时调用） */
  private clearHandover(): void {
    this.clearHandoverTimers();
    this.container
      .querySelectorAll('.ho-exit, .ho-enter, .ho-enter-on, .ho-settle')
      .forEach((el) => this.resetHandoverKey(el as HTMLElement));
    this.handoverEls.clear();
  }

  /**
   * 光晕交接：旧目标整块淡出并收掉外光晕（灯灭），新目标淡入、光晕从 0 逐步扩大到静态终态（灯亮）。
   * - 色块只动目标色层（.key::before）；光晕动 box-shadow，不做键体位移/缩放；
   * - 空心虚线轮廓只属于「下一和弦预告」（.next-lh/.next-rh），交接动画不再借用，
   *   避免换和弦瞬间把当前新键画成预告虚线、和弹对后的预告抢语义；
   * - 时长按当前 tempo 的拍长推算（pickHandoverTier），换速度时跟着快慢；
   * - 错峰按音高排开（不看左右手），低音先亮、高音后亮；
   * - 新旧共用的音完全不动，共用音闪一下就是噪音；
   * - 新一轮到来时上一轮 40ms 补到终态（.ho-settle），慢动画不怕被快节奏追上。
   */
  private handover(prev: { lh: number[]; rh: number[] } | null, lh: number[], rh: number[]): void {
    // 先取消上一轮尚未触发的清理计时器：否则它会在本轮结束后触发，
    // 把本轮刚加的类一并摘掉，看起来像动画"突然没了"
    this.clearHandoverTimers();
    this.handoverEls.clear();

    // 1) 收敛上一轮：补完最后一帧再退场，不留在半空
    const stale = [...this.container.querySelectorAll<HTMLElement>('.ho-exit, .ho-enter')];
    if (stale.length > 0) {
      stale.forEach((el) => el.classList.add('ho-settle'));
      this.handoverTimers.push(
        window.setTimeout(() => {
          stale.forEach((el) => {
            if (this.handoverEls.has(el)) return; // 已被本轮接管，别把新类摘掉
            this.resetHandoverKey(el);
          });
        }, 60)
      );
    }

    if (!prev) return; // 首次出题：直接亮，不演交接

    const tier = this.pickHandoverTier();
    const prevSet = new Set([...prev.lh, ...prev.rh]);
    const nextSet = new Set([...lh, ...rh]);
    // 按音高排序 = 视觉上从左到右，这是"序列可读"的来源
    const asc = [...this.keys.entries()].sort((a, b) => a[0] - b[0]);

    let enterBase = 0;
    let exitEnd = 0;
    if (tier.exitDur > 0) {
      // 旧目标的左右手归属要在这里记下来：t-lh / t-rh 已被 clearTargetMarks 摘掉，
      // 不把颜色写进 --ho-exit-color，退场时就没有色块可退（键体会直接露底色）
      const prevLh = new Set(prev.lh);
      const exits = asc.filter(([m]) => prevSet.has(m) && !nextSet.has(m));
      exits.forEach(([m, el], i) => {
        this.resetHandoverKey(el);
        el.style.setProperty('--ho-exit-color', prevLh.has(m) ? 'var(--accent-lh)' : 'var(--accent-rh)');
        el.style.setProperty('--ho-exit-dur', `${tier.exitDur}ms`);
        el.style.setProperty('--ho-delay', `${Math.min(i * tier.exitStep, tier.exitCap)}ms`);
        el.classList.add('ho-exit');
        this.handoverEls.add(el);
      });
      enterBase = Math.max(0, tier.exitDur + tier.gap);
      exitEnd =
        tier.exitDur + Math.min(Math.max(exits.length - 1, 0) * tier.exitStep, tier.exitCap);
    }

    const enters = asc.filter(([m]) => nextSet.has(m) && !prevSet.has(m));
    enters.forEach(([, el]) => {
      this.resetHandoverKey(el);
      el.classList.add('ho-enter');
      this.handoverEls.add(el);
    });
    if (enters.length > 0) {
      void this.container.offsetWidth; // 先让起点（透明）落定，否则同一帧内改状态不会触发过渡
      enters.forEach(([, el], i) => {
        el.style.setProperty('--ho-enter-dur', `${tier.enterDur}ms`);
        el.style.setProperty('--ho-glow-dur', `${tier.glowDur}ms`);
        el.style.setProperty(
          '--ho-delay',
          `${enterBase + Math.min(i * tier.enterStep, tier.enterCap)}ms`
        );
        el.classList.add('ho-enter-on');
      });
    }

    const enterEnd =
      enters.length > 0
        ? enterBase +
          Math.min(Math.max(enters.length - 1, 0) * tier.enterStep, tier.enterCap) +
          Math.max(tier.enterDur, tier.glowDur)
        : 0;
    const total = Math.max(exitEnd, enterEnd);
    if (total > 0) this.handoverTimers.push(window.setTimeout(() => this.clearHandover(), total + 120));
  }

  /**
   * 松手提示：预告亮着（.next-lh / .next-rh 在场）时，仍按着的「当前目标和弦」键里
   * 不属于下一个和弦的那些，标成 release-cue —— 键面有光往上浮起再散掉（CSS 循环），
   * 提醒抬手松键，别把现在的和弦按进下一拍（否则换和弦后会被判成目标外音）。
   * 与下一个和弦共用的音不用抬，不标。
   */
  private syncReleaseCue(el: HTMLElement, midi: number): void {
    const cue =
      this.nextSet.size > 0 &&
      el.classList.contains('pressed') &&
      (el.classList.contains('t-lh') || el.classList.contains('t-rh')) &&
      !this.nextSet.has(midi);
    el.classList.toggle('release-cue', cue);
  }

  private syncReleaseCues(): void {
    for (const [midi, el] of this.keys) this.syncReleaseCue(el, midi);
  }

  /** 下一和弦虚线预提示（metronome 开启时的最后 1 拍，或关闭时常驻） */
  setNext(lh: number[] | null, rh: number[] | null): void {
    this.container.querySelectorAll('.key.next-lh, .key.next-rh, .key.next-fresh').forEach((el) => {
      el.classList.remove('next-lh', 'next-rh', 'next-fresh');
    });
    if (!lh || !rh) {
      this.lastNextSignature = '';
      this.nextVisible = false;
      this.nextSet.clear();
      this.syncReleaseCues();
      return;
    }
    const sig = `${[...lh].sort((a, b) => a - b).join(',')}|${[...rh].sort((a, b) => a - b).join(',')}`;
    // 只在预告目标真的变了才播首次提亮：同一目标被反复 setNext（重绘、计时器回调）不该闪
    const fresh = sig !== this.lastNextSignature;
    this.lastNextSignature = sig;
    this.nextVisible = true;
    this.nextSet = new Set([...lh, ...rh]);

    const touched: HTMLElement[] = [];
    for (const m of lh) {
      const el = this.key(m);
      if (!el) continue;
      el.classList.add('next-lh');
      touched.push(el);
    }
    for (const m of rh) {
      const el = this.key(m);
      if (!el) continue;
      el.classList.add('next-rh');
      touched.push(el);
    }
    this.syncReleaseCues();
    if (!fresh) return;
    // 空心虚线已经是"下一个"的既有语义，这里只让它"出现"这件事被看见：
    // 一次描边提亮（next-fresh），随后交给按拍长循环的持续呼吸（nextPreviewBreath）
    for (const el of touched) {
      el.classList.add('next-fresh');
      window.setTimeout(() => el.classList.remove('next-fresh'), 340);
    }
  }

  error(midi: number, on: boolean): void {
    this.key(midi)?.classList.toggle('error', on);
  }

  /** 加花/经过音观察态：浅色虚线外框，不显示错音红 */
  passing(midi: number, on: boolean): void {
    this.key(midi)?.classList.toggle('passing', on);
  }

  clearPassing(): void {
    this.container.querySelectorAll('.key.passing').forEach((el) => el.classList.remove('passing'));
  }

  /** 清除所有错音红罩（切模式、停止播放时调用） */
  clearErrors(): void {
    this.container.querySelectorAll('.key.error').forEach((el) => el.classList.remove('error'));
  }

  /**
   * 跟弹的判定进度（待弹 / 已弹对 / 错和弦）不再染色到琴键：
   * 黄→绿→红全部由钢琴卷帘承载，琴键只保留左右手主题色、指法徽章与错音红罩。
   */

  /** 分解练习：呼吸高亮"下一个该弹的键"（惩罚期导航） */
  setArpNext(midi: number | null): void {
    if (this.arpNextEl) {
      this.arpNextEl.classList.remove('arp-next');
      this.arpNextEl = null;
    }
    if (midi === null) return;
    const el = this.key(midi);
    if (el) {
      el.classList.add('arp-next');
      this.arpNextEl = el;
    }
  }

  private arpNextEl: HTMLElement | null = null;

  /** 分解练习：当前遍已弹对的音，音名用主题色胶囊覆盖（弹错或完成一遍即清空） */
  setArpDone(midis: number[]): void {
    this.container.querySelectorAll('.key.arp-done').forEach((el) => el.classList.remove('arp-done'));
    for (const m of midis) this.key(m)?.classList.add('arp-done');
  }

  /**
   * 分解练习一遍完成：光点从左到右扫过琴键一圈，提示"再来一遍"。
   * 用伪元素承载动效，不触碰按键自身的 animationDelay（入场动画占用）。
   */
  sweepRound(midis: number[]): void {
    const keys = [...this.keys.values()].sort(
      (a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left
    );
    const target = new Set(midis);
    keys.forEach((el, i) => {
      if (!target.has(Number(el.dataset.midi))) return;
      el.classList.remove('arp-sweep');
      void el.offsetWidth;
      el.style.setProperty('--sweep-delay', `${i * 10}ms`);
      el.classList.add('arp-sweep');
      window.setTimeout(() => el.classList.remove('arp-sweep'), 380 + i * 10);
    });
  }

  /** 达成确认：目标键位泛起翠绿光晕 */
  setSuccess(on: boolean): void {
    if (!this.currentTarget) return;
    for (const m of [...this.currentTarget.lh, ...this.currentTarget.rh]) {
      this.key(m)?.classList.toggle('success', on);
    }
  }

  clearTargetMarks(): void {
    this.container.querySelectorAll('.finger-badge').forEach((el) => el.remove());
    this.container
      .querySelectorAll('.key.t-lh, .key.t-rh, .key.success, .key.release-cue')
      .forEach((el) => {
        el.classList.remove('t-lh', 't-rh', 'success', 'release-cue');
      });
  }

  clearAllMarks(): void {
    this.clearHandover();
    this.lastNextSignature = '';
    this.nextVisible = false;
    this.nextSet.clear();
    this.container.querySelectorAll('.finger-badge').forEach((el) => el.remove());
    this.container.querySelectorAll('.key').forEach((el) => {
      el.classList.remove(
        't-lh',
        't-rh',
        'next-lh',
        'next-rh',
        'next-fresh',
        'release-cue',
        'pressed',
        'error',
        'passing',
        'success',
        'arp-done'
      );
    });
    this.currentTarget = null;
    // 注意：不清 lastShown。app.ts 每次换和弦都是
    // 先 clearAllMarks() 再 setTarget()，它必须在清标记后存活，
    // 否则交接动画永远拿不到"旧和弦是谁"
  }

  /**
   * 训练手位聚光：可达音域之外的琴键淡显（降低视觉噪音，大规格视图下
   * 一眼锁定"弹这里"；淡显键仍可点击发声，自由弹奏不受影响）
   */
  setUsableRange(low: number | null, high: number | null): void {
    for (const [m, el] of this.keys) {
      el.classList.toggle('dimmed', low !== null && high !== null && (m < low || m > high));
    }
  }
}
