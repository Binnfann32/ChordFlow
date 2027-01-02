/**
 * 顶栏布局位移动画（FLIP）：模式切换、窗口缩放或曲库重建会改变控制舱子项的位置/尺寸，
 * 持续存在的控件从旧位置滑到新位置，底板高度与行内控件用同一时长与缓动一起过渡。
 *
 * 触发：调用方在 DOM 变更前 capture，变更后 play（或传入缓存的稳定期快照处理 resize）。
 * 时长 / 缓动：读取 --layout-move-dur（默认 320ms）与 --layout-move-ease
 * （默认 cubic-bezier(0.22, 1, 0.36, 1)）。
 * 尊重系统「减少动态效果」设置，此时不做动画。
 */

export interface LayoutFrame {
  el: HTMLElement;
  left: number;
  top: number;
  w?: number;
  h?: number;
}

/** 顶层分组：不抓 inner 按钮，避免父子同时 translate 造成位移翻倍 */
const MOTION_TARGETS = [
  '#control-pod .primary-row > *',
  '#control-pod .options-row > :not(.hidden)',
].join(', ');

/** 选项行内部按钮（摘要文案变长/变短时，相邻按钮平滑让位） */
const INNER_OPTION_TARGETS = '.options-row .mode-options > .btn:not(.hidden)';

export const LAYOUT_MOVE_MS = 320;
export const LAYOUT_MOVE_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
const ANIMATION_ID = 'layout-move';

function motionEnabled(): boolean {
  return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function motionConfig(): { duration: number; easing: string } {
  const cs = getComputedStyle(document.documentElement);
  const rawDuration = cs.getPropertyValue('--layout-move-dur').trim();
  const parsed = parseFloat(rawDuration);
  const duration = Number.isFinite(parsed)
    ? rawDuration.endsWith('ms')
      ? parsed
      : parsed * 1000
    : LAYOUT_MOVE_MS;
  const easing = cs.getPropertyValue('--layout-move-ease').trim() || LAYOUT_MOVE_EASE;
  return { duration, easing };
}

function grab(selector: string): LayoutFrame[] {
  if (!motionEnabled()) return [];
  return Array.from(document.querySelectorAll<HTMLElement>(selector))
    .filter((el) => el.getClientRects().length > 0)
    .map((el) => {
      const r = el.getBoundingClientRect();
      return { el, left: r.left, top: r.top, w: r.width, h: r.height };
    })
    .filter((f) => (f.w ?? 0) > 0 || (f.h ?? 0) > 0);
}

export function captureLayoutFrames(): LayoutFrame[] {
  return grab(MOTION_TARGETS);
}

/** 选项行内部按钮位置快照：供摘要文案变长/变短前后的平移补间 */
export function captureInnerOptionFrames(): LayoutFrame[] {
  return grab(INNER_OPTION_TARGETS);
}

export function playLayoutFrames(frames: LayoutFrame[]): void {
  if (!frames.length || !motionEnabled()) return;
  const { duration, easing } = motionConfig();
  for (const frame of frames) {
    const { el, left, top } = frame;
    if (!el.isConnected || el.classList.contains('hidden') || el.getClientRects().length === 0) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    const dx = left - rect.left;
    const dy = top - rect.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
    for (const anim of el.getAnimations()) {
      if (anim.id === ANIMATION_ID) anim.cancel();
    }
    el.animate(
      [
        { transform: `translate(${dx}px, ${dy}px)` },
        { transform: 'translate(0, 0)' },
      ],
      { duration, easing, id: ANIMATION_ID }
    );
  }
}

let podHeightAnim: Animation | null = null;

/** 高度补间进行中：期间外壳高度已由 animatePodHeight 写好目标并交给 CSS 过渡，禁止 RO/计时器写入中间帧 */
export function isPodHeightAnimating(): boolean {
  return podHeightAnim !== null && podHeightAnim.playState === 'running';
}

/** 控制舱玻璃底板高度补间：与行级 FLIP 同时长同曲线，未开 overflow 裁剪以免切掉下拉浮层 */
export function animatePodHeight(oldHeight: number, newHeight: number): void {
  const pod = document.getElementById('control-pod');
  const shell = document.getElementById('pod-shell');
  if (!pod) return;
  if (!(oldHeight > 0 && newHeight > 0) || Math.abs(newHeight - oldHeight) < 1) return;
  podHeightAnim?.cancel();
  podHeightAnim = null;
  // 外壳先落最终目标，CSS height 过渡（0.32s 同曲线）与下方 WAAPI 同步推进，不裁切下拉浮层
  if (shell && document.getElementById('pod-shell')?.classList.contains('pinned')) {
    shell.style.height = `${Math.round(newHeight + 12)}px`;
  }
  if (!motionEnabled()) return;
  const { duration, easing } = motionConfig();
  const anim = pod.animate(
    [{ height: `${oldHeight}px` }, { height: `${newHeight}px` }],
    { duration, easing, id: ANIMATION_ID }
  );
  podHeightAnim = anim;
  void anim.finished
    .then(() => {
      if (podHeightAnim === anim) podHeightAnim = null;
    })
    .catch(() => {
      if (podHeightAnim === anim) podHeightAnim = null;
    });
}

/* ============================================================
 * 模式胶囊激活滑块（.mode-thumb）
 * 单一绝对定位背景块随激活按钮平移/变宽，替代两颗按钮各自渐变淡入淡出；
 * 切换用 --mode-thumb-dur（240ms）+ --layout-move-ease，与选项组/底板曲线一致。
 * ============================================================ */
let modeThumbEl: HTMLElement | null = null;
let modeThumbGroup: HTMLElement | null = null;
let modeThumbRaf = 0;

/** 同步滑块位置：animate=false 时立即吸附（用于初始化、语言/缩放/窗口尺寸变化） */
export function syncModeThumb(animate = true): void {
  const thumb = modeThumbEl;
  const group = modeThumbGroup;
  if (!thumb || !group) return;
  const active =
    group.querySelector<HTMLElement>('.capsule.active') ??
    group.querySelector<HTMLElement>('.capsule');
  if (!active || active.offsetWidth <= 0 || active.offsetHeight <= 0) return;

  const canAnimate = animate && thumb.dataset.placed === '1' && motionEnabled();
  // 用可视矩形按 zoom 比例反算布局像素，保留小数避免 0.5px 级贴合偏差
  const gr = group.getBoundingClientRect();
  const ar = active.getBoundingClientRect();
  const ratio = active.offsetWidth > 0 ? ar.width / active.offsetWidth : 1;
  const x = (ar.left - gr.left) / ratio;
  const y = (ar.top - gr.top) / ratio;
  const w = ar.width / ratio;
  const h = ar.height / ratio;
  if (!canAnimate) thumb.classList.add('no-anim');
  thumb.style.transform = `translate(${x}px, ${y}px)`;
  thumb.style.width = `${w}px`;
  thumb.style.height = `${h}px`;
  if (thumb.dataset.placed !== '1') {
    thumb.dataset.placed = '1';
    thumb.classList.add('ready');
  }
  if (!canAnimate) {
    // 强制样式刷新让无过渡落点先生效，再恢复过渡供下次点击使用
    void thumb.offsetWidth;
    thumb.classList.remove('no-anim');
  }
}

/** 初始化模式滑块并挂几何监听（按钮/容器尺寸变化、窗口缩放、字体晚加载均自动无动画对齐） */
export function initModeThumb(): void {
  const group = document.getElementById('mode-group');
  if (!group) return;
  modeThumbGroup = group;
  let thumb = group.querySelector<HTMLElement>(':scope > .mode-thumb');
  if (!thumb) {
    thumb = document.createElement('span');
    thumb.className = 'mode-thumb';
    thumb.setAttribute('aria-hidden', 'true');
    group.prepend(thumb);
  }
  modeThumbEl = thumb;
  syncModeThumb(false);

  const snap = () => {
    window.cancelAnimationFrame(modeThumbRaf);
    modeThumbRaf = window.requestAnimationFrame(() => syncModeThumb(false));
  };
  if ('ResizeObserver' in window) {
    const ro = new ResizeObserver(snap);
    ro.observe(group);
    group.querySelectorAll<HTMLElement>('.capsule').forEach((el) => ro.observe(el));
  }
  window.addEventListener('resize', snap);
  document.fonts?.ready.then(snap).catch(() => {});
}
