/**
 * 定制和弦进行编辑器专用现代选择器：按钮触发器 + 统一浮层菜单。
 * 不依赖系统原生 <select> 外观，避免 Windows 端原生下拉与整体玻璃风格割裂。
 * 菜单挂在 body 上以 fixed 定位，不会被列表滚动容器裁剪，并始终跟随触发元素：
 * 覆盖模态窗入场动画、列表重绘、滚动与窗口尺寸变化。
 */
import { setI18nAttr } from '../i18n';
import type { PopoverController } from '../popover';

export type EditorOption = [string, string];
export type EditorOptionGroup = [string, EditorOption[]];

export interface EditorSelectSpec {
  value: string;
  /** 触发器显示文字；默认取当前选项文案 */
  label?: string;
  options?: EditorOption[];
  groups?: EditorOptionGroup[];
  /** data-tip 的 i18n key */
  tipKey?: string;
  /** 行内文字态：无胶囊边框，看起来就是句子中的一个词 */
  inline?: boolean;
  onChange: (value: string) => void;
}

export class EditorSelectHost {
  private menu: HTMLElement;
  private activeTrigger: HTMLElement | null = null;
  private activeSpec: EditorSelectSpec | null = null;
  private onChosen: ((value: string) => void) | null = null;
  private followRaf = 0;

  constructor(private readonly popovers: PopoverController) {
    this.menu = document.createElement('div');
    this.menu.id = 'editor-select-menu';
    this.menu.className = 'library-menu editor-select-menu hidden';
    this.menu.setAttribute('role', 'listbox');
    document.body.appendChild(this.menu);
    this.popovers.register({
      el: this.menu,
      // 不能把编辑器模态窗一起关掉
      exclusive: false,
      onClose: () => {
        this.activeTrigger?.setAttribute('aria-expanded', 'false');
        this.activeTrigger = null;
        this.activeSpec = null;
        this.onChosen = null;
        cancelAnimationFrame(this.followRaf);
      },
    });
    this.menu.addEventListener('click', (e) => {
      const opt = (e.target as HTMLElement).closest<HTMLElement>('.editor-select-option');
      if (!opt || opt.dataset.value === undefined) return;
      const value = opt.dataset.value;
      const chosen = this.onChosen;
      const trigger = this.activeTrigger;
      const label = opt.textContent ?? '';
      if (trigger) {
        const lbl = trigger.querySelector('.editor-select-label');
        if (lbl) lbl.textContent = label;
      }
      this.close();
      chosen?.(value);
    });
    // 锚点移动时重新贴合，而不是直接收起，保证菜单始终跟着被点击的控件
    window.addEventListener('resize', () => this.reposition());
    window.addEventListener('scroll', (e) => {
      if (e.target instanceof Node && this.menu.contains(e.target)) return;
      this.reposition();
    }, true);
    window.addEventListener('keydown', (e) => {
      if (this.menu.classList.contains('hidden')) return;
      if (e.key === 'Escape') {
        // 只收起选择器，不连带关闭编辑器模态窗
        e.stopPropagation();
        this.close();
        return;
      }
      const opts = [...this.menu.querySelectorAll<HTMLElement>('.editor-select-option')];
      const idx = opts.indexOf(document.activeElement as HTMLElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = e.key === 'ArrowDown'
          ? Math.min(opts.length - 1, idx + 1)
          : Math.max(0, idx <= 0 ? 0 : idx - 1);
        opts[next]?.focus();
      } else if (e.key === 'Enter' || e.key === ' ') {
        const el = document.activeElement as HTMLElement | null;
        if (el?.classList.contains('editor-select-option')) {
          e.preventDefault();
          el.click();
        }
      }
    }, true);
  }

  /** 把按钮绑定为自定义选择器，返回当前显示文字 */
  attach(trigger: HTMLElement, spec: EditorSelectSpec): string {
    const opts: EditorOption[] = spec.groups
      ? spec.groups.flatMap(([, items]) => items)
      : (spec.options ?? []);
    const display = spec.label ?? opts.find(([v]) => v === spec.value)?.[1] ?? spec.value;
    trigger.textContent = '';
    const label = document.createElement('span');
    label.className = 'editor-select-label';
    label.textContent = display;
    const arrow = document.createElement('span');
    arrow.className = 'editor-select-arrow';
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = '▾';
    trigger.append(label, arrow);
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    if (spec.tipKey) setI18nAttr(trigger, 'data-tip', spec.tipKey);
    trigger.classList.toggle('is-inline', !!spec.inline);
    trigger.onclick = (e) => {
      e.stopPropagation();
      if (this.activeTrigger === trigger && !this.menu.classList.contains('hidden')) {
        this.close();
      } else {
        this.close();
        this.open(trigger, spec, opts);
      }
    };
    return display;
  }

  close(): void {
    this.popovers.close(this.menu);
  }

  private open(trigger: HTMLElement, spec: EditorSelectSpec, opts: EditorOption[]): void {
    this.menu.innerHTML = '';
    const addOpt = ([value, text]: EditorOption) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'library-option editor-select-option' + (value === spec.value ? ' is-selected' : '');
      b.dataset.value = value;
      b.setAttribute('role', 'option');
      b.setAttribute('aria-selected', value === spec.value ? 'true' : 'false');
      b.textContent = text;
      this.menu.appendChild(b);
    };
    if (spec.groups) {
      for (const [gLabel, items] of spec.groups) {
        const g = document.createElement('div');
        g.className = 'library-group-label';
        g.textContent = gLabel;
        this.menu.appendChild(g);
        for (const item of items) addOpt(item);
      }
    } else {
      for (const item of opts) addOpt(item);
    }
    this.activeTrigger = trigger;
    this.activeSpec = spec;
    this.onChosen = spec.onChange;
    trigger.setAttribute('aria-expanded', 'true');
    this.popovers.open(this.menu);
    this.reposition();
    this.followAnchor();
    this.menu.querySelector<HTMLElement>('.editor-select-option.is-selected')?.focus({ preventScroll: true });
  }

  /** 以触发器视口矩形为锚点贴合菜单：默认左对齐并向下，空间不足时右对齐 / 向上翻并限高 */
  private reposition(): void {
    const trigger = this.activeTrigger;
    const spec = this.activeSpec;
    if (!trigger || !spec || this.menu.classList.contains('hidden')) return;
    if (!trigger.isConnected) { this.close(); return; }
    const r = trigger.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) { this.close(); return; }
    if (r.bottom < 0 || r.top > window.innerHeight) { this.close(); return; }

    this.menu.style.maxHeight = '';
    const width = Math.min(
      Math.max(spec.inline ? 176 : r.width, 184),
      Math.max(160, window.innerWidth - 16)
    );
    this.menu.style.width = `${width}px`;

    // 水平：优先与点击控件左缘对齐；右侧溢出则改为右缘对齐，再兜底贴边
    let left = r.left;
    if (left + width > window.innerWidth - 8) left = r.right - width;
    left = Math.max(8, Math.min(left, window.innerWidth - width - 8));

    const gap = 6;
    const below = r.bottom + gap;
    const above = r.top - gap;
    const spaceBelow = window.innerHeight - 10 - below;
    const spaceAbove = above - 8;
    const naturalH = this.menu.offsetHeight;
    const openDown = spaceBelow >= naturalH || spaceBelow >= spaceAbove;

    let top: number;
    if (openDown) {
      top = below;
      if (spaceBelow < naturalH) this.menu.style.maxHeight = `${Math.max(96, spaceBelow)}px`;
    } else {
      const avail = Math.max(96, spaceAbove);
      this.menu.style.maxHeight = `${avail}px`;
      top = above - Math.min(naturalH, this.menu.offsetHeight);
    }

    this.menu.style.left = `${left}px`;
    this.menu.style.top = `${Math.max(8, top)}px`;
  }

  /** 模态窗入场动画（0.3s）或列表重绘期间持续校准锚点，结束后自动停止 */
  private followAnchor(): void {
    cancelAnimationFrame(this.followRaf);
    const start = performance.now();
    let last = '';
    const tick = () => {
      if (this.menu.classList.contains('hidden') || !this.activeTrigger) return;
      const r = this.activeTrigger.getBoundingClientRect();
      const key = `${r.left}|${r.top}|${r.width}|${r.height}`;
      if (key !== last) {
        last = key;
        this.reposition();
      }
      if (performance.now() - start < 420) this.followRaf = requestAnimationFrame(tick);
    };
    this.followRaf = requestAnimationFrame(tick);
  }
}
