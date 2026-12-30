/**
 * 自由弹奏模式的钢琴卷帘（替换原实时五线谱带）。
 *
 * 两个维度各管一件事：纵向只表示音高，横向只表示时间。
 * - 纵向：每个半音等距；只画 C 线（八度参照），黑键行铺一层极淡底纹，不逐行画线。
 *   可见范围取所有还在画面里的音的最低/最高各留 PAD 个半音，最窄一个八度；
 *   画面里一个音都不剩时回到初始范围。范围变化时所有元素走 130ms 过渡，不跳变。
 * - 横向：新音在右侧「现在」线出生，整体以 SPEED 向左滚动；按住时条向右增长，
 *   条长 = 按住的时值；松开后条冻结、随卷轴滑出并在左缘渐隐。
 * - 配色：所有按下的音都用主题色，浓度分三层——根音最亮最浓，其他和弦音淡一档，
 *   和弦外音最淡（虚线）；同一层里越往高音区越淡（`tint()` 的角色浓度 × 音区系数）。
 *   按住不放时条外光晕随按住时间加浓，提示该松手了（`.pr-hold`，纯 CSS 动画，不占帧预算）。
 *   虚拟键盘不参与这套配色，仍按左右手主题色 + 指法徽章正常显示。
 * - 标签：根音所在行铺淡色底带并在右侧标「根音」；低音不是根音时右标「低音」；
 *   条头标度数与音名（R / ♭3 / 5 / ♭7 / 9 / 13，重复根音标 8）。
 *
 * 高度不写死：画布高度 = 键盘区高度 × 1（与琴键等高），用 ResizeObserver 跟随 #keyboard-dock。
 *
 * 与原 StaffBand 相同的生命周期约定：只在自由弹奏模式运行（setRunning），
 * 失焦 / 切模式 / 踏板兜底走 releaseAll 冻结时值，reset 清空。
 */

import type { Detection } from '../chordDetect';
import { chordToneDegree } from '../chordCatalog';
import { tr, t } from '../i18n';
import { PIANO_ROLL_TAG_KEY } from '../i18n/keys';
import { midiToName, mod12, spellChordTone } from '../theory';

interface RollNote {
  midi: number;
  /** 按下时刻（performance.now 时基） */
  start: number;
  /** 松开时刻；0 = 仍按住 */
  end: number;
  el: HTMLElement;
  /** 入场动画进行中：className 重写时要保住 enter 类 */
  entering: boolean;
  /** 仍按住：className 重写时要保住 hold 类（光晕动画不能被打断重播） */
  held: boolean;
  degree: string;
  cls: string;
  /** 上次写入过的颜色变量签名：观测未变时不重复写 CSS 变量，减少样式重算 */
  tintSig: string;
}

const SPEED = 60; // 横向滚动速度 px/s
const SIDE = 46; // 右侧音名栏宽度
const PAD = 2; // 可见范围在最低/最高音外至少留的半音数
/** 最高/最低音的条心到画布上下边至少留这么多像素（容纳条头标签与粗细过渡） */
const LABEL_PAD_PX = 18;
const MIN_SPAN = 12; // 最窄一个八度：单音、双音不会被放得过大
const DEFAULT_LO = 55;
const DEFAULT_HI = DEFAULT_LO + MIN_SPAN;
/** 时长不足这个宽度的音（快速触键）按固定宽度画，保证看得见；超过后条长才随时长增长 */
const MIN_NOTE_PX = 18;
const BLACK = new Set([1, 3, 6, 8, 10]);
const HEIGHT_RATIO = 1; // 画布高度 = 键盘高度 × 1：自由弹奏卷帘与虚拟键盘等高

const ROOT_TAG = '根音';
const BASS_TAG = '低音';

/** 'b3' → '♭3'，'#11' → '♯11' */
function prettyDegree(deg: string): string {
  return deg.replace(/^b/, '♭').replace(/^#/, '♯');
}

/** 从识别结果为某个 MIDI 音算出条头标签与样式类 */
function describe(midi: number, d: Detection | null): { degree: string; cls: string } {
  if (!d || !d.midis?.includes(midi)) return { degree: '', cls: '' };
  if (d.kind !== 'chord' || d.rootPc === undefined || !d.quality || !d.root) {
    return { degree: '', cls: '' };
  }
  const rel = mod12(midi - d.rootPc);
  const degree = chordToneDegree(d.quality, rel);
  const lowestRoot = d.midis.find((m) => mod12(m - d.rootPc!) === 0);
  const isOctave = rel === 0 && midi !== lowestRoot;
  const cls = [
    rel === 0 && !isOctave ? 'pr-root' : '',
    isOctave ? 'pr-oct' : '',
    !degree ? 'pr-extra' : '',
    midi === d.midis[0] && d.bass ? 'pr-bass' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return { degree: isOctave ? '8' : degree ? prettyDegree(degree) : '', cls };
}

function displayName(midi: number, d: Detection | null): string {
  if (d?.kind === 'chord' && d.rootPc !== undefined && d.quality && d.root) {
    const degree = chordToneDegree(d.quality, mod12(midi - d.rootPc));
    if (degree) return spellChordTone(midi, d.root, degree);
  }
  return midiToName(midi);
}

export class PianoRoll {
  private host: HTMLElement;
  private grid!: HTMLElement;
  private track!: HTMLElement;
  private side!: HTMLElement;
  private nowLine!: HTMLElement;
  private rootBand!: HTMLElement;
  private notes = new Map<number, RollNote>();
  /** 同音重按后让位的旧条：已冻结时值，等滑出画面再删 */
  private dying: { el: HTMLElement; end: number }[] = [];
  /** C 线元素，按 MIDI 号索引，范围变化时只改位置不重建 */
  private cLines = new Map<number, HTMLElement>();
  private sideTags = new Map<string, HTMLElement>();
  private detection: Detection | null = null;
  private lo = DEFAULT_LO;
  private hi = DEFAULT_HI;
  private width = 0;
  private height = 0;
  private running = false;
  private raf = 0;
  /** rAF 代号：切模式后旧回调自动失效 */
  private seq = 0;
  private reduced = false;
  private ro?: ResizeObserver;

  constructor(host: HTMLElement) {
    this.host = host;
    this.reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    host.innerHTML =
      '<div class="pr-field"><div class="pr-grid"></div><div class="pr-track"></div></div>' +
      '<div class="pr-now"></div><div class="pr-side"></div>';
    this.grid = host.querySelector('.pr-grid')!;
    this.track = host.querySelector('.pr-track')!;
    this.side = host.querySelector('.pr-side')!;
    this.nowLine = host.querySelector('.pr-now')!;
    this.rootBand = document.createElement('i');
    this.rootBand.className = 'pr-row pr-row-root';
    this.rootBand.style.display = 'none';
    this.grid.appendChild(this.rootBand);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    const dock = document.getElementById('keyboard-dock');
    if (dock) this.ro.observe(dock);
    this.resize();
  }

  /** 画布高度跟随键盘区：与键盘等高（× 1）取整 */
  private resize(): void {
    const dock = document.getElementById('keyboard-dock');
    if (dock) {
      const h = Math.round(dock.getBoundingClientRect().height * HEIGHT_RATIO);
      if (h > 0) this.host.style.height = `${h}px`;
    }
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    if (w === 0 || h === 0) return;
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.nowLine.style.left = `${w - SIDE}px`;
    this.relayout();
  }

  /** 仅自由弹奏模式运行；离开模式即停帧。滚动是时值信息本身，reduced-motion 下也照常滚，只是去掉入场弹跳 */
  setRunning(on: boolean): void {
    if (on === this.running) return;
    this.running = on;
    this.seq++;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (on) {
      const seq = this.seq;
      this.raf = requestAnimationFrame((t) => this.tick(t, seq));
    }
  }

  reset(): void {
    for (const n of this.notes.values()) n.el.remove();
    this.notes.clear();
    for (const d of this.dying) d.el.remove();
    this.dying = [];
    this.detection = null;
    this.setRange(DEFAULT_LO, DEFAULT_HI);
    this.paintGuides();
    this.track.style.transform = '';
  }

  dispose(): void {
    this.ro?.disconnect();
    cancelAnimationFrame(this.raf);
  }

  /** panic release / 踏板兜底：冻结所有按住音符的时值 */
  releaseAll(): void {
    const now = performance.now();
    for (const n of this.notes.values()) {
      if (!n.end) this.release(n, now);
    }
  }

  /** 识别结果更新：给仍在按住的音换标签、重画根音底带与右侧标记 */
  setDetection(d: Detection | null): void {
    this.detection = d;
    for (const [midi, n] of this.notes) {
      if (n.end) continue;
      const info = describe(midi, d);
      n.degree = info.degree;
      n.cls = info.cls;
      this.paint(n);
    }
    this.paintGuides();
  }

  /** 按键事件入口；非运行态直接忽略 */
  push(midi: number, on: boolean): void {
    if (!this.running) return;
    const now = performance.now();
    if (on) {
      // 同音重复按下：冻结前一段的时值，再开新音符。
      // 前一段要从 notes 里让位（同音只能有一个活条目），所以挂进 dying，由 tick 统一收尸，
      // 否则旧条会永远留在 track 里（滑出画面也不被删，DOM 只增不减）
      const prev = this.notes.get(midi);
      if (prev) {
        this.release(prev, now);
        this.dying.push({ el: prev.el, end: now });
      }
      // 先按候选音把可见范围扩出去，再放新条：否则高音会先按旧范围落位、再被下一帧挪下来
      this.updateRange([midi]);
      this.spawn(midi, now);
    } else {
      const n = this.notes.get(midi);
      if (n && !n.end) this.release(n, now);
    }
    this.updateRange();
  }

  /** 松开一个音：冻结时值并熄掉按住光晕 */
  private release(n: RollNote, now: number): void {
    if (!n.end) {
      n.end = now;
      // 松手时把最终条长写死；之后逐帧 tick 不再反复改冻结条的宽度
      n.el.style.width = `${Math.max(MIN_NOTE_PX, ((n.end - n.start) / 1000) * SPEED)}px`;
    }
    n.held = false;
    n.el.classList.remove('pr-hold');
  }

  private spawn(midi: number, now: number): void {
    const el = document.createElement('div');
    el.innerHTML = '<span class="pr-lab"><b></b><i></i></span>';
    const n: RollNote = { midi, start: now, end: 0, el, entering: false, held: true, degree: '', cls: '', tintSig: '' };
    el.style.left = `${(now / 1000) * SPEED}px`;
    // 新条必须当场定位：可见范围没变时 setRange 会提前返回、不会触发 relayout，
    // 那时若不给 top 它就会停在画布顶边（表现为"高音顶在最上方"）
    const rowH = this.rowH();
    el.style.top = `${this.barTop(midi, rowH, this.barH(rowH))}px`;
    el.style.height = `${this.barH(rowH)}px`;
    this.track.appendChild(el);
    this.notes.set(midi, n);
    const info = describe(midi, this.detection);
    n.degree = info.degree;
    n.cls = info.cls;
    this.paint(n);
    if (!this.reduced) {
      n.entering = true;
      el.classList.add('pr-enter');
      el.addEventListener('animationend', () => { n.entering = false; el.classList.remove('pr-enter'); }, { once: true });
    }
  }

  /** 当前行高：画布实际高度 / 可见半音数 */
  private rowH(): number {
    return this.height / Math.max(1, this.hi - this.lo);
  }

  private barH(rowH: number): number {
    return Math.max(4, Math.min(10, rowH - 2));
  }

  /** 条心落在该半音行的中线上 */
  private barTop(midi: number, rowH: number, barH: number): number {
    return this.height - (midi - this.lo + 0.5) * rowH - barH / 2;
  }

  private paint(n: RollNote): void {
    const cls = `pr-bar ${n.cls}${n.entering ? ' pr-enter' : ''}${n.held ? ' pr-hold' : ''}`;
    if (n.el.className !== cls) n.el.className = cls;
    this.tint(n);
    const [deg, name] = n.el.firstElementChild!.children;
    if (deg.textContent !== n.degree) deg.textContent = n.degree;
    const nextName = displayName(n.midi, this.detection);
    if (name.textContent !== nextName) name.textContent = nextName;
  }

  /**
   * 主题色浓度：角色（根音 / 和弦音 / 和弦外音）× 音区系数（越往高音越淡）。
   * 只写 CSS 变量，实际混色交给样式表，避免每帧改内联色值。
   */
  private tint(n: RollNote): void {
    const isRoot = n.cls.includes('pr-root');
    const isOctave = n.cls.includes('pr-oct');
    const isExtra = n.cls.includes('pr-extra');
    const role = isRoot ? 1 : isOctave ? 0.62 : isExtra ? 0.2 : 0.46;
    // 音区系数：E3 以下满浓度，往上线性变淡，C5 之后压到四成半
    const reg = Math.min(1, Math.max(0.45, 1 - (n.midi - 52) / 44));
    const a = role * (0.55 + 0.45 * reg);
    const sig = `${a.toFixed(3)}|${isRoot ? 1 : 0}`;
    if (sig === n.tintSig) return;
    n.tintSig = sig;
    const el = n.el;
    el.style.setProperty('--pr-fill', `${(a * 100).toFixed(1)}%`);
    el.style.setProperty('--pr-line', `${(Math.min(1, a + 0.3) * 100).toFixed(1)}%`);
    el.style.setProperty('--pr-att', `${(0.5 + 0.5 * a).toFixed(2)}`);
    el.style.setProperty('--pr-glow', (isRoot ? 0.35 + 0.45 * a : 0.16 + 0.4 * a).toFixed(2));
  }

  /** 可见范围：所有还在画面里的音（含已松开但未滑出的）决定，没有音则回初始范围。
   *  上下留白按行高反推（至少 LABEL_PAD_PX），音多行距变小时多留几个半音，条头标签不会顶到画布边 */
  private updateRange(extra: number[] = []): void {
    const live = this.host.clientHeight;
    if (live > 0) this.height = live;
    if (this.notes.size === 0 && extra.length === 0) {
      this.setRange(DEFAULT_LO, DEFAULT_HI);
      return;
    }
    let lo = Infinity;
    let hi = -Infinity;
    for (const m of [...this.notes.keys(), ...extra]) {
      lo = Math.min(lo, m);
      hi = Math.max(hi, m);
    }
    let pad = PAD;
    for (let i = 0; i < 2; i++) {
      const rowH = this.height / Math.max(MIN_SPAN, hi - lo + 2 * pad);
      pad = Math.max(PAD, Math.ceil(LABEL_PAD_PX / Math.max(1, rowH)));
    }
    lo -= pad;
    hi = Math.max(lo + MIN_SPAN, hi + pad);
    this.setRange(lo, hi);
  }

  private setRange(lo: number, hi: number): void {
    // 兜底：按最终行高复查两端，最高/最低音的条心必须离画布边至少 LABEL_PAD_PX，不够就再扩一个半音
    const extremeLo = this.extremeMidi(true);
    const extremeHi = this.extremeMidi(false);
    for (let guard = 0; guard < 12 && extremeHi !== null; guard++) {
      const rowH = this.height / Math.max(MIN_SPAN, hi - lo);
      if (this.height - (extremeHi - lo + 0.5) * rowH >= LABEL_PAD_PX) break;
      hi += 1;
    }
    for (let guard = 0; guard < 12 && extremeLo !== null; guard++) {
      const rowH = this.height / Math.max(MIN_SPAN, hi - lo);
      if ((extremeLo - lo + 0.5) * rowH >= LABEL_PAD_PX) break;
      lo -= 1;
    }
    if (lo === this.lo && hi === this.hi) return;
    this.lo = lo;
    this.hi = hi;
    this.relayout();
  }

  /** 当前画面里最高（或最低）的音；没有音时为 null */
  private extremeMidi(lowest: boolean): number | null {
    if (this.notes.size === 0) return null;
    let ext: number | null = null;
    for (const m of this.notes.keys()) {
      if (ext === null || (lowest ? m < ext : m > ext)) ext = m;
    }
    return ext;
  }

  /** 行高 = 画布高度 / 行数；所有元素只改 top / height，交给 CSS 过渡 */
  private relayout(): void {
    // 以画布实际高度为准：浮岛收缩（猜提示换行、窗口变矮）先于 ResizeObserver 生效时，
    // 用旧高度排布会把最上面的音排到可视区之外
    const live = this.host.clientHeight;
    if (live > 0 && live !== this.height) this.height = live;
    if (this.height === 0) return;
    const rowH = this.rowH();
    const barH = this.barH(rowH);
    const topOf = (m: number) => this.height - (m - this.lo + 1) * rowH;

    // C 线：范围内的每个 C 一条；范围变化时新增淡入、离开的移除
    const wanted = new Set<number>();
    for (let m = Math.ceil(this.lo / 12) * 12; m <= this.hi; m += 12) wanted.add(m);
    for (const [m, el] of this.cLines) {
      if (!wanted.has(m)) {
        el.remove();
        this.cLines.delete(m);
      }
    }
    for (const m of wanted) {
      let el = this.cLines.get(m);
      if (!el) {
        el = document.createElement('i');
        el.className = 'pr-row pr-row-c';
        this.grid.appendChild(el);
        this.cLines.set(m, el);
      }
      el.style.top = `${topOf(m)}px`;
      el.style.height = `${rowH}px`;
    }
    this.paintGuides();
    for (const n of this.notes.values()) {
      n.el.style.top = `${this.barTop(n.midi, rowH, barH)}px`;
      n.el.style.height = `${barH}px`;
    }
  }

  /** 根音底带与右侧标记：C 音名 + 根音 / 低音 */
  private paintGuides(): void {
    const rowH = this.height / (this.hi - this.lo);
    const midOf = (m: number) => this.height - (m - this.lo + 0.5) * rowH;
    const d = this.detection;
    const isChord = !!d && d.kind === 'chord' && d.rootPc !== undefined && !!d.quality && !!d.root;
    const lowestRoot = isChord ? d!.midis.find((m) => mod12(m - d!.rootPc!) === 0) : undefined;

    if (lowestRoot !== undefined) {
      this.rootBand.style.display = '';
      this.rootBand.style.top = `${this.height - (lowestRoot - this.lo + 1) * rowH}px`;
      this.rootBand.style.height = `${rowH}px`;
    } else {
      this.rootBand.style.display = 'none';
    }

    // 复用已有右侧标签，只在内容或位置变化时更新，避免每次识别重排整列 DOM
    const want = new Map<string, { midi: number; text: string; cls: string }>();
    for (const m of this.cLines.keys()) {
      want.set(`c:${m}`, { midi: m, text: `C${Math.floor(m / 12) - 1}`, cls: 'pr-c' });
    }
    if (lowestRoot !== undefined) {
      want.set('root', { midi: lowestRoot, text: t(PIANO_ROLL_TAG_KEY.root), cls: 'pr-tag' });
    }
    if (isChord && d!.bass && d!.midis.length) {
      want.set('bass', { midi: d!.midis[0], text: t(PIANO_ROLL_TAG_KEY.bass), cls: 'pr-tag' });
    }
    for (const [key, el] of this.sideTags) {
      if (!want.has(key)) {
        el.remove();
        this.sideTags.delete(key);
      }
    }
    for (const [key, item] of want) {
      let el = this.sideTags.get(key);
      if (!el) {
        el = document.createElement('span');
        this.side.appendChild(el);
        this.sideTags.set(key, el);
      }
      if (el.className !== item.cls) el.className = item.cls;
      if (el.textContent !== item.text) el.textContent = item.text;
      const top = `${midOf(item.midi)}px`;
      if (el.style.top !== top) el.style.top = top;
    }
  }

  private tick = (_t: number, seq: number): void => {
    if (!this.running || seq !== this.seq) return;
    try {
      const now = performance.now();
      const nowX = this.width - SIDE;
      const shift = (now / 1000) * SPEED;
      this.track.style.transform = `translate3d(${nowX - shift}px, 0, 0)`;
      let removed = false;
      for (const [midi, n] of this.notes) {
        // 只有仍按住的条需要逐帧增长；松手后的条在 release() 里已定长，避免每帧重排
        if (!n.end) {
          n.el.style.width = `${Math.max(MIN_NOTE_PX, ((now - n.start) / 1000) * SPEED)}px`;
        }
        if (n.end && (n.end / 1000) * SPEED - shift + nowX < -8) {
          n.el.remove();
          this.notes.delete(midi);
          removed = true;
        }
      }
      if (removed) this.updateRange();
      // 让位的旧条：同样滑出左缘就删（不在 notes 里，不影响可见范围）
      if (this.dying.length) {
        this.dying = this.dying.filter((d) => {
          if ((d.end / 1000) * SPEED - shift + nowX < -8) {
            d.el.remove();
            return false;
          }
          return true;
        });
      }
    } finally {
      if (this.running && seq === this.seq) {
        this.raf = requestAnimationFrame((tt) => this.tick(tt, seq));
      }
    }
  };
}
