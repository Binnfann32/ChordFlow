/**
 * 轻提示（toast）控制器：顶部胶囊式反馈。
 *
 * 设计要点：
 * - 三级语义自动判定：info（信息告知）/ action（需要用户做下一步）/ error（失败或不可用）。
 *   判定基于文案关键词，调用方无需改动即可获得分级反馈；需要精确控制时用 showAs 显式指定。
 * - 停留时长随文案长度自适应，避免长文案读不完就消失。
 * - 三条关闭途径：× 按钮、点击胶囊外、Esc。悬停暂停倒计时，便于阅读长文案。
 * - 错误级提示有独立通道，不会被后续常规提示立刻冲掉（常规提示转为排队显示）。
 */

/** 提示语义等级 */
export type ToastLevel = 'info' | 'action' | 'error';

export interface ToastOptions {
  /** 显式指定等级；省略时按文案自动判定 */
  level?: ToastLevel;
  /** 附加到胶囊上的类名，供调用方做局部定制 */
  extraClass?: string;
}

/** 各等级的基准停留时长与上限（毫秒） */
const LEVEL_DURATION: Record<ToastLevel, { base: number; cap: number }> = {
  info: { base: 3200, cap: 6000 },
  action: { base: 7000, cap: 12000 },
  error: { base: 10000, cap: 16000 },
};

/** 每字符增加的阅读时间（毫秒） */
const MS_PER_CHAR = 80;

/**
 * 自动判定关键词表。
 * 顺序即优先级：先判 error，再判 action，最后归为 info。
 *
 * 关键词刻意收窄：只保留「明确要求用户做事」的祈使表达，
 * 避免把「可能需要用八度偏移辅助」这类描述性说明误判成待办。
 */
const ERROR_KEYWORDS = [
  '失败', '不可用', '无效', '不支持', '不匹配', '未找到', '超出', '最多', '已满', '出错了',
];

/** 需操作级：句中含明确的「请你去做某事」祈使结构 */
const ACTION_PATTERNS: RegExp[] = [
  /请[先点选择点击使用前往重试继续]/,
  /需要(激活|点击|选择|先)/,
  /改个?名字/,
  /点[击「『\u201c]|▶]/,
  /(先|再)(在|把|去|用|点)/,
  /即可$/,
];

/**
 * 按文案自动判定提示等级。
 */
function detectLevel(text: string): ToastLevel {
  if (ERROR_KEYWORDS.some((k) => text.includes(k))) return 'error';
  if (ACTION_PATTERNS.some((re) => re.test(text))) return 'action';
  return 'info';
}

/** 停留时长 = 等级基准 + 文案长度补偿，并按等级上限截断 */
function durationFor(level: ToastLevel, text: string): number {
  const { base, cap } = LEVEL_DURATION[level];
  return Math.min(cap, base + text.length * MS_PER_CHAR);
}

export class ToastController {
  private root: HTMLElement | null = null;
  private textEl: HTMLElement | null = null;
  private closeBtn: HTMLButtonElement | null = null;
  private barEl: HTMLElement | null = null;

  /** 到期时刻（Date.now 毫秒）；悬停暂停时用 remainingMs 记录剩余时间 */
  private deadline = 0;
  private remainingMs = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** 淡出计时器 */
  private fadeTimer: ReturnType<typeof setTimeout> | null = null;
  /** 是否处于悬停暂停状态 */
  private paused = false;

  /**
   * 逻辑可见状态：与 hidden 类分离。
   * dismiss() 会立刻把这里置 false，而淡出动画要 400ms 才真正加上 hidden；
   * 若只用 hidden 判断，淡出期间的「点击他处关闭」和「语言切换重绘」会误判为仍可见，
   * 导致手动关掉的提示在切换语言后复活。
   */
  private shown = false;

  /** 当前显示的等级 */
  private currentLevel: ToastLevel = 'info';
  /** 最近一次提示的文案与等级，供语言切换后重绘 */
  private lastText = '';
  private lastLevel: ToastLevel = 'info';
  private lastExtraClass = '';

  /**
   * 排队中的提示：仅在错误级提示显示期间产生的常规提示会入队，
   * 等错误级退场后再显示，避免错误信息被瞬时提示吞掉。
   */
  private pending: { text: string; level: ToastLevel; extraClass: string } | null = null;

  constructor(root: HTMLElement | null) {
    this.root = root;
    if (!root) return;
    this.textEl = root.querySelector('#toast-text');
    this.closeBtn = root.querySelector('#toast-close');
    this.barEl = root.querySelector('#toast-progress');

    this.closeBtn?.addEventListener('click', (e) => {
      // 阻止冒泡：否则会触发 document 的「点击胶囊外关闭」，或误关同开浮层
      e.stopPropagation();
      this.dismiss();
    });

    // 悬停暂停：鼠标停在胶囊上时不倒计时，方便读完长文案。
    // 用 document 级 pointermove + 几何判定，而非根元素的 mouseenter：
    // 胶囊本体是 pointer-events:none（不阻断下层交互），事件会穿透到下层，
    // 根元素永远收不到 mouseenter/mouseleave。
    document.addEventListener('pointermove', (e) => this.onPointerMove(e));

    // 点击胶囊外关闭：capture 阶段监听，且用几何判定而非 DOM 包含判定——
    // 胶囊本体 pointer-events 为 none，事件会穿透到下层，contains() 永远判不出「点在胶囊上」
    document.addEventListener('click', (e) => this.onDocumentClick(e), true);

    // Esc 关闭：浮层（配置面板 / 编辑器弹窗）打开时让位给浮层，避免一次按键关掉两层
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (this.isOpen() && !this.hasOpenPopover()) this.dismiss();
    });
  }

  /** 是否有已打开的浮层（模态窗 / 下拉菜单）：有则 Esc 优先交给浮层 */
  private hasOpenPopover(): boolean {
    return document.querySelectorAll('.modal:not(.hidden), .follow-track-menu:not(.hidden)').length > 0;
  }

  /** 点击胶囊外 → 关闭。点在胶囊（含 × 按钮）上则保留 */
  private onDocumentClick(e: Event): void {
    if (!this.isOpen() || !this.root) return;
    const r = this.root.getBoundingClientRect();
    const x = (e as MouseEvent).clientX;
    const y = (e as MouseEvent).clientY;
    const inside = x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    if (!inside) this.dismiss();
  }

  /** 指针移动：进入胶囊矩形则暂停倒计时，离开则续上 */
  private onPointerMove(e: Event): void {
    if (!this.isOpen() || !this.root) return;
    const r = this.root.getBoundingClientRect();
    const x = (e as PointerEvent).clientX;
    const y = (e as PointerEvent).clientY;
    const inside = x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    if (inside) this.pause();
    else this.resume();
  }

  isOpen(): boolean {
    return this.shown && !!this.root && !this.root.classList.contains('hidden');
  }

  /**
   * 显示提示。
   * @param text 已本地化的文案
   * @param opts 可选：显式等级、附加类名
   */
  show(text: string, opts: ToastOptions = {}): void {
    if (!this.root || !this.textEl) return;
    const level = opts.level ?? detectLevel(text);
    const extraClass = opts.extraClass ?? '';

    // 错误级显示期间，常规提示排队等待，避免错误信息被瞬时提示吞掉
    if (this.isOpen() && this.currentLevel === 'error' && level !== 'error') {
      this.pending = { text, level, extraClass };
      return;
    }

    this.render(text, level, extraClass);
  }

  /**
   * 显式指定等级的显示入口：调用方需要精确控制语义时使用。
   * 常规业务代码请用 show()，由文案自动判定等级。
   */
  showAs(level: ToastLevel, text: string, opts: ToastOptions = {}): void {
    this.show(text, { ...opts, level });
  }

  /** 渲染一条提示并启动倒计时 */
  private render(text: string, level: ToastLevel, extraClass: string): void {
    if (!this.root || !this.textEl) return;

    this.lastText = text;
    this.lastLevel = level;
    this.lastExtraClass = extraClass;
    this.currentLevel = level;
    this.shown = true;

    this.textEl.textContent = text;

    // 等级与附加类名：先清掉旧的再挂新的，避免连续不同等级时残留样式
    this.root.classList.remove('toast-info', 'toast-action', 'toast-error');
    this.root.classList.add(`toast-${level}`);
    if (extraClass) this.root.classList.add(extraClass);

    const duration = durationFor(level, text);
    this.remainingMs = duration;
    this.deadline = Date.now() + duration;
    this.paused = false;

    this.root.classList.remove('hidden', 'toast-out');
    // 强制重排以重触发进场动画
    void (this.root as HTMLElement).offsetWidth;
    this.root.classList.add('toast-in');

    this.resetProgress(duration);
    this.arm();
  }

  /** 启动倒计时 */
  private arm(): void {
    this.clearTimer();
    if (this.remainingMs <= 0) return;
    this.timer = setTimeout(() => this.expire(), this.remainingMs);
  }

  /** 到期：淡出后隐藏 */
  private expire(): void {
    this.clearTimer();
    this.paused = false;
    this.hideWithFade();
  }

  /** 悬停暂停：结算已过时间，冻结进度条 */
  pause(): void {
    if (this.paused || !this.isOpen()) return;
    this.paused = true;
    this.remainingMs = Math.max(0, this.deadline - Date.now());
    this.clearTimer();
    this.setProgressPaused(true);
  }

  /** 离开胶囊：按剩余时间续上 */
  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.deadline = Date.now() + this.remainingMs;
    this.setProgressPaused(false);
    this.arm();
  }

  /** 手动关闭（× 按钮 / 点击胶囊外 / Esc） */
  dismiss(): void {
    if (!this.isOpen()) return;
    this.clearTimer();
    this.clearFadeTimer();
    this.paused = false;
    this.hideWithFade();
  }

  /** 淡出并隐藏 */
  private hideWithFade(): void {
    if (!this.root) return;
    // 立刻标记为不可见：淡出动画期间不应再被「点击他处关闭」或「语言切换重绘」误判
    this.shown = false;
    this.root.classList.remove('toast-in');
    this.root.classList.add('toast-out');
    this.clearFadeTimer();
    this.fadeTimer = setTimeout(() => {
      this.root?.classList.add('hidden');
      this.root?.classList.remove('toast-out');
      this.root?.classList.remove('toast-info', 'toast-action', 'toast-error');
      this.flushPending();
    }, 400);
  }

  /** 错误级退场后显示排队中的常规提示 */
  private flushPending(): void {
    const next = this.pending;
    this.pending = null;
    if (!next) return;
    this.render(next.text, next.level, next.extraClass);
  }

  /** 进度条：按时长线性收缩，悬停时冻结 */
  private resetProgress(duration: number): void {
    if (!this.barEl) return;
    // 用 CSS 变量驱动，避免逐帧重排；先断流再重放以重启动画
    this.barEl.style.setProperty('--toast-duration', `${duration}ms`);
    this.barEl.style.animation = 'none';
    void (this.barEl as HTMLElement).offsetWidth;
    this.barEl.style.animation = '';
  }

  /** 冻结 / 解冻进度条动画 */
  private setProgressPaused(paused: boolean): void {
    if (!this.barEl) return;
    this.barEl.style.animationPlayState = paused ? 'paused' : 'running';
  }

  /** 语言切换后重绘当前提示：文案与时长需要重新计算 */
  repaint(text: string): void {
    if (!this.isOpen()) return;
    this.render(text, this.lastLevel, this.lastExtraClass);
  }

  /** 当前显示的等级 */
  get level(): ToastLevel {
    return this.currentLevel;
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private clearFadeTimer(): void {
    if (this.fadeTimer) {
      clearTimeout(this.fadeTimer);
      this.fadeTimer = null;
    }
  }
}
