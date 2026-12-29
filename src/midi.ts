/**
 * Web MIDI 自动热插拔管理 + 电脑 QWERTY 键盘降级映射。
 * 消息解析遵循 PRD 3.1：0x90/0x80 NoteOn/NoteOff、0xB0 CC64 延音踏板。
 */
import { t, tr } from './i18n';
import { diag, shortPortId } from './diagLog';

const MIDI_SELECTION_KEY = 'rnb_chord_trainer_v2_midi_selection';

/** auto=跟随最近发声设备；all=始终监听全部；device=锁定单台 */
export type MidiSelectionMode = 'auto' | 'all' | 'device';

export const QWERTY_MAP: Record<string, number> = {
  a: 60, w: 61, s: 62, e: 63, d: 64, // C4 – E4
  f: 65, t: 66, g: 67, y: 68, h: 69, u: 70, j: 71, // F4 – B4
  k: 72, o: 73, l: 74, p: 75, ';': 76, // C5 – E5
};

/** 物理键位映射（KeyboardEvent.code）：不受输入法、CapsLock、Shift、Mac 符号键影响 */
export const QWERTY_CODE_MAP: Record<string, number> = {
  KeyA: 60, KeyW: 61, KeyS: 62, KeyE: 63, KeyD: 64,
  KeyF: 65, KeyT: 66, KeyG: 67, KeyY: 68, KeyH: 69, KeyU: 70, KeyJ: 71,
  KeyK: 72, KeyO: 73, KeyL: 74, KeyP: 75, Semicolon: 76,
};

export interface MidiHandlers {
  /** source 区分硬件 MIDI 与 QWERTY 映射（后者属于用户手势，可激活音频上下文） */
  onNoteOn: (midi: number, velocity: number, source: 'midi' | 'qwerty') => void;
  onNoteOff: (midi: number) => void;
  onPedal: (down: boolean) => void;
  /** deviceName 为 null 时未连接任何设备；supported 表示浏览器是否支持 Web MIDI；
   *  detectedKeys 为适配后的键盘视图（37/49/61/88，无法识别时为 null）；
   *  rawKeyCount 为设备名称解析出的原始物理键数（用于非标设备提示） */
  onDeviceChange: (
    deviceName: string | null,
    supported: boolean,
    detectedKeys: number | null,
    rawKeyCount: number | null
  ) => void;
  /** 输入设备清单、当前监听目标与选择模式（activeId = null 表示当前未锁定设备） */
  onDevicesChange: (devices: MidiPortInfo[], activeId: string | null, mode: MidiSelectionMode) => void;
  /** 端口反复打不开（重试耗尽）时上报一次，用于给用户可见的反馈而不是静默失效 */
  onPortError?: (name: string, message: string) => void;
}

/** 输入端口快照（设备选择菜单数据源） */
export interface MidiPortInfo {
  id: string;
  name: string;
  connected: boolean;
}

/** 常见 MIDI 键盘物理键数 */
const KNOWN_KEY_COUNTS = [25, 32, 37, 44, 49, 61, 64, 66, 73, 76, 88];

/**
 * 从设备名称解析原始物理键数（如 "Arturia KeyLab 61"、"Roland RD-88"、"Keystation 61es"）。
 * 仅接受已知键数词法，避免把型号编号（如 MPK249）误判为键数。
 */
export function detectRawKeyCount(name: string): number | null {
  const lowered = name.toLowerCase();
  for (const n of KNOWN_KEY_COUNTS) {
    // 匹配独立数字或连字符形式（"RD-88"、"61 keys"、"88键"）
    const re = new RegExp(`(^|[^\\d])(${n})([^\\d]|$)`);
    if (re.test(lowered)) return n;
  }
  return null;
}

/** 原始键数 → 适配键盘视图（≤44 归入 37，45–52 归入 49，53–68 归入 61，更大归入 88） */
export function detectKeyCount(name: string): number | null {
  const raw = detectRawKeyCount(name);
  if (raw === null) return null;
  return raw <= 44 ? 37 : raw <= 52 ? 49 : raw <= 68 ? 61 : 88;
}

export class MidiManager {
  private handlers: MidiHandlers;
  private heldQwerty = new Map<string, number>();
  /** MIDI 输入按键去重：同一物理按键（USB + 蓝牙双通道同时在线）会经多个端口各送达一次 */
  private heldMidi = new Set<number>();
  /** 每个端口实际按住的音高：切换/热插拔时可定向补发 release，避免丢 NoteOff 造成无限延音 */
  private heldByPort = new Map<string, Set<number>>();
  /** 同音高最近一次 NoteOn 的时间戳：用于屏蔽多端口镜像消息在极短时间内造成的二次触发 */
  private lastNoteOnAt = new Map<number, number>();
  /** 每个端口的延音踏板状态：跨设备切换后旧端口的踏板释放仍可正常收尾 */
  private pedalByPort = new Map<string, boolean>();
  private lastPedalDown = false;
  /** 端口名快照：同名端口视为同一物理设备，允许跨端口补发 NoteOff */
  private portNames = new Map<string, string>();

  constructor(handlers: MidiHandlers) {
    this.handlers = handlers;
    this.restoreSelection();
  }

  async init(): Promise<void> {
    const nav = navigator as unknown as {
      requestMIDIAccess?: (opts?: { sysex: boolean }) => Promise<any>;
    };
    if (!nav.requestMIDIAccess) {
      diag('init: 无 requestMIDIAccess');
      this.handlers.onDeviceChange(null, false, null, null);
      this.handlers.onDevicesChange([], null, this.selectionMode);
      return;
    }
    // 拿不到 access 要重试几次再认输：壳层 polyfill 的 requestMIDIAccess 要等第一次
    // stateChange 才 resolve，启动瞬间偶发抽不到不该直接判成"不支持 Web MIDI"。
    let access: any = null;
    for (let attempt = 0; attempt < 4 && !access; attempt += 1) {
      try {
        access = await nav.requestMIDIAccess({ sysex: false });
      } catch (e) {
        diag(`init 第 ${attempt + 1} 次失败: ${String(e)}`);
        if (attempt < 3) await new Promise((r) => window.setTimeout(r, 800));
      }
    }
    if (!access) {
      diag('init: 放弃');
      this.handlers.onDeviceChange(null, false, null, null);
      this.handlers.onDevicesChange([], null, this.selectionMode);
      return;
    }
    this.access = access;
    access.onstatechange = (ev: any) => {
      diag(`access statechange port=${shortPortId(ev?.port?.id)} st=${ev?.port?.state ?? '?'}`);
      this.bindInputs();
    };
    // 诊断：确认跑的是插件 polyfill 还是 WebView2 原生实现，并落一次完整端口表
    diag(`impl: ${String(nav.requestMIDIAccess).slice(0, 60)}`);
    const dump: string[] = [];
    access.inputs?.forEach((p: any) => {
      dump.push(`id=${p.id} name=${p.name} state=${p.state} conn=${p.connection}`);
    });
    diag(`inputs: ${dump.join(' || ') || '(空)'}`);
    diag(`init: access ok (先于首轮 bind 的端口数=${access.inputs?.size ?? '?'})`);
    this.bindInputs();
    this.startReconcile();
  }

  private access: any = null;
  /** 当前实际监听的端口 id；null = 监听全部 */
  private activeId: string | null = null;
  /** 选择模式：auto=跟随最近弹奏的设备，all=始终监听全部，device=锁定某台 */
  private selectionMode: MidiSelectionMode = 'auto';
  /** 最近活跃 / 用户锁定的设备 id，自动模式下作为默认优先项 */
  private preferredId: string | null = null;

  private restoreSelection(): void {
    try {
      const raw = localStorage.getItem(MIDI_SELECTION_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { mode?: string; deviceId?: string };
      const deviceId = typeof parsed.deviceId === 'string' ? parsed.deviceId : null;
      if (parsed.mode === 'all') {
        this.selectionMode = 'all';
      } else if (parsed.mode === 'device' && deviceId) {
        this.selectionMode = 'device';
        this.preferredId = deviceId;
        this.activeId = deviceId;
      } else {
        this.selectionMode = 'auto';
        this.preferredId = deviceId;
      }
    } catch {
      this.selectionMode = 'auto';
      this.preferredId = null;
    }
  }

  private persistSelection(): void {
    try {
      localStorage.setItem(
        MIDI_SELECTION_KEY,
        JSON.stringify({ mode: this.selectionMode, deviceId: this.preferredId }),
      );
    } catch {
      // 隐私模式下 localStorage 不可用时忽略，仍按内存选择运行
    }
  }

  /** 恢复自动模式：优先连接上次活跃设备，未接入时监听全部直到某台设备发声 */
  selectAuto(): void {
    const previous = this.activeId;
    this.selectionMode = 'auto';
    this.activeId = this.preferredId && this.isConnected(this.preferredId) ? this.preferredId : null;
    this.preferredId = this.activeId ?? this.preferredId;
    // 切换监听目标后，旧目标上仍按住的音无法再等到 NoteOff，直接定向释放
    if (previous && previous !== this.activeId) this.releasePortNotes(previous);
    this.persistSelection();
    this.bindInputs();
  }

  /** 显式监听全部设备（不会被活跃设备自动抢占） */
  selectAll(): void {
    this.selectionMode = 'all';
    this.preferredId = null;
    this.activeId = null;
    this.persistSelection();
    this.bindInputs();
  }

  /** 锁定某台设备；兼容旧调用：id 为 null 等价于“全部设备” */
  selectDevice(id: string | null): void {
    if (id === null) {
      this.selectAll();
      return;
    }
    const previous = this.activeId;
    this.selectionMode = 'device';
    this.preferredId = id;
    this.activeId = id;
    // 锁定后其它端口不再接收消息，其残响必须在这里收尾
    if (previous && previous !== id) this.releasePortNotes(previous);
    this.persistSelection();
    this.bindInputs();
  }

  /** 释放某端口按住的所有音：先补发 NoteOff，再清理端口级按键状态 */
  private releasePortNotes(portId: string): boolean {
    const notes = this.heldByPort.get(portId);
    if (!notes || notes.size === 0) return false;
    for (const note of [...notes]) {
      this.heldMidi.delete(note);
      this.handlers.onNoteOff(note);
    }
    notes.clear();
    return true;
  }

  private holdNoteAtPort(portId: string, note: number): void {
    let notes = this.heldByPort.get(portId);
    if (!notes) {
      notes = new Set();
      this.heldByPort.set(portId, notes);
    }
    notes.add(note);
  }

  private releaseNoteAtPort(portId: string, note: number): boolean {
    const notes = this.heldByPort.get(portId);
    if (!notes?.delete(note)) return false;
    this.heldMidi.delete(note);
    return true;
  }

  private findNoteOwner(note: number): string | null {
    for (const [portId, notes] of this.heldByPort) {
      if (notes.has(note)) return portId;
    }
    return null;
  }

  /** 同名端口视为同一物理设备（USB + 蓝牙双通道），允许跨端口补发释放 */
  private sameDevice(a: string | null | undefined, b: string | null | undefined): boolean {
    if (!a || !b) return false;
    const nameA = this.portNames.get(a);
    const nameB = this.portNames.get(b);
    return !!nameA && nameA === nameB;
  }

  private setPortPedal(portId: string, down: boolean): void {
    this.pedalByPort.set(portId, down);
    this.recomputePedal();
  }

  /** 任一端口踩踏板即全局延音；全部松开时才通知上层释放 sustained */
  private recomputePedal(): void {
    const down = [...this.pedalByPort.values()].some(Boolean);
    if (down === this.lastPedalDown) return;
    this.lastPedalDown = down;
    this.handlers.onPedal(down);
  }

  private isConnected(id: string): boolean {
    if (!this.access) return false;
    let found = false;
    this.access.inputs.forEach((port: any) => {
      if (port.type === 'input' && String(port.id) === id && port.state === 'connected') found = true;
    });
    return found;
  }

  /** 当前选择模式下该端口是否应当监听（auto / 全部 / 锁定项） */
  private isSelectable(portId: string): boolean {
    return this.selectionMode === 'auto' || this.activeId === null || portId === this.activeId;
  }

  /** 打开尝试计数：超过 3 次才上报，避免一次瞬时失败就打扰用户 */
  private openRetry = new Map<string, number>();
  private reconcileTimer: number | null = null;

  /**
   * 打开输入端口，失败按 200/500/1200ms 退避重试，三次耗尽才上报。
   *
   * 这里不能沿用"失败就算了"的写法：`bindInputs()` 只在 statechange 时被调用，
   * 而 polyfill 只对"端口集合变化"派发该事件。首次 open 一旦失败，connection 停在
   * `closed` 且不再派发事件，就再也没有重试机会——表现是下拉能选、选完彻底没反应。
   */
  private openPort(port: any, portId: string): void {
    let pending: any;
    try {
      pending = port.open?.();
    } catch (e) {
      this.onOpenFailure(port, portId, e);
      return;
    }
    if (!pending || typeof pending.then !== 'function') {
      // open 不可用时依赖浏览器隐式打开
      diag(`open 无返回 ${shortPortId(portId)}`);
      return;
    }
    pending.then(
      () => {
        this.openRetry.delete(portId);
        diag(`open OK  ${shortPortId(portId)} connection=${port.connection}`);
      },
      (e: unknown) => this.onOpenFailure(port, portId, e),
    );
  }

  private onOpenFailure(port: any, portId: string, err: unknown): void {
    const tries = (this.openRetry.get(portId) ?? 0) + 1;
    this.openRetry.set(portId, tries);
    diag(`open 失败 ${shortPortId(portId)} 第 ${tries} 次: ${String(err)}`);
    if (tries > 3) {
      const name = this.portNames.get(portId) ?? portId;
      this.handlers.onPortError?.(name, String(err));
      return;
    }
    const delay = [200, 500, 1200][tries - 1] ?? 1200;
    window.setTimeout(() => {
      if (!this.access) return;
      const current: any = this.access.inputs.get?.(portId) ?? port;
      if (current.state !== 'connected') return;
      this.openPort(current, portId);
    }, delay);
  }

  /**
   * 兜底巡检：每 2s 把"应当监听、已连接、但没打开"的端口再拉一次。
   * 供电不足、系统枚举延迟、先前的瞬时失败都靠它自愈，不要求用户重新选一次。
   */
  private startReconcile(): void {
    if (this.reconcileTimer !== null) return;
    this.reconcileTimer = window.setInterval(() => {
      if (!this.access) return;
      this.access.inputs.forEach((port: any) => {
        const portId = String(port.id);
        if (port.state !== 'connected') return;
        if (!this.isSelectable(portId)) return;
        if (port.connection === 'open' || port.connection === 'pending') return;
        this.openPort(port, portId);
      });
    }, 2000);
  }

  private bindInputs(): void {
    if (!this.access) return;
    const ports: MidiPortInfo[] = [];
    this.access.inputs.forEach((port: any) => {
      if (port.type !== 'input') return;
      const id = String(port.id);
      const name = port.name ?? t('pod.midi-device');
      ports.push({ id, name, connected: port.state === 'connected' });
      this.portNames.set(id, name);
    });
    const connectedIds = new Set(ports.filter((p) => p.connected).map((p) => p.id));

    // 已断开端口：先补发 NoteOff 收尾残响，再清理端口级按键/踏板状态
    for (const [id, notes] of [...this.heldByPort]) {
      if (connectedIds.has(id)) continue;
      for (const note of [...notes]) {
        this.heldMidi.delete(note);
        this.handlers.onNoteOff(note);
      }
      this.heldByPort.delete(id);
      this.pedalByPort.delete(id);
      this.portNames.delete(id);
    }
    this.recomputePedal();

    // 按选择模式解析实际监听目标；锁定设备拔出时回到自动模式，让活跃设备接管
    if (this.selectionMode === 'auto') {
      this.activeId = this.preferredId && connectedIds.has(this.preferredId) ? this.preferredId : null;
    } else if (this.selectionMode === 'all') {
      this.activeId = null;
    } else if (!this.preferredId || !connectedIds.has(this.preferredId)) {
      this.selectionMode = 'auto';
      this.preferredId = null;
      this.activeId = null;
      this.persistSelection();
    } else {
      this.activeId = this.preferredId;
    }

    // 锁定模式下其它端口不再接收消息；这里再兜底释放其残响
    if (this.selectionMode === 'device' && this.activeId) {
      for (const [id] of [...this.heldByPort]) {
        if (id !== this.activeId) this.releasePortNotes(id);
      }
    }

    let connectedName: string | null = null;
    const boundNames = new Set<string>();
    this.access.inputs.forEach((port: any) => {
      if (port.type !== 'input') return;
      const portId = String(port.id);
      const isConnected = port.state === 'connected';
      // 自动模式保留所有端口的监听：只有实际弹奏的设备才会被提升为判定目标，
      // 这样换一台琴弹时才能被发现；消息过滤在 handleMessage 中按 activeId 完成
      const selectable = this.selectionMode === 'auto' || this.activeId === null || portId === this.activeId;
      if (isConnected) {
        // 键位识别以实际监听目标为准：自动/锁定取当前设备，全部模式取首台
        if (connectedName === null && (this.activeId === null || portId === this.activeId)) {
          connectedName = port.name ?? 'MIDI 设备';
        }
        if (!selectable) {
          port.onmidimessage = null;
          return;
        }
        // 端口按名去重：同一设备可能同时以 USB 与蓝牙两个端口枚举（同名），
        // 全部绑定会导致每个按键收到两条重复消息，破坏顺序判定与 UI 状态
        if (port.name && boundNames.has(port.name)) return;
        if (port.name) boundNames.add(port.name);
        // 显式打开输入端口：部分平台（尤其蓝牙 BLE 桥接）不会隐式打开端口，
        // 仅绑定 onmidimessage 会出现"已连接但收不到任何消息"的情况
        this.openPort(port, portId);
        port.onmidimessage = (event: any) => this.handleMessage(event.data as Uint8Array, portId);
        // 端口级 statechange：polyfill 在连接状态变化时也会单独派发，
        // 光靠 access 级事件会漏掉"端口仍在、只是没打开"这种情形
        if (!port.__cfStateHooked) {
          port.__cfStateHooked = true;
          port.onstatechange = () => {
            if (port.state !== 'connected') return;
            if (!this.isSelectable(portId)) return;
            if (port.connection === 'open' || port.connection === 'pending') return;
            this.openPort(port, portId);
          };
        }
        port.onmidimessage = (event: any) => this.handleMessage(event.data as Uint8Array, portId);
      } else {
        port.onmidimessage = null;
      }
    });
    const detectedKeys = connectedName ? detectKeyCount(connectedName) : null;
    const rawKeyCount = connectedName ? detectRawKeyCount(connectedName) : null;
    diag(
      `bind: mode=${this.selectionMode} active=${shortPortId(this.activeId)} ` +
        `preferred=${shortPortId(this.preferredId)} 名称=${connectedName ?? '(无)'} | ` +
        ports.map((p) => `${shortPortId(p.id)}=${p.connected ? 'on' : 'off'}`).join(' ') +
        ` | bound=${[...boundNames].length}`,
    );
    this.handlers.onDevicesChange(ports, this.activeId, this.selectionMode);
    this.handlers.onDeviceChange(connectedName, true, detectedKeys, rawKeyCount);
  }

  /** 自动模式下切换到最近发声端口：旧端口按住的音先定向补发 release */
  private followActivePort(portId: string): void {
    if (this.selectionMode !== 'auto' || this.activeId === portId) return;
    const previous = this.activeId;
    this.activeId = portId;
    this.preferredId = portId;
    this.persistSelection();
    if (previous) this.releasePortNotes(previous);
    this.lastNoteOnAt.clear();
    // 当前消息仍在派发中，延迟重绑避免中途摘掉正在执行的 onmidimessage
    queueMicrotask(() => this.bindInputs());
  }

  private handleMessage(data: Uint8Array, portId: string | null = null): void {
    if (!data || data.length < 2) return; // 异常短消息（部分蓝牙桥接会产生碎片包）
    diag(`msg port=${shortPortId(portId)} data=${[...data].join(',')}`);
    const status = data[0] & 0xf0;
    const isNoteOn = status === 0x90 && data[2] > 0;
    const isNoteOff = status === 0x80 || (status === 0x90 && data[2] === 0);
    const isPedal = status === 0xb0 && data[1] === 64;

    // 自动模式：新设备的 NoteOn 触发接管；旧设备的 NoteOff/CC 仍允许收尾，
    // 只有其它控制消息才忽略，避免松键/松踏板事件被丢弃造成无限延音
    if (this.selectionMode === 'auto' && portId && this.activeId !== portId) {
      if (!isNoteOn && !isNoteOff && !isPedal) return;
      if (isNoteOn) {
        diag(`auto 接管: ${shortPortId(this.activeId)} → ${shortPortId(portId)}`);
        this.followActivePort(portId);
      }
    }

    if (isNoteOn) {
      // 按键去重：设备同时通过 USB 与蓝牙接入时，同一按键会从两个端口各到达一次
      if (this.heldMidi.has(data[1])) return;
      // Windows 下主端口与 DAW/DIN 副端口会镜像同一按键；监听全部设备时，
      // 副端口的 NoteOn 可能紧随 NoteOff 到达，heldMidi 已清空而无法拦截。
      // 以 8ms 极短窗口按音高二次过滤：只按已接受的真实触发计时，避免镜像 flood 延长窗口。
      const now = performance.now();
      if (now - (this.lastNoteOnAt.get(data[1]) ?? -Infinity) < 8) return;
      this.lastNoteOnAt.set(data[1], now);
      this.heldMidi.add(data[1]);
      if (portId) this.holdNoteAtPort(portId, data[1]);
      this.handlers.onNoteOn(data[1], data[2], 'midi');
    } else if (isNoteOff) {
      // 优先由发出 NoteOn 的端口释放；找不到时再按全局音高兜底，
      // 兼容同一物理设备把 NoteOn/NoteOff 路由到不同端口的情况
      if (portId && this.releaseNoteAtPort(portId, data[1])) {
        this.handlers.onNoteOff(data[1]);
        return;
      }
      const owner = this.findNoteOwner(data[1]);
      if (owner && (portId === null || this.sameDevice(portId, owner))) {
        this.releaseNoteAtPort(owner, data[1]);
        this.handlers.onNoteOff(data[1]);
        return;
      }
      if (this.heldMidi.delete(data[1])) this.handlers.onNoteOff(data[1]);
    } else if (isPedal) {
      if (portId) this.setPortPedal(portId, data[2] >= 64);
      else this.handlers.onPedal(data[2] >= 64);
    }
  }

  /** QWERTY 键盘降级映射（含防重复触发） */
  attachQwerty(target: Window): void {
    // 以物理键位 code 为准：macOS 中文输入法、CapsLock、Shift+键 都不会改变物理键位；
    // 仅在极老的浏览器没有 code 时退回 e.key。
    const resolveKey = (e: KeyboardEvent): { id: string; midi: number } | null => {
      const byCode = e.code ? QWERTY_CODE_MAP[e.code] : undefined;
      if (byCode !== undefined) return { id: e.code, midi: byCode };
      const key = e.key.toLowerCase();
      const byKey = QWERTY_MAP[key];
      return byKey !== undefined ? { id: key, midi: byKey } : null;
    };
    target.addEventListener('keydown', (e) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      const hit = resolveKey(e);
      if (!hit || this.heldQwerty.has(hit.id)) return;
      this.heldQwerty.set(hit.id, hit.midi);
      // 电脑键盘没有触后与力度位置：用 100~127 的轻微抖动模拟人手力度差异，
      // 按住 Shift 时固定最强力度（ff），方便试听重击音色
      const velocity = e.shiftKey ? 127 : 100 + Math.round(Math.random() * 27);
      this.handlers.onNoteOn(hit.midi, velocity, 'qwerty');
    });
    target.addEventListener('keyup', (e) => {
      const hit = resolveKey(e);
      if (hit && this.heldQwerty.delete(hit.id)) {
        this.handlers.onNoteOff(hit.midi);
      }
    });
    target.addEventListener('blur', () => {
      this.releaseQwertyKeys();
    });
  }

  private releaseQwertyKeys(): void {
    if (this.heldQwerty.size === 0) return;
    const held = [...this.heldQwerty.values()];
    this.heldQwerty.clear();
    for (const midi of held) this.handlers.onNoteOff(midi);
  }
}
