/**
 * 顶栏布局位移动画（FLIP）：模式切换或曲库重建会改变选项行的可用宽度，
 * 持续存在的控件需要从旧位置滑到新位置，而不是瞬间跳变。
 *
 * 触发：调用方在 DOM 变更前 capture，变更后 play。
 * 时长 / 缓动：读取 --layout-move-dur（默认 320ms）与 --layout-move-ease
 * （默认 cubic-bezier(0.22, 1, 0.36, 1)）。
 * 尊重系统「减少动态效果」设置，此时不做动画。
 */

export interface LayoutFrame {
  el: HTMLElement;
  left: number;
  top: number;
}

const MOTION_TARGETS =
  '#control-pod .options-row > .mode-options:not(.hidden)';

const FALLBACK_DURATION = 320;
const FALLBACK_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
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
    : FALLBACK_DURATION;
  const easing = cs.getPropertyValue('--layout-move-ease').trim() || FALLBACK_EASING;
  return { duration, easing };
}

export function captureLayoutFrames(): LayoutFrame[] {
  if (!motionEnabled()) return [];
  return Array.from(document.querySelectorAll<HTMLElement>(MOTION_TARGETS))
    .filter((el) => el.getClientRects().length > 0)
    .map((el) => {
      const rect = el.getBoundingClientRect();
      return { el, left: rect.left, top: rect.top };
    });
}

export function playLayoutFrames(frames: LayoutFrame[]): void {
  if (!frames.length || !motionEnabled()) return;
  const { duration, easing } = motionConfig();
  for (const frame of frames) {
    const { el, left, top } = frame;
    if (!el.isConnected || el.classList.contains('hidden') || el.getClientRects().length === 0) continue;
    const rect = el.getBoundingClientRect();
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
