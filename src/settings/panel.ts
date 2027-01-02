/**
 * 配置面板渲染器：按 schema 生成 DOM、绑定事件、反向同步状态。
 *
 * 面板不关心业务语义——所有读写与副作用都通过 SettingsHost 接口回调到 Trainer；
 * 所有文案走 i18n（面板是运行时生成的 DOM，必须用 setI18nText / setI18nAttr 记录原文 key，
 * 否则切换语言时不会被重译）。
 */
import { setI18nAttr, setI18nText, t, tr } from '../i18n';
import { SETTING_GROUPS, SETTINGS, type SettingDef, type SettingGroupId, type SettingsHost } from './schema';

export interface SettingsPanel {
  /** 全量同步（语言切换、外部改状态后调用） */
  syncAll(): void;
  /** 同步单项 */
  syncItem(id: string): void;
}

export interface MountOptions {
  /** 只挂载这些分组（默认全部） */
  groups?: SettingGroupId[];
  /** 跳过这些分组（已搬到主界面的分组不再重复出现在配置面板里） */
  exclude?: SettingGroupId[];
  /** 扁平模式：不套分组标题与分隔线，字段直接排进 root，供主界面内联使用 */
  flat?: boolean;
}

interface FieldRefs {
  def: SettingDef;
  /** 控件根（seg 组 / switch / stepper / slider / select） */
  el: HTMLElement;
  /** switch 的档位文本 */
  text?: HTMLElement;
  /** stepper / range 的数值显示 */
  output?: HTMLElement;
  /** range 的滑块 */
  input?: HTMLInputElement;
  /** select 元素 */
  select?: HTMLSelectElement;
  /** seg 按钮组 */
  seg?: HTMLElement;
  /** 语言按钮组 */
  localeGroup?: HTMLElement;
}

function setText(el: HTMLElement, source: string): void {
  setI18nText(el, source);
}

function commit(def: SettingDef, host: SettingsHost, value: string | number | boolean): void {
  def.write(host, value);
  def.apply?.(host, value);
  host.persist();
}

function buildControl(def: SettingDef, host: SettingsHost, refs: FieldRefs): HTMLElement {
  switch (def.kind) {
    case 'seg': {
      const group = document.createElement('div');
      group.className = def.controlClass ? `seg-group ${def.controlClass}` : 'seg-group';
      group.id = def.id;
      for (const opt of def.options ?? []) {
        const b = document.createElement('button');
        b.className = 'btn small seg';
        b.dataset.value = opt.value;
        setText(b, opt.label);
        if (opt.tip) setI18nAttr(b, 'data-tip', opt.tip);
        b.addEventListener('click', () => {
          if (b.disabled) return;
          commit(def, host, opt.value);
          syncSeg(refs, def, host);
        });
        group.appendChild(b);
      }
      refs.seg = group;
      return group;
    }
    case 'switch': {
      const btn = document.createElement('button');
      btn.className = 'switch';
      btn.id = def.id;
      btn.type = 'button';
      btn.setAttribute('role', 'switch');
      const track = document.createElement('span');
      track.className = 'switch-track';
      const thumb = document.createElement('span');
      thumb.className = 'switch-thumb';
      track.appendChild(thumb);
      const text = document.createElement('span');
      text.className = 'switch-text';
      btn.append(track, text);
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        const next = !Boolean(def.read(host));
        commit(def, host, next);
        syncSwitch(refs, def, host);
      });
      refs.text = text;
      return btn;
    }
    case 'stepper': {
      const box = document.createElement('div');
      box.className = 'shift-box';
      box.id = def.id;
      const minus = document.createElement('button');
      minus.className = 'btn tiny ghost';
      minus.type = 'button';
      minus.textContent = '−';
      minus.setAttribute('aria-label', t('settings.decrease'));
      const value = document.createElement('span');
      value.className = 'shift-value';
      const plus = document.createElement('button');
      plus.className = 'btn tiny ghost';
      plus.type = 'button';
      plus.textContent = '＋';
      plus.setAttribute('aria-label', t('settings.increase'));
      const step = def.step ?? 1;
      const bump = (dir: number) => {
        const next = Math.min(
          def.max ?? 100,
          Math.max(def.min ?? 0, Number(def.read(host)) + dir * step)
        );
        commit(def, host, next);
        syncStepper(refs, def, next);
      };
      minus.addEventListener('click', () => bump(-1));
      plus.addEventListener('click', () => bump(1));
      box.append(minus, value, plus);
      refs.output = value;
      return box;
    }
    case 'range': {
      const wrap = document.createElement('div');
      wrap.className = 'slider-field';
      wrap.id = def.id;
      const input = document.createElement('input');
      input.type = 'range';
      input.min = String(def.min ?? 0);
      input.max = String(def.max ?? 100);
      input.step = String(def.step ?? 1);
      const out = document.createElement('output');
      input.addEventListener('input', () => {
        const v = Number(input.value);
        commit(def, host, v);
        syncRange(refs, def, v);
      });
      wrap.append(input, out);
      refs.input = input;
      refs.output = out;
      return wrap;
    }
    case 'select': {
      const sel = document.createElement('select');
      sel.className = 'select';
      sel.id = def.id;
      for (const opt of def.options ?? []) {
        const o = document.createElement('option');
        o.value = opt.value;
        setText(o, opt.label);
        sel.appendChild(o);
      }
      sel.addEventListener('change', () => {
        commit(def, host, sel.value);
        syncSelect(refs, def, sel.value);
      });
      refs.select = sel;
      return sel;
    }
    case 'locale': {
      // 语言包已内置为组件（chs / en / fr / jp），配置里只保留一键切换；
      // 导入 / 导出模板的入口会随语言包增多把按钮挤到下一行，已移除（解析与持久化接口仍保留在 i18n.ts）
      const wrap = document.createElement('div');
      wrap.className = 'locale-actions';
      const group = document.createElement('div');
      group.className = 'seg-group locale-group seg-compact';
      group.id = 'locale-group';
      wrap.append(group);
      refs.localeGroup = group;
      return wrap;
    }
    case 'action': {
      const btn = document.createElement('button');
      btn.className = 'btn small ghost';
      btn.id = def.id;
      btn.type = 'button';
      setText(btn, def.actionText ?? def.label);
      btn.addEventListener('click', () => host.openOnboarding());
      return btn;
    }
    default:
      return document.createElement('div');
  }
}

function syncSeg(refs: FieldRefs, def: SettingDef, host: SettingsHost): void {
  const seg = refs.seg;
  if (!seg) return;
  const value = def.read(host);
  const disabled = Boolean(def.disabled?.(host));
  seg.classList.toggle('disabled', disabled);
  if (disabled) setI18nAttr(seg, 'data-tip', def.disabledTip ?? 'app.lenient-forced');
  else if (def.tip) setI18nAttr(seg, 'data-tip', def.tip);
  else seg.removeAttribute('data-tip');
  seg.querySelectorAll<HTMLButtonElement>('button[data-value]').forEach((b) => {
    const opt = def.options?.find((o) => o.value === b.dataset.value);
    const optDisabled = !disabled && Boolean(opt?.disabled?.(host));
    b.classList.toggle('active', b.dataset.value === String(value));
    b.disabled = disabled || optDisabled;
    if (optDisabled) setI18nAttr(b, 'data-tip', opt?.disabledTip ?? opt?.tip ?? 'app.lenient-forced');
    else if (opt?.tip) setI18nAttr(b, 'data-tip', opt.tip);
    else b.removeAttribute('data-tip');
  });
}

function syncSwitch(refs: FieldRefs, def: SettingDef, host: SettingsHost): void {
  const btn = refs.el as HTMLButtonElement;
  const value = Boolean(def.read(host));
  btn.classList.toggle('on', value);
  btn.setAttribute('aria-checked', value ? 'true' : 'false');
  btn.disabled = Boolean(def.disabled?.(host));
  if (refs.text) {
    const key = def.valueLabel ? def.valueLabel(value, host) : value ? 'app.text' : 'pod.off';
    setText(refs.text, key);
  }
}

function syncStepper(refs: FieldRefs, def: SettingDef, value: number): void {
  if (refs.output) refs.output.textContent = def.format ? def.format(value) : String(value);
}

function syncRange(refs: FieldRefs, def: SettingDef, value: number): void {
  if (refs.input) refs.input.value = String(value);
  if (refs.output) refs.output.textContent = def.format ? def.format(value) : String(value);
}

function syncSelect(refs: FieldRefs, def: SettingDef, value: string | number | boolean): void {
  if (refs.select) refs.select.value = String(value);
}

function syncLocale(refs: FieldRefs, def: SettingDef, host: SettingsHost): void {
  const group = refs.localeGroup;
  if (!group) return;
  group.replaceChildren();
  for (const meta of host.listLocales()) {
    const b = document.createElement('button');
    b.className = 'btn small seg';
    b.dataset.locale = meta.code;
    b.textContent = meta.name; // 语言名取自语言包自身字段，不翻译
    setI18nAttr(b, 'data-tip', meta.code);
    b.classList.toggle('active', meta.code === host.state.locale);
    b.addEventListener('click', () => {
      if (meta.code === host.state.locale) return;
      commit(def, host, meta.code);
      syncLocale(refs, def, host);
    });
    group.appendChild(b);
  }
}

/**
 * 挂载配置面板：按 schema 生成分组结构，并接管全部绑定与同步。
 */
export function mountSettingsPanel(
  root: HTMLElement,
  host: SettingsHost,
  opts: MountOptions = {}
): SettingsPanel {
  const fields = new Map<string, FieldRefs>();

  root.replaceChildren();
  for (const group of SETTING_GROUPS) {
    if (opts.groups && !opts.groups.includes(group.id)) continue;
    if (opts.exclude?.includes(group.id)) continue;
    const items = SETTINGS.filter((d) => d.group === group.id);
    if (!items.length) continue;
    const grid = document.createElement('div');
    grid.className = 'kb-pop-grid';
    for (const def of items) {
      const field = document.createElement('div');
      field.className = def.wide ? 'kb-pop-field kb-pop-field--wide' : 'kb-pop-field';
      const label = document.createElement('label');
      label.className = 'kb-pop-label';
      setText(label, def.label);
      if (def.tip) setI18nAttr(label, 'data-tip', def.tip);
      const refs: FieldRefs = { def, el: document.createElement('div') };
      const control = buildControl(def, host, refs);
      refs.el = control;
      fields.set(def.id, refs);
      field.append(label, control);
      grid.appendChild(field);
    }
    if (opts.flat) {
      grid.classList.add('kb-pop-grid--inline');
      root.appendChild(grid);
    } else {
      const section = document.createElement('section');
      section.className = 'kb-pop-group';
      section.dataset.group = group.id;
      const title = document.createElement('h3');
      title.className = 'kb-pop-group-title';
      setText(title, group.title);
      section.appendChild(title);
      section.appendChild(grid);
      root.appendChild(section);
    }
  }

  const syncOne = (refs: FieldRefs): void => {
    const def = refs.def;
    switch (def.kind) {
      case 'seg':
        syncSeg(refs, def, host);
        break;
      case 'switch':
        syncSwitch(refs, def, host);
        break;
      case 'stepper':
        syncStepper(refs, def, Number(def.read(host)));
        break;
      case 'range':
        syncRange(refs, def, Number(def.read(host)));
        break;
      case 'select':
        syncSelect(refs, def, def.read(host));
        break;
      case 'locale':
        syncLocale(refs, def, host);
        break;
      default:
        break;
    }
  };

  const panel: SettingsPanel = {
    syncAll: () => {
      fields.forEach(syncOne);
    },
    syncItem: (id: string) => {
      const refs = fields.get(id);
      if (refs) syncOne(refs);
    },
  };

  panel.syncAll();
  return panel;
}
