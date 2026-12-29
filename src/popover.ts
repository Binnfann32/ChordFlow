/**
 * 通用浮层控制器：统一配置面板、MIDI 设备菜单、编辑器弹窗与今日报告弹窗的
 * 显隐切换、点击外部自动收起、Esc 关闭，以及下拉框选择后的失焦防误触。
 *
 * 所有浮层共用一对 document/window 监听，注册顺序不影响行为；
 * 显隐只操作 hidden 类，内容渲染仍由各视图模块在 onOpen 回调里负责。
 */
export interface PopoverOptions {
  el: HTMLElement;
  /** 点击后切换显隐的触发元素（如「配置」胶囊、菜单状态条、弹窗关闭按钮） */
  triggers?: HTMLElement[];
  /** 打开前的内容渲染 / 状态准备（MIDI 菜单、编辑器与报告在此重绘） */
  onOpen?: () => void;
  /** 关闭时的副作用（如编辑器关闭要撤销预告试听） */
  onClose?: () => void;
  /** 打开条件（如 MIDI 菜单只在设备已就绪时允许展开） */
  canOpen?: () => boolean;
  /** 是否点击外部收起，默认 true */
  dismissOnOutside?: boolean;
  /** 是否 Esc 收起，默认 true */
  dismissOnEsc?: boolean;
  /** 打开时是否先关闭其它浮层，默认 true */
  exclusive?: boolean;
}

export class PopoverController {
  private entries = new Map<HTMLElement, PopoverOptions>();
  private outsideBound = false;
  private escBound = false;

  register(options: PopoverOptions): void {
    this.entries.set(options.el, options);
    for (const trigger of options.triggers ?? []) {
      trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        if (options.canOpen && !this.isOpen(options.el) && !options.canOpen()) return;
        this.toggle(options.el);
      });
    }
    // 浮层内部点击不应冒泡到 document 的「外部点击」监听
    options.el.addEventListener('click', (e) => e.stopPropagation());

    if (!this.outsideBound) {
      document.addEventListener('click', () => {
        for (const [el, opt] of this.entries) {
          if (opt.dismissOnOutside !== false && this.isOpen(el)) this.close(el);
        }
      });
      this.outsideBound = true;
    }
    if (!this.escBound) {
      window.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        for (const [el, opt] of this.entries) {
          if (opt.dismissOnEsc !== false && this.isOpen(el)) this.close(el);
        }
      });
      this.escBound = true;
    }
  }

  isOpen(el: HTMLElement): boolean {
    return !el.classList.contains('hidden');
  }

  /**
   * 是否有任何已注册浮层处于打开状态。
   * 用于"用户正在读面板 / 挑选项"这类全局判断：此时不该继续跑练习计时。
   */
  anyOpen(): boolean {
    for (const [el] of this.entries) {
      if (this.isOpen(el)) return true;
    }
    return false;
  }

  /**
   * 打开浮层。
   * @param skipOnOpen 为 true 时跳过注册的 onOpen 回调。用于「带草稿打开」：
   *   常规 onOpen（editorView.open）会重置草稿与名称，转换结果需要保留。
   */
  open(el: HTMLElement, skipOnOpen = false): void {
    const opt = this.entries.get(el);
    if (!opt || this.isOpen(el)) return;
    if (opt.exclusive !== false) {
      for (const [other, otherOpt] of this.entries) {
        if (other !== el && otherOpt.dismissOnOutside !== false && this.isOpen(other)) this.close(other);
      }
    }
    if (!skipOnOpen) opt.onOpen?.();
    el.classList.remove('hidden');
  }

  close(el: HTMLElement): void {
    const opt = this.entries.get(el);
    if (!opt || !this.isOpen(el)) return;
    el.classList.add('hidden');
    opt.onClose?.();
  }

  toggle(el: HTMLElement): void {
    if (this.isOpen(el)) this.close(el);
    else this.open(el);
  }

  /** 下拉框选定后主动失焦，避免随后按 Space 又展开同一个下拉 */
  blurOnChange(select: HTMLElement): void {
    select.addEventListener('change', () => select.blur());
  }
}
