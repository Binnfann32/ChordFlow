/**
 * 识谱练习视图：用 VexFlow 5 渲染谱面，支持当前音符高亮、已弹对淡出、错误闪红。
 *
 * 设计约束：
 * - 单行小节流：每个小节等宽横向排列，容器横向滚动，宽度随视口自适应。
 * - 当前音进入小节最后两拍时，提前把下一小节开头带入视口。
 * - 浮层内禁止嵌套卡片：谱面容器是纯 SVG，无底色/圆角/阴影。
 * - VexFlow 体积约 790KB gzip，故动态 import 拆成独立 chunk，仅进入识谱模式时加载。
 */

import { DURATION_BEATS, type ScoreExercise, type ScoreNote } from './scoreParser';

/** VexFlow 模块类型（动态加载） */
type VexFlowModule = typeof import('vexflow');

/** 每个音符的 DOM 标识类，便于按索引定位 SVG 节点 */
const NOTE_CLASS = 'score-note-idx';

export interface ScoreRenderOptions {
  currentIndex: number;
  passedIndices: Set<number>;
  errorIndex: number;
}

/** 光带反馈选项：L1 确认、错音红条、L2 完整时值三类共用同一套 DOM。 */
export interface ScoreFillOptions {
  /** 初始即为错误态：红色反馈，不走绿色进度 */
  error?: boolean;
  /** 确认反馈：满格后自动淡出，不等待松键判定 */
  confirmOnly?: boolean;
}

export class ScoreView {
  private container: HTMLElement;
  private exercise: ScoreExercise | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private div: HTMLDivElement;
  /** 动态加载的 VexFlow 模块；加载完成前 render 静默跳过 */
  private vf: VexFlowModule | null = null;
  /** 最近一次高亮状态，VexFlow 就绪后补应用 */
  private lastHighlights: ScoreRenderOptions | null = null;
  /** 单行横向谱面的小节起点（SVG 坐标）；音符 x 每次从 DOM 实时读取 */
  private measureStartXs: number[] = [];
  /** 只在当前音变化时滚动，避免错误重试等高亮刷新反复重置视口 */
  private lastScrollIndex = -1;
  /** 平滑滚动期间的校正帧：快速连续弹奏会打断上一段动画，需持续把当前音拉回中心区 */
  private scrollGuardRaf = 0;

  // ---- 时值光带（L2 时值反馈）：独立 DOM，不触碰 VexFlow 音符几何 ----
  private fillRaf = 0;
  private fillBar: HTMLElement | null = null;
  private fillStart = 0;
  private fillDuration = 0;
  private fillFullFired = false;
  private fillOverdueFired = false;
  private fillPhase = ''; // 当前色彩阶段：short / mid / overdue，用于触发变色脉冲
  /** VexFlow 尚未渲染完成时暂存的光带请求，render 后补播 */
  private pendingFill: {
    index: number;
    durationMs: number;
    onFull: () => void;
    onOverdue: () => void;
    options: ScoreFillOptions;
  } | null = null;

  constructor(container: HTMLElement) {
    this.container = container;
    this.div = document.createElement('div');
    this.div.className = 'score-svg-host';
    container.appendChild(this.div);
    this.resizeObserver = new ResizeObserver(() => this.render());
    this.resizeObserver.observe(container);
    // 动态加载 VexFlow：首屏 bundle 不含这 ~790KB。
    // VexFlow 5 的符头是 SMuFL 字体字形，必须先加载本地 Bravura 再渲染，否则只剩符干。
    import('vexflow').then(async (mod) => {
      this.vf = mod;
      try {
        await document.fonts.load('40px Bravura');
        await document.fonts.ready;
      } catch {
        // 字体加载失败时仍渲染（降级为符干可见），不阻断识谱模式
      }
      this.render();
      if (this.lastHighlights) this.updateHighlights(this.lastHighlights);
    });
  }

  setExercise(exercise: ScoreExercise | null): void {
    this.stopFill();
    this.exercise = exercise;
    this.lastScrollIndex = -1;
    this.render();
  }

  /** 只更新高亮态，不重绘整谱；当前音变化时同步横向滚动视口 */
  updateHighlights(opts: ScoreRenderOptions): void {
    this.lastHighlights = opts;
    const nodes = this.div.querySelectorAll<SVGElement>(`.${NOTE_CLASS}`);
    nodes.forEach((node) => {
      const idx = Number(node.dataset.idx ?? -1);
      node.classList.toggle('is-current', idx === opts.currentIndex);
      node.classList.toggle('is-passed', opts.passedIndices.has(idx));
      node.classList.toggle('is-error', idx === opts.errorIndex);
    });
    if (opts.currentIndex !== this.lastScrollIndex) {
      this.lastScrollIndex = opts.currentIndex;
      this.scrollToCurrent(opts.currentIndex);
    }
  }

  /**
   * 开始光带反馈：L2 映射按住时长，L1 / 错音用短确认条。
   * 光带是独立 DOM，不触碰 VexFlow 音符几何；谱面尚未渲染时暂存，render 后补播。
   */
  startFill(
    index: number,
    durationMs: number,
    onFull: () => void,
    onOverdue: () => void,
    options: ScoreFillOptions = {}
  ): void {
    this.stopFill();
    const request = { index, durationMs, onFull, onOverdue, options };
    const node = this.div.querySelector<SVGGElement>(`.${NOTE_CLASS}[data-idx="${index}"]`);
    if (!node) {
      this.pendingFill = request;
      return;
    }
    // 先瞬时对齐当前音：平滑滚动未结束时测量会导致状态条错位。
    // 错误反馈不在此滚动：弹错应由 rollbackTo() 统一回滚，避免把视口继续往前拉。
    if (!options.error) this.scrollToCurrent(index, 'auto');
    const containerBox = this.container.getBoundingClientRect();
    const anchor = this.noteAnchor(node);
    const noteBox = anchor.hit;
    if (!noteBox.width) {
      this.pendingFill = request;
      return;
    }

    const bar = document.createElement('div');
    bar.className = 'score-time-bar';
    if (options.error) bar.classList.add('is-error');
    // 容器可横向滚动：先按视口钳制，再补回 scrollLeft 得到内容坐标
    const barWidth = 72;
    const noteCenter = anchor.headX - containerBox.left;
    const below = noteBox.bottom - containerBox.top + 4;
    const topInView = below + 10 <= containerBox.height
      ? below
      : Math.max(2, noteBox.top - containerBox.top - 12);
    bar.style.width = `${barWidth}px`;
    bar.style.left = `${Math.max(2, Math.min(noteCenter - barWidth / 2, containerBox.width - barWidth - 2)) + this.container.scrollLeft}px`;
    bar.style.top = `${topInView + this.container.scrollTop}px`;
    bar.innerHTML =
      '<span class="score-time-bar-track"></span>' +
      '<span class="score-time-bar-fill"></span>';
    this.container.appendChild(bar);

    this.fillBar = bar;
    this.fillStart = performance.now();
    this.fillDuration = Math.max(1, durationMs);
    this.fillFullFired = false;
    this.fillOverdueFired = false;
    this.fillPhase = '';

    const tickFill = (now: number) => {
      if (!this.fillBar) return;
      // rAF 帧起点可能早于 startFill 时刻，钳到 0 避免负进度
      const ratio = Math.max(0, (now - this.fillStart) / this.fillDuration);
      const visual = Math.min(1, ratio);
      this.fillBar.style.setProperty('--progress-pct', `${(visual * 100).toFixed(2)}%`);

      // 即时三态反馈：太短(<0.72) 低饱和青 / 适中(0.72~1.35) 绿 / 太长(>=1.35) 红。
      // 变色判定提前到 0.72，并在阶段切换时给一次明度脉冲，让反馈更可察觉。
      if (!options.error && !options.confirmOnly) {
        const phase = ratio < 0.72 ? 'short' : 'mid';
        if (phase !== this.fillPhase) {
          this.fillPhase = phase;
          this.pulseFillColor();
        }
        this.fillBar.classList.toggle('is-short', phase === 'short');
        this.fillBar.classList.toggle('is-near-full', phase === 'mid');
      }

      if (ratio >= 1 && !this.fillFullFired) {
        this.fillFullFired = true;
        if (options.confirmOnly) {
          this.finishFill(!options.error);
          return;
        }
        this.fillBar.classList.add('is-full');
        onFull();
      }
      if (!options.confirmOnly && !options.error && ratio >= 1.35 && !this.fillOverdueFired) {
        this.fillOverdueFired = true;
        this.fillPhase = 'overdue';
        this.pulseFillColor();
        this.fillBar.classList.remove('is-short', 'is-near-full', 'is-full');
        this.fillBar.classList.add('is-overdue');
        onOverdue();
        return; // 超时停帧，保持红色，等松键
      }
      if (ratio < 1.35) this.fillRaf = requestAnimationFrame(tickFill);
    };
    this.fillRaf = requestAnimationFrame(tickFill);
  }

  /** 状态切换时重播一次明度脉冲（重排强制动画重启） */
  private pulseFillColor(): void {
    const bar = this.fillBar;
    if (!bar) return;
    bar.classList.remove('is-color-shift');
    void bar.offsetWidth;
    bar.classList.add('is-color-shift');
  }

  /** 松键判定结果：成功变绿淡出，失败变红淡出 */
  finishFill(success: boolean): void {
    if (!this.fillBar) return;
    if (this.fillRaf) cancelAnimationFrame(this.fillRaf);
    this.fillRaf = 0;
    this.fillBar.classList.remove('is-full', 'is-overdue', 'is-error', 'is-near-full', 'is-short', 'is-color-shift');
    this.fillBar.classList.add(success ? 'is-success' : 'is-fail');
    const bar = this.fillBar;
    this.fillBar = null;
    window.setTimeout(() => bar.remove(), 480);
    this.fillFullFired = false;
    this.fillOverdueFired = false;
  }

  /** 无判定地停止（如重绘、切谱）：立即移除光带。render 重绘时保留待补播请求。 */
  stopFill(clearPending = true): void {
    if (this.fillRaf) cancelAnimationFrame(this.fillRaf);
    this.fillRaf = 0;
    this.fillBar?.remove();
    this.fillBar = null;
    this.fillFullFired = false;
    this.fillOverdueFired = false;
    if (clearPending) this.pendingFill = null;
  }

  render(): void {
    this.stopFill(false);
    const vf = this.vf;
    const ex = this.exercise;
    this.div.replaceChildren();
    if (!vf || !ex || ex.notes.length === 0) {
      if (!ex || ex.notes.length === 0) {
        this.measureStartXs = [];
        this.pendingFill = null;
      }
      return;
    }

    // 小节宽度随视口自适应；约 1.4 个小节占满视口，让下一小节开头自然露出
    const viewportWidth = Math.max(320, this.container.clientWidth || 820);
    const measureWidth = Math.max(280, Math.min(480, Math.round(viewportWidth * 0.72)));
    const beats = ex.time[0];
    const beatType = ex.time[1];
    const totalBeats = ex.notes.reduce((sum, n) => sum + DURATION_BEATS[n.duration], 0);
    const measureCount = Math.max(1, Math.ceil(totalBeats / beats));
    // 左右各留半屏：让首尾音符也能滚到视口中心，不被 scrollLeft 的 0 / max 边界钳住
    const sidePad = Math.round(viewportWidth * 0.5);
    const totalWidth = sidePad * 2 + measureCount * measureWidth + 16;
    // 额外留白给当前音光晕，避免低音音符辉光在谱面底部被裁切
    const height = 140;

    this.div.style.width = `${totalWidth}px`;
    const renderer = new vf.Renderer(this.div, vf.Renderer.Backends.SVG);
    renderer.resize(totalWidth, height);
    const context = renderer.getContext();
    this.measureStartXs = [];

    let noteIdx = 0; // 全局音符索引（跨小节连续）
    for (let m = 0; m < measureCount; m++) {
      const startX = sidePad + 10 + m * measureWidth;
      this.measureStartXs[m] = startX;
      const stave = new vf.Stave(startX, 24, measureWidth - 14);
      if (m === 0) {
        stave.addClef(ex.clef).addTimeSignature(`${beats}/${beatType}`);
        if (ex.fifths !== 0) stave.addKeySignature(this.fifthsToKey(ex.fifths));
      }
      stave.setContext(context).draw();

      // 按拍取出本小节音符，兼容八分/二分等混合时值
      const startNoteIdx = noteIdx;
      const measureNotes: ScoreNote[] = [];
      let acc = 0;
      while (noteIdx < ex.notes.length && acc < beats) {
        measureNotes.push(ex.notes[noteIdx]);
        acc += DURATION_BEATS[ex.notes[noteIdx].duration];
        noteIdx++;
      }
      if (measureNotes.length === 0) continue;
      const vfNotes = measureNotes.map((n) => this.toStaveNote(vf, n));
      const voice = new vf.Voice({ numBeats: beats, beatValue: beatType });
      voice.setStrict(false);
      voice.addTickables(vfNotes);
      new vf.Formatter().joinVoices([voice]).format([voice], measureWidth - 34);
      voice.draw(context, stave);

      // draw 之后 SVG 节点才存在，此时挂索引类；滚动定位一律实时读取 DOM
      vfNotes.forEach((note, i) => {
        const globalIdx = startNoteIdx + i;
        const el = note.getSVGElement();
        if (el) {
          el.classList.add(NOTE_CLASS);
          el.dataset.idx = String(globalIdx);
        }
      });
    }

    // 重绘后重新对齐当前音（含窗口尺寸变化场景）
    this.lastScrollIndex = -1;
    if (this.lastHighlights) this.updateHighlights(this.lastHighlights);
    if (this.pendingFill) {
      const p = this.pendingFill;
      this.pendingFill = null;
      requestAnimationFrame(() => this.startFill(p.index, p.durationMs, p.onFull, p.onOverdue, p.options));
    }
  }

  /**
   * 把当前音滚动到舒适视口位置；距小节末不足两拍时提前带入下一小节开头。
   */
  private scrollToCurrent(
    index: number,
    behavior: ScrollBehavior = 'smooth',
    rollback = false
  ): void {
    if (!this.exercise || this.measureStartXs.length === 0) return;
    const ex = this.exercise;
    let acc = 0;
    for (let i = 0; i < index && i < ex.notes.length; i++) {
      acc += DURATION_BEATS[ex.notes[i].duration];
    }
    const beatsPerMeasure = ex.time[0];
    const measureIdx = Math.floor(acc / beatsPerMeasure);
    const remaining = beatsPerMeasure - (acc % beatsPerMeasure);
    const viewport = this.container.clientWidth;
    const nextStart = this.measureStartXs[measureIdx + 1];
    const currentStart = this.measureStartXs[measureIdx] ?? 0;

    // 每次从当前 DOM 读取符头中心，避免字体/布局晚到导致缓存坐标过期
    const hostRect = this.div.getBoundingClientRect();
    const node = this.div.querySelector<SVGGElement>(`.${NOTE_CLASS}[data-idx="${index}"]`);
    const noteX = node ? this.noteAnchor(node).headX - hostRect.left : currentStart;

    // 基准：当前音符落在视口中心（50%）。所有额外偏移都必须受 ±25% 约束，
    // 避免弹着弹着音符被推到最左边快看不到。
    const CENTER = 0.5;
    const MARGIN = 0.25;

    let target = noteX - viewport * CENTER;

    // 提前把下一小节带入视口，但只有当当前音符仍留在 [25%, 75%] 时才允许。
    // 下一小节起点目标放在视口 78% 处（刚好在右边界内），取更靠右的滚动量会
    // 让当前音符左移，因此用 clamp 把它限制在区间内。
    if (!rollback && remaining <= 2 && nextStart !== undefined) {
      const bringNext = nextStart - viewport * 0.78;
      if (bringNext > target) {
        target = Math.min(bringNext, noteX - viewport * (CENTER - MARGIN));
      }
    }

    // 兜底钳制：无论上面算出什么，都保证当前音符在 [25%, 75%]，
    // 再受文档可滚动范围限制（首尾音符由浏览器钳到边界，属预期）。
    target = Math.max(noteX - viewport * (CENTER + MARGIN), target);
    target = Math.min(noteX - viewport * (CENTER - MARGIN), target);
    const maxScroll = Math.max(0, this.div.scrollWidth - viewport);
    target = Math.max(0, Math.min(target, maxScroll));
    this.container.scrollTo({ left: target, behavior });

    // 平滑滚动期间持续校正：快速连续弹奏时多段 smooth 会互相打断，
    // 中途可能把当前音甩到视口边缘。每帧检查，超出 [35%,65%] 就直接微调。
    if (behavior === 'smooth') {
      this.guardScrollCenter(index, performance.now() + 500);
    }
  }

  /** 在 smooth 滚动期间把当前音符约束在视口中间 30% 区域 */
  private guardScrollCenter(index: number, deadline: number): void {
    if (this.scrollGuardRaf) cancelAnimationFrame(this.scrollGuardRaf);
    const step = () => {
      const node = this.div.querySelector<SVGGElement>(`.${NOTE_CLASS}[data-idx="${index}"]`);
      const cb = this.container.getBoundingClientRect();
      const h = node?.querySelector('.vf-notehead')?.getBoundingClientRect();
      if (!h || performance.now() > deadline) {
        this.scrollGuardRaf = 0;
        return;
      }
      const pct = (h.left + h.width / 2 - cb.left) / cb.width;
      if (pct < 0.35 || pct > 0.65) {
        const delta = (pct - 0.5) * cb.width;
        this.container.scrollLeft += delta;
      }
      this.scrollGuardRaf = requestAnimationFrame(step);
    };
    this.scrollGuardRaf = requestAnimationFrame(step);
  }

  /**
   * 弹错回滚：把视口拉回出错音符自身并停住。
   * 重置滚动门控，保证同一音符连续弹错时每次都能重新回滚。
   */
  rollbackTo(index: number): void {
    this.lastScrollIndex = index;
    this.scrollToCurrent(index, 'smooth', true);
  }

  /**
   * 横向中心统一取符头字形框 `.vf-notehead`（透明命中 rect 中心偏向符干，会造成
   * 光带与符头错位、观感上「头尾分离」）；纵向边界仍用 rect，保持原有光带高度。
   */
  private noteAnchor(node: SVGGElement): { hit: DOMRect; headX: number } {
    const hit = node.querySelector('rect')?.getBoundingClientRect() ?? node.getBoundingClientRect();
    const head = node.querySelector('.vf-notehead')?.getBoundingClientRect() ?? hit;
    return { hit, headX: head.left + head.width / 2 };
  }

  private fifthsToKey(fifths: number): string {
    const sharpKeys = ['C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'];
    const flatKeys = ['C', 'F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb', 'Cb'];
    return (fifths >= 0 ? sharpKeys : flatKeys)[Math.abs(fifths)] ?? 'C';
  }

  private toStaveNote(vf: VexFlowModule, n: ScoreNote): import('vexflow').StaveNote {
    const key = n.rest ? 'b/4' : `${n.step.toLowerCase()}/${n.octave}`;
    const staveNote = new vf.StaveNote({
      keys: [key],
      duration: n.rest ? `${n.duration}r` : n.duration,
    });
    if (n.alter !== 0 && !n.rest) {
      staveNote.addModifier(new vf.Accidental(n.alter > 0 ? '#' : 'b'), 0);
    }
    return staveNote;
  }

  destroy(): void {
    if (this.scrollGuardRaf) cancelAnimationFrame(this.scrollGuardRaf);
    this.scrollGuardRaf = 0;
    this.stopFill();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }
}
