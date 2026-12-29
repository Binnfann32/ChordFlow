/**
 * 定制和弦进行编辑器视图：负责编辑器列表、和弦进行下拉、分享码导入导出的
 * DOM 渲染与交互；只在构造时注入练琴状态机的读写回调，不反向依赖 app.ts。
 * 弹窗显隐由通用浮层控制器统一管理。
 */
import {
  BUILTIN_PROGRESSIONS,
  CATEGORY_LABELS,
  matchesKeyFilter,
  NEO_SOUL_PACK,
  type Category,
  type Progression,
} from '../data/progressions';
import { decodeShare, downloadShareFile, encodeShare, validateShare } from '../libraryShare';
import { setI18nAttr, t } from '../i18n';
import type { I18nKey } from '../i18n/locales/chs';
import { BEAT_COUNT_KEY, CATEGORY_KEY, COLOR_FAMILY_KEY, DYNAMICS_LEVEL_KEY, RHYTHM_KEY } from '../i18n/keys';
import { progressionDesc, progressionName } from '../i18n/values';
import {
  clampBeats,
  DEFAULT_METER,
  DEFAULT_RHYTHM,
  isValidRhythm,
  METER_OPTIONS,
  meterKey,
  parseMeter,
  RHYTHM_LABELS,
  type PreviewChord,
  type RhythmPattern,
} from '../rhythm';
import { nameToPc, pcName } from '../theory';
import {
  CHORD_QUALITIES,
  COLOR_FAMILIES,
  familyOfQuality,
  QUALITY_IDS_BY_FAMILY,
  QUALITY_LABEL,
} from '../chordCatalog';
import { resolveChord, type ChordSpec, type VoicingRange } from '../voicing';
import {
  DYNAMICS_LEVELS,
  DYNAMICS_LEVEL_LABEL,
  type DynamicsLevel,
} from '../dynamics';
import type { PopoverController } from '../popover';
import { collapseAdjacent } from '../progressionDisplay';
import { EditorSelectHost, type EditorOption, type EditorOptionGroup } from './editorSelect';

const $ = (id: string): HTMLElement => document.getElementById(id)!;

/**
 * 编辑器参数下拉的唯一来源：顶部「添加和弦」行与已添加列表行共用。
 * 此前两处各写一份选项表，结果拍数文案不一致（「4 拍」vs「4」）、
 * 力度重复记号（「mp mp (medium soft)」）、节奏型还少了「四分琶音」。
 */

const METER_TIP = 'app.chord-meter';
const BEATS_TIP = 'app.chord-duration-in-beats';
const RHYTHM_TIP = 'app.chord-rhythm';
const DYNAMICS_TIP = 'app.notated-dynamics-leave';

const meterOptions = (): EditorOption[] => METER_OPTIONS.map((m) => [meterKey(m), meterKey(m)]);

const beatOptions = (current?: number): EditorOption[] => {
  // 1–16 覆盖常见值，再补长和弦档位；转换出的非整档拍数动态补进当前项
  const nums = new Set<number>();
  for (let n = 1; n <= 16; n++) nums.add(n);
  for (const n of [20, 24, 28, 32, 40, 48, 56, 64]) nums.add(n);
  if (current !== undefined && Number.isFinite(current)) nums.add(Math.max(1, Math.min(64, Math.round(current))));
  return [...nums]
    .sort((a, b) => a - b)
    .map((n) => [String(n), n <= 8 ? t(BEAT_COUNT_KEY[n - 1]) : `${n} ${t('editor.beats')}`] as EditorOption);
};

const rhythmOptions = (): EditorOption[] =>
  Object.entries(RHYTHM_LABELS).map(([v]) => [v, t(RHYTHM_KEY[v])] as EditorOption);

/** 力度选项：记号 + 释义；释义本身已不含记号前缀，拼出来不会重复 */
const dynamicsOptions = (): EditorOption[] => [
  ['auto', t('editor.auto-dynamics')],
  ...DYNAMICS_LEVELS.map((v) => [v, `${v} ${t(DYNAMICS_LEVEL_KEY[v])}`] as EditorOption),
];

/** 行内根音与品质下拉：与顶部添加行同源，改完即时反映到和弦名 */
const rootOptions = (): EditorOption[] =>
  Array.from({ length: 12 }, (_, i) => [String(i), pcName(i)] as EditorOption);

/** 编辑器里的品质显示名：大三和弦的和弦后缀为空，但选择器里不能是空白点击区 */
const qualityDisplay = (id: string): string =>
  QUALITY_LABEL[id] || (id === 'maj' ? t('mode.major') : id);

/** 品质选项按色彩族分组，显示文本与和弦符号后缀一致 */
const qualityGroups = (current?: string): EditorOptionGroup[] => {
  const groups = COLOR_FAMILIES.map(
    (f) =>
      [
        t(COLOR_FAMILY_KEY[f.id]),
        QUALITY_IDS_BY_FAMILY[f.id].map((id) => [id, qualityDisplay(id)] as EditorOption),
      ] as [string, EditorOption[]]
  );
  if (current && !CHORD_QUALITIES[current]) {
    groups.push([current, [[current, qualityDisplay(current)]]]);
  }
  return groups;
};

export interface EditorViewDeps {
  popovers: PopoverController;
  customProgressions: () => Progression[];
  addProgression: (p: Progression) => void;
  addProgressions: (list: Progression[]) => void;
  updateProgression: (id: string, p: Progression) => void;
  removeProgression: (id: string) => void;
  neoSoulUnlocked: () => boolean;
  bpm: () => number;
  voicingRange: () => VoicingRange;
  persist: () => void;
  selectProgression: (p: Progression) => void;
  switchToProgressionMode: () => void;
  /** 进行模式调性筛选；返回 -1/all 表示不过滤 */
  keyFilter: () => { tonic: number; mode: 'all' | 'major' | 'minor' };
  showToast: (key: I18nKey, ...args: Array<string | number>) => void;
  previewChord: (notes: number[], spec: ChordSpec) => void;
  previewProgression: (items: PreviewChord[]) => void;
  cancelPreview: () => void;
}

export class EditorView {
  private draft: ChordSpec[] = [];
  /** 由 MIDI 转换带入的推荐速度；用户手工打开编辑器时为 null，保存时沿用当前全局 BPM */
  private draftBpm: number | null = null;
  /** 正在就地编辑的已保存进行 ID；null 表示新建草稿 */
  private editingId: string | null = null;
  private editingName = '';
  private renderShareResult: (() => void) | null = null;
  /** 顶部添加行各字段当前值（自绘选择器，不用原生 select 作状态源） */
  private addValues: Record<string, string> = {
    root: '0', quality: 'maj', meter: '4/4', beats: '4', rhythm: 'arpeggio4', dynamics: 'auto',
  };
  private selectHost: EditorSelectHost;

  constructor(private readonly deps: EditorViewDeps) {
    this.selectHost = new EditorSelectHost(deps.popovers);
    this.populateQualitySelect();
    this.populateAddRowSelects();
    this.initLibraryPicker();
    $('editor-cancel-edit').addEventListener('click', () => this.cancelEdit());
    $('editor-save-as-new').addEventListener('click', () => this.save(true));
  }

  /** 曲库选择器：隐藏 select 保留状态源，可见菜单完全自定义以控制宽度与滚动条 */
  private initLibraryPicker(): void {
    const menu = $('library-select-menu');
    this.deps.popovers.register({
      el: menu,
      triggers: [$('library-select-trigger')],
      onOpen: () => {
        $('library-select-trigger').setAttribute('aria-expanded', 'true');
        menu.querySelector<HTMLElement>('.library-option.is-selected')
          ?.scrollIntoView({ block: 'nearest' });
      },
      onClose: () => $('library-select-trigger').setAttribute('aria-expanded', 'false'),
    });
    menu.addEventListener('click', (e) => {
      const option = (e.target as HTMLElement).closest<HTMLElement>('.library-option');
      if (!option || option.classList.contains('is-disabled')) return;
      const sel = $('library-select') as HTMLSelectElement;
      sel.value = option.dataset.value ?? '';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      this.deps.popovers.close(menu);
      this.updateLibrarySelectTip();
    });
  }

  /** 从统一目录按色彩族分组重建顶部品质选择器；语言切换时保留当前选择 */
  private populateQualitySelect(): void {
    const key = 'quality';
    const value = CHORD_QUALITIES[this.addValues[key]] ? this.addValues[key] : 'maj';
    this.addValues[key] = value;
    this.selectHost.attach($('editor-quality'), {
      value,
      groups: qualityGroups(value),
      tipKey: 'editor.quality',
      onChange: (v) => { this.addValues[key] = v; },
    });
  }

  /** 顶部「添加和弦」行六个参数：与列表行共用同一份选项表，语言切换时同步重建 */
  private populateAddRowSelects(): void {
    const defs: Array<[string, string, EditorOption[], string]> = [
      ['root', 'editor-root', rootOptions(), 'editor.root'],
      ['meter', 'editor-meter', meterOptions(), METER_TIP],
      ['beats', 'editor-beats', beatOptions(), BEATS_TIP],
      ['rhythm', 'editor-rhythm', rhythmOptions(), RHYTHM_TIP],
      ['dynamics', 'editor-dynamics', dynamicsOptions(), DYNAMICS_TIP],
    ];
    for (const [key, id, options, tip] of defs) {
      const trigger = $(id);
      if (!trigger) continue;
      const val = this.addValues[key];
      const value = options.some(([v]) => v === val) ? val : (trigger.dataset.default ?? options[0][0]);
      this.addValues[key] = value;
      this.selectHost.attach(trigger, {
        value,
        options,
        tipKey: tip,
        onChange: (v) => { this.addValues[key] = v; },
      });
    }
  }

  private get modal(): HTMLElement {
    return $('editor-modal');
  }

  isOpen(): boolean {
    return this.deps.popovers.isOpen(this.modal);
  }

  /** 打开编辑器：每次从空草稿开始 */
  open(): void {
    this.draft = [];
    this.draftBpm = null;
    this.editingId = null;
    this.editingName = '';
    this.render();
    this.renderSavedList();
    ($('editor-name') as HTMLInputElement).value = '';
  }

  /**
   * 带草稿打开编辑器：用于「从 MIDI A–B 段转成进行」——
   * 转换结果直接落在草稿里，用户只需改个名字再保存。
   */
  openWithDraft(chords: ChordSpec[], suggestedName = '', defaultBpm?: number): void {
    this.draft = chords.map((c) => ({ ...c }));
    this.draftBpm = defaultBpm ?? null;
    this.editingId = null;
    this.editingName = '';
    this.render();
    this.renderSavedList();
    ($('editor-name') as HTMLInputElement).value = suggestedName;
    // 跳过 onOpen：常规 open() 会把草稿清空、名称抹掉；转换结果必须原样保留。
    this.deps.popovers.open(this.modal, true);
  }

  close(): void {
    this.deps.cancelPreview(); // 编辑器试听与整段演示共用 token，关闭即终止挂起回调
  }

  /** 语言切换后重绘仍可见的动态文案 */
  refreshI18n(): void {
    this.populateQualitySelect();
    this.populateAddRowSelects();
    if (this.isOpen()) {
      this.render();
      this.renderSavedList();
      this.syncEditingUI();
    }
    if (this.renderShareResult && !$('share-result').classList.contains('hidden')) {
      this.renderShareResult();
    }
  }

  add(): void {
    if (this.draft.length >= 32) {
      this.deps.showToast('app.custom-progression-can-contain');
      return;
    }
    const root = pcName(Number(this.addValues.root));
    const rawQuality = this.addValues.quality;
    const quality = CHORD_QUALITIES[rawQuality] ? rawQuality : 'maj';
    const beats = clampBeats(Number(this.addValues.beats));
    const meter = parseMeter(this.addValues.meter) ?? { ...DEFAULT_METER };
    const rhythmValue = this.addValues.rhythm;
    const rhythm: RhythmPattern = isValidRhythm(rhythmValue) ? rhythmValue : DEFAULT_RHYTHM;
    const dynValue = this.addValues.dynamics;
    const level = DYNAMICS_LEVELS.includes(dynValue as DynamicsLevel) ? (dynValue as DynamicsLevel) : undefined;
    this.draft.push({
      symbol: EditorView.symbolOf(root, quality),
      roman: '',
      root,
      quality,
      meter,
      beats,
      rhythm,
      ...(level ? { dynamics: { level } } : {}),
    });
    this.render();
  }

  /** 和弦名统一拼写：改根音 / 品质 / 斜杠低音时都走这里 */
  private static symbolOf(root: string, quality: string, bass?: string): string {
    const base = `${root}${QUALITY_LABEL[quality] ?? quality}`;
    return bass ? `${base}/${bass}` : base;
  }

  /** 行内编辑与拆分/合并后统一重绘列表和上方拍数比例条 */
  render(): void {
    const list = $('editor-list');
    list.innerHTML = '';
    this.renderMap();
    const totalBeats = this.draft.reduce((sum, c) => sum + c.beats, 0) || 1;
    this.draft.forEach((spec, i) => {
      const li = document.createElement('li');
      li.className = 'editor-item';
      li.dataset.index = String(i);
      li.style.setProperty('--beat-ratio', String(spec.beats / totalBeats));
      const itemFam = familyOfQuality(spec.quality);
      if (itemFam) li.style.setProperty('--item-ink', `var(--fam-ink-${itemFam})`);

      const head = document.createElement('div');
      head.className = 'editor-item-head';
      /** 显示即控件：文字词元直接是自绘现代选择器，按内容自然撑开不截断 */
      const mkInline = (
        value: string,
        label: string,
        options: EditorOption[],
        title: string,
        onChange: (v: string) => void,
        groups?: EditorOptionGroup[]
      ): HTMLElement => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'inline-select';
        btn.setAttribute('aria-label', t(title));
        this.selectHost.attach(btn, {
          value,
          label,
          options,
          groups,
          tipKey: title,
          inline: true,
          onChange: (v) => { onChange(v); this.render(); },
        });
        return btn;
      };
      const sep = (text: string) => {
        const s = document.createElement('span');
        s.className = 'editor-item-sep';
        s.textContent = text;
        return s;
      };

      const text = document.createElement('div');
      text.className = 'editor-item-text';
      const rootIdx = Math.max(0, nameToPc(spec.root));
      const rootSel = mkInline(String(rootIdx), spec.root, rootOptions(), 'editor.root', (v) => {
        spec.root = pcName(Number(v));
        spec.symbol = EditorView.symbolOf(spec.root, spec.quality, spec.bass);
      });
      const qualitySel = mkInline(
        spec.quality,
        qualityDisplay(spec.quality),
        [],
        'editor.quality',
        (v) => {
          if (!CHORD_QUALITIES[v]) return;
          spec.quality = v;
          spec.symbol = EditorView.symbolOf(spec.root, spec.quality, spec.bass);
        },
        qualityGroups(spec.quality)
      );
      rootSel.classList.add('is-chord-token');
      qualitySel.classList.add('is-chord-token');
      const beatOpts = beatOptions(spec.beats);
      const beatLabel = beatOpts.find(([v]) => v === String(spec.beats))?.[1] ?? `${spec.beats} ${t('editor.beats')}`;
      text.append(
        rootSel,
        qualitySel,
        ...(spec.bass ? [sep(`/${spec.bass}`)] : []),
        sep('·'),
        mkInline(meterKey(spec.meter), meterKey(spec.meter), meterOptions(), METER_TIP, (v) => {
          const meter = parseMeter(v);
          if (meter) spec.meter = { ...meter };
        }),
        sep('·'),
        mkInline(String(spec.beats), beatLabel, beatOpts, BEATS_TIP, (v) => {
          spec.beats = clampBeats(Number(v));
        }),
        sep('·'),
        mkInline(spec.rhythm, t(RHYTHM_KEY[spec.rhythm]), rhythmOptions(), RHYTHM_TIP, (v) => {
          if (isValidRhythm(v)) spec.rhythm = v;
        }),
        sep('·'),
        mkInline(
          spec.dynamics?.level ?? 'auto',
          spec.dynamics?.level ?? t('editor.auto-dynamics'),
          dynamicsOptions(),
          DYNAMICS_TIP,
          (v) => {
            const level = DYNAMICS_LEVELS.includes(v as DynamicsLevel) ? (v as DynamicsLevel) : undefined;
            if (level) spec.dynamics = { ...(spec.dynamics ?? {}), level };
            else delete spec.dynamics;
          }
        )
      );

      const tools = document.createElement('div');
      tools.className = 'editor-tools';
      const mkBtn = (text: string, title: string, fn: () => void, disabled = false) => {
        const b = document.createElement('button');
        b.className = 'btn tiny ghost';
        b.textContent = text;
        b.disabled = disabled;
        if (title.startsWith('editor.')) setI18nAttr(b, 'data-tip', title);
        else b.setAttribute('data-tip', title);
        if (!disabled) b.addEventListener('click', fn);
        return b;
      };
      tools.appendChild(mkBtn('↑', 'app.move-up', () => {
        if (i > 0) {
          [this.draft[i - 1], this.draft[i]] = [this.draft[i], this.draft[i - 1]];
          this.render();
        }
      }, i === 0));
      tools.appendChild(mkBtn('↓', 'app.move-down', () => {
        if (i < this.draft.length - 1) {
          [this.draft[i + 1], this.draft[i]] = [this.draft[i], this.draft[i + 1]];
          this.render();
        }
      }, i === this.draft.length - 1));
      tools.appendChild(mkBtn('▶', 'app.preview', () => {
        const ch = resolveChord(spec, null, this.deps.voicingRange());
        this.deps.previewChord([...ch.lh, ...ch.rh], spec);
      }));
      const canSplit = spec.beats >= 2 && spec.beats % 2 === 0 && this.draft.length < 32;
      tools.appendChild(mkBtn(t('editor.split'), canSplit ? 'app.split-chord' : t('editor.split-only-even'), () => {
        this.splitAt(i);
      }, !canSplit));
      const next = this.draft[i + 1];
      const canMerge = !!next &&
        next.symbol === spec.symbol &&
        next.root === spec.root &&
        next.quality === spec.quality &&
        next.meter.numerator === spec.meter.numerator &&
        next.meter.denominator === spec.meter.denominator;
      tools.appendChild(mkBtn(t('editor.merge'), canMerge ? 'app.merge-chords' : t('editor.merge-requirement'), () => {
        this.mergeAt(i);
      }, !canMerge));
      tools.appendChild(mkBtn('✕', 'editor.delete', () => {
        this.draft.splice(i, 1);
        this.render();
      }));
      head.append(text, tools);
      li.append(head);
      list.appendChild(li);
    });
    if (this.draft.length === 0) {
      const li = document.createElement('li');
      li.className = 'editor-item empty';
      li.textContent = t('editor.chords-yet-pick');
      list.appendChild(li);
    }
    this.syncEditingUI();
  }

  /** 部分图形化：按拍数占比绘制可点击的分段比例条，点段落定位到对应行 */
  private renderMap(): void {
    const map = $('editor-map');
    map.innerHTML = '';
    if (this.draft.length === 0) {
      map.classList.add('hidden');
      return;
    }
    map.classList.remove('hidden');
    const total = this.draft.reduce((sum, c) => sum + c.beats, 0);
    const head = document.createElement('div');
    head.className = 'editor-map-head';
    head.textContent = t('editor.total-beats', total);
    map.appendChild(head);
    const track = document.createElement('div');
    track.className = 'editor-map-track';
    // 比例条合并相邻同和弦（只看和弦名与色彩族，忽略节奏、拍子与力度），
    // 与和弦进行视窗胶囊一致；列表仍逐段保留切分与编辑自由度
    const { groups } = collapseAdjacent(
      this.draft,
      (spec) => `${spec.symbol}|${familyOfQuality(spec.quality) ?? ''}`
    );
    groups.forEach((group) => {
      const first = group.items[0];
      const beats = group.items.reduce((sum, c) => sum + c.beats, 0);
      const seg = document.createElement('button');
      seg.type = 'button';
      seg.className = 'editor-map-seg';
      seg.style.flexGrow = String(beats);
      const fam = familyOfQuality(first.quality);
      if (fam) seg.style.setProperty('--seg-fam', `var(--fam-${fam})`);
      // 组内力度不同时并列展示真实力度记号，不因合并丢失力度信息
      const levels = [...new Set(
        group.items.map((c) => c.dynamics?.level).filter((v): v is DynamicsLevel => !!v)
      )];
      const dynText = levels.length > 1 ? ` · ${levels.join(' / ')}` : '';
      seg.setAttribute('data-tip', `${first.symbol} · ${beats} ${t('editor.beats')}${dynText}`);
      const name = document.createElement('span');
      name.className = 'em-name';
      name.textContent = first.symbol;
      const beatsEl = document.createElement('span');
      beatsEl.className = 'em-beats';
      beatsEl.textContent = String(beats);
      seg.append(name, beatsEl);
      seg.addEventListener('click', () => {
        const item = $('editor-list').querySelector<HTMLElement>(`.editor-item[data-index="${group.firstIndex}"]`);
        item?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        item?.classList.add('is-focus');
        window.setTimeout(() => item?.classList.remove('is-focus'), 1200);
      });
      track.appendChild(seg);
    });
    map.appendChild(track);
  }

  /** 把偶数拍的一个和弦槽一分为二，两段继承拍号、节奏与力度，可各自改和弦 */
  private splitAt(i: number): void {
    const spec = this.draft[i];
    if (!spec || spec.beats < 2 || spec.beats % 2 !== 0 || this.draft.length >= 32) return;
    const half = spec.beats / 2;
    spec.beats = half;
    this.draft.splice(i + 1, 0, { ...spec, dynamics: spec.dynamics ? { ...spec.dynamics } : undefined });
    this.render();
  }

  /** 合并相邻同和弦、同拍号的两段 */
  private mergeAt(i: number): void {
    const a = this.draft[i];
    const b = this.draft[i + 1];
    if (!a || !b || a.symbol !== b.symbol || meterKey(a.meter) !== meterKey(b.meter)) return;
    a.beats = clampBeats(a.beats + b.beats);
    this.draft.splice(i + 1, 1);
    this.render();
  }

  previewAll(): void {
    if (this.draft.length === 0) return;
    const items: PreviewChord[] = [];
    let prevRh: number[] | null = null;
    for (const spec of this.draft) {
      const ch = resolveChord(spec, prevRh, this.deps.voicingRange());
      prevRh = ch.rh;
      items.push({ notes: [...ch.lh, ...ch.rh], spec });
    }
    this.deps.previewProgression(items);
  }

  /** asNew=true 时忽略编辑态，另存为一条新进行 */
  save(asNew = false): void {
    if (this.draft.length === 0) return;
    const name = ($('editor-name') as HTMLInputElement).value.trim() || t('editor.my-progression');
    const keepId = !asNew ? this.editingId : null;
    const prog: Progression = {
      id: keepId ?? `custom_${Date.now()}`,
      category: 'custom',
      name,
      description: collapseAdjacent(this.draft, (c) => c.symbol)
        .groups.map((g) => g.items[0].symbol)
        .join(' → '),
      defaultBpm: this.draftBpm ?? this.deps.bpm(),
      chords: this.draft.map((c) => ({
        ...c,
        meter: { ...c.meter },
        ...(c.dynamics ? { dynamics: { ...c.dynamics } } : {}),
      })),
    };
    this.draftBpm = null;
    if (keepId) this.deps.updateProgression(keepId, prog);
    else this.deps.addProgression(prog);
    this.editingId = null;
    this.editingName = '';
    this.deps.persist();
    this.buildLibrarySelect();
    this.renderSavedList();
    this.syncEditingUI();
    const sel = $('library-select') as HTMLSelectElement;
    sel.value = prog.id;
    this.deps.selectProgression(prog);
    this.deps.switchToProgressionMode();
    this.deps.popovers.close(this.modal);
  }

  /** 编辑态的按钮文案与提示条：避免「保存」悄悄多出一条重复进行 */
  private syncEditingUI(): void {
    const editing = this.editingId !== null;
    $('editor-editing-bar').classList.toggle('hidden', !editing);
    $('editor-save-as-new').classList.toggle('hidden', !editing);
    $('editor-save').textContent = t(editing ? 'editor.update-progression' : 'editor.save-progression');
    if (editing) $('editor-editing-text').textContent = t('editor.editing-hint', this.editingName);
  }

  /** 把已保存进行载入草稿就地编辑，保存时覆盖原条目 */
  private loadForEdit(id: string): void {
    const p = this.findCustom(id);
    if (!p) return;
    this.draft = p.chords.map((c) => ({
      ...c,
      meter: { ...c.meter },
      ...(c.dynamics ? { dynamics: { ...c.dynamics } } : {}),
    }));
    this.draftBpm = p.defaultBpm ?? null;
    this.editingId = p.id;
    this.editingName = progressionName(p);
    ($('editor-name') as HTMLInputElement).value = this.editingName;
    this.render();
    this.renderSavedList();
    $('editor-list').scrollTop = 0;
    $('editor-list').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  private cancelEdit(): void {
    this.editingId = null;
    this.editingName = '';
    this.draft = [];
    this.draftBpm = null;
    ($('editor-name') as HTMLInputElement).value = '';
    this.render();
    this.renderSavedList();
  }

  /** 已保存自建进行的逐条管理：导出 / 就地编辑 / 删除 */
  renderSavedList(): void {
    const list = $('saved-list');
    const count = $('saved-count');
    const items = this.deps.customProgressions();
    count.textContent = String(items.length);
    list.innerHTML = '';
    if (items.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'saved-item empty';
      empty.textContent = t('editor.custom-progressions-yet-save');
      list.appendChild(empty);
      return;
    }
    for (const p of items) {
      const li = document.createElement('li');
      li.className = 'saved-item' + (p.id === this.editingId ? ' is-editing' : '');
      li.dataset.id = p.id;
      const info = document.createElement('div');
      info.className = 'saved-item-info';
      const name = document.createElement('span');
      name.className = 'saved-item-name';
      name.textContent = progressionName(p);
      const desc = document.createElement('span');
      desc.className = 'saved-item-desc';
      desc.textContent = progressionDesc(p);
      info.append(name, desc);
      const tools = document.createElement('div');
      tools.className = 'saved-item-tools';
      const exportBtn = document.createElement('button');
      exportBtn.className = 'btn tiny ghost';
      exportBtn.dataset.action = 'export';
      exportBtn.setAttribute('data-tip', t('editor.export-json'));
      exportBtn.textContent = t('editor.export');
      const editBtn = document.createElement('button');
      editBtn.className = 'btn tiny ghost';
      editBtn.dataset.action = 'edit';
      editBtn.setAttribute('data-tip', t('editor.edit'));
      editBtn.textContent = t('editor.edit');
      const deleteBtn = document.createElement('button');
      deleteBtn.className = 'btn tiny ghost saved-delete';
      deleteBtn.dataset.action = 'delete';
      deleteBtn.setAttribute('data-tip', t('editor.delete-it-twice-actually'));
      deleteBtn.textContent = t('editor.delete');
      tools.append(exportBtn, editBtn, deleteBtn);
      li.append(info, tools);
      list.appendChild(li);
    }
  }

  /** 列表内按钮的事件委托：由 app 在初始化时绑定一次 */
  bindSavedList(): void {
    const list = $('saved-list');
    list.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>('button[data-action]');
      const li = btn?.closest<HTMLElement>('.saved-item[data-id]');
      if (!btn || !li) return;
      const id = li.dataset.id!;
      if (btn.dataset.action === 'export') void this.exportOne(id);
      else if (btn.dataset.action === 'edit') this.loadForEdit(id);
      else if (btn.dataset.action === 'delete') this.confirmDeleteOne(id, btn);
    });
  }

  private findCustom(id: string) {
    return this.deps.customProgressions().find((p) => p.id === id);
  }

  /** 单条导出：只下载/复制选中的那条进行 */
  async exportOne(id: string): Promise<void> {
    const p = this.findCustom(id);
    if (!p) return;
    const list = [p];
    downloadShareFile(`chordtrainer-${p.name.replace(/[\\/:*?"<>|\s]+/g, '_')}.json`, list);
    const code = await encodeShare(list);
    try {
      await navigator.clipboard.writeText(code);
      this.deps.showToast('app.exported-and-copied', progressionName(p));
    } catch {
      this.deps.showToast('app.exported-as-json', progressionName(p));
    }
  }

  /** 删除二次确认：第一次点击把按钮变成「确认删除？」，3 秒内再点才执行 */
  private confirmDeleteOne(id: string, btn: HTMLElement): void {
    if (btn.dataset.armed !== '1') {
      $('saved-list').querySelectorAll<HTMLElement>('.saved-delete.armed').forEach((el) => {
        el.dataset.armed = '0';
        el.classList.remove('armed');
        el.textContent = t('editor.delete');
      });
      btn.dataset.armed = '1';
      btn.classList.add('armed');
      btn.textContent = t('editor.confirm-delete');
      btn.setAttribute('data-tip', t('editor.confirm-delete-hint'));
      const armedAt = btn.dataset.armedAt = String(Date.now());
      window.setTimeout(() => {
        if (btn.dataset.armed === '1' && btn.dataset.armedAt === armedAt) {
          btn.dataset.armed = '0';
          btn.classList.remove('armed');
          btn.textContent = t('editor.delete');
        }
      }, 3000);
      return;
    }
    const p = this.findCustom(id);
    if (!p) return;
    this.deps.removeProgression(id);
    if (this.editingId === id) this.cancelEdit();
    this.deps.persist();
    this.buildLibrarySelect();
    this.renderSavedList();
    this.deps.showToast('app.deleted-custom-progression', progressionName(p));
  }

  async exportLibrary(): Promise<void> {
    const list = this.deps.customProgressions();
    if (list.length === 0) {
      this.deps.showToast('app.custom-progressions-yet-save');
      return;
    }
    downloadShareFile('chordtrainer-library.json', list);
    const code = await encodeShare(list);
    try {
      await navigator.clipboard.writeText(code);
      this.deps.showToast('app.json-downloaded-and-share', list.length);
    } catch {
      this.deps.showToast('app.json-downloaded-progressions', list.length);
    }
  }

  async importLibrary(): Promise<void> {
    const text = ($('share-textarea') as HTMLTextAreaElement).value;
    const resultBox = $('share-result');
    const showResult = (render: () => void) => {
      this.renderShareResult = render;
      render();
      resultBox.classList.remove('hidden');
    };
    if (!text.trim()) {
      showResult(() => { resultBox.textContent = t('editor.paste-a-share-code'); });
      return;
    }
    try {
      const file = await decodeShare(text);
      const { ok, skipped } = validateShare(file);
      if (ok.length > 0) {
        this.deps.addProgressions(ok);
        this.deps.persist();
        this.buildLibrarySelect();
        this.renderSavedList();
      }
      showResult(() => {
        const parts: string[] = [];
        parts.push(t('editor.imported', ok.length));
        if (skipped.length > 0) {
          parts.push(t('editor.skipped', skipped.length, skipped[0].name, skipped[0].reason, skipped.length > 1 ? t('editor.etc') : ''));
        }
        resultBox.textContent = parts.join('，') || t('editor.nothing-to-import');
      });
    } catch (e) {
      showResult(() => {
        resultBox.textContent = t('editor.parse-failed', e instanceof Error ? e.message : t('editor.invalid-format'));
      });
    }
  }

  buildLibrarySelect(): void {
    const sel = $('library-select') as HTMLSelectElement;
    const menu = $('library-select-menu');
    const previous = sel.value;
    sel.innerHTML = '';
    menu.innerHTML = '';
    const cats: Category[] = ['rnb', 'cls', 'pop', 'clx', 'jpp', 'nsx', 'custom'];
    const filter = this.deps.keyFilter();

    const appendGroup = (
      label: string,
      items: Array<{ p: Progression; prefix?: string }>,
      disabledText?: string
    ): void => {
      const group = document.createElement('optgroup');
      group.label = label;
      sel.appendChild(group);

      const heading = document.createElement('div');
      heading.className = 'library-group-label';
      heading.textContent = label;
      menu.appendChild(heading);

      if (disabledText) {
        const opt = document.createElement('option');
        opt.disabled = true;
        opt.textContent = disabledText;
        group.appendChild(opt);
        const disabled = document.createElement('div');
        disabled.className = 'library-option is-disabled';
        disabled.textContent = disabledText;
        menu.appendChild(disabled);
        return;
      }

      for (const { p, prefix } of items) {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = `${prefix ?? ''}${progressionName(p)}`;
        opt.title = `${progressionName(p)} · ${progressionDesc(p)}`;
        group.appendChild(opt);

        const option = document.createElement('button');
        option.type = 'button';
        option.className = 'library-option';
        option.dataset.value = p.id;
        option.setAttribute('role', 'option');
        option.textContent = opt.textContent;
        option.title = opt.title;
        menu.appendChild(option);
      }
    };

    for (const cat of cats) {
      if (cat === 'nsx') {
        // 当代 R&B 究极包：连胜 ≥3 天解锁（解锁真源 = 打卡日期记录，非可篡改布尔）
        const unlocked = this.deps.neoSoulUnlocked();
        const label = unlocked
          ? t('editor.contemporary-r-b-pack')
          : t('editor.contemporary-r-b-pack-2');
        appendGroup(
          label,
          unlocked
            ? NEO_SOUL_PACK
                .filter((x) => matchesKeyFilter(x, filter.tonic, filter.mode))
                .map((p) => ({ p, prefix: '✦ ' }))
            : [],
          unlocked ? undefined : t('editor.complete-a-30-minute')
        );
        continue;
      }
      const items = (cat === 'custom'
        ? this.deps.customProgressions()
        : BUILTIN_PROGRESSIONS.filter((p) => p.category === cat)
      ).filter((p) => matchesKeyFilter(p, filter.tonic, filter.mode));
      if (items.length > 0) appendGroup(t(CATEGORY_KEY[cat]), items.map((p) => ({ p })));
    }
    sel.value = previous || BUILTIN_PROGRESSIONS[0].id;
    // 删除当前进行后 previous 已失效：设置不存在的 value 会被浏览器清空，回退到首项
    if (!sel.value && sel.options.length > 0) sel.value = sel.options[0].value;
    this.updateLibrarySelectTip();
  }

  /** 选择器只显示名称，悬停提示补上完整和弦走向；同步自定义菜单选中态 */
  updateLibrarySelectTip(): void {
    const sel = $('library-select') as HTMLSelectElement;
    const option = sel.selectedOptions[0];
    const label = option?.textContent?.trim() || t('pod.progressions');
    const text = option?.title || label;
    $('library-select-trigger').setAttribute('data-tip', text);
    $('library-select-label').textContent = label;
    $('library-select-menu')
      .querySelectorAll<HTMLElement>('.library-option')
      .forEach((el) => {
        const selected = el.dataset.value === sel.value;
        el.classList.toggle('is-selected', selected);
        el.setAttribute('aria-selected', selected ? 'true' : 'false');
      });
  }
}
