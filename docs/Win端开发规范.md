# Windows 端开发规范

> 这份文档管的是**桌面壳 + 原生层**的开发节奏，不管和弦数据和用户文案。
> 桌面壳只有一套：Tauri 2 + Rust，位于 `src-tauri/`。Electron 壳已于 2026-12-13 移除，不再有第二套。
>
> **通用开发 / 编译 / 验证规范统一见 [开发编译规范.md](开发编译规范.md)**（含每次改代码必走清单、版本号同步、红线）；本文件只保留 Windows 桌面壳的技术事实、分阶段计划、窗口状态实现与踩坑清单，两者冲突时以《开发编译规范》为准。

---

## 第一条：先把技术事实摆正（别照着幻觉做计划）

2026-12-13 查证，逐条结论：

### 1. `tauri-plugin-midi` 真实存在，但不是 Tauri 官方插件

- 仓库：`github.com/specta-rs/tauri-plugin-midi`，第三方，MIT。
- 机制：Rust 侧用 `midir` 读原生 MIDI，启动时通过 `js_init_script` 注入 polyfill，在 WebView 里定义 `navigator.requestMIDIAccess`（含 SysEx 输出）。
- 接入条件：Tauri 配置 `withGlobalTauri: true`（**当前原型已开启**），capabilities 加 `midi:default`。
- 近况：0.2.x 已支持同源 iframe 中的 Web MIDI（旧版 issue #7 已修）。

**结论：方案本身成立，但 Windows 上不是必需品**——WebView2 是 Chromium 内核，原生就支持 Web MIDI，且权限首次确认后持续放行（2026-12-13 用户实测，与普通浏览器一致）。插件真正的价值只剩两点：MIDI **输出**更稳（有社区报告 Chromium 的 MIDI 输出会触发渲染进程崩溃）、以及为将来 macOS 留后路。Windows 端先跑原生栈，输出出问题再上插件。

### 2. "用 cpal 走 WASAPI 独占模式"是错的

- cpal **只实现 WASAPI 共享模式**（upstream issue #1173 / #1343，独占与 RAW 至今未支持）。
- 要独占必须绕过 cpal，直接用 `wasapi-rs` 调 `AUDCLNT_SHAREMODE_EXCLUSIVE`（事件驱动缓冲）。
- 共享模式典型延迟约 200ms，独占约 30ms，但独占会独占声卡、需要重新协商采样率/声道，失败要能回退共享。

**结论：写计划时不要把"cpal 独占"当成现成能力**。如果将来真做原生音频，路线是「cpal 共享模式先跑通 → wasapi-rs 独占作为可选后端 + 失败回退」。

### 3. `handleNoteOn` / `handleNoteOff` 基本不用改

前端 MIDI 层依赖的只有三个标准契约，集中在 `src/midi.ts`：

- `navigator.requestMIDIAccess({ sysex: false })`（`:97`）
- `access.onstatechange` + `port.state` / `port.name` / `port.id`（`:99`、`:300`）
- `port.onmidimessage = (e) => handleMessage(e.data as Uint8Array, portId)`（`:323`）

`polyfill` 三个都覆盖。`src/app.ts:1675` / `:1787` 的 `handleNoteOn/Off` 收的是 `(midi, velocity, source)` 语义值，**根本不知道事件来自浏览器还是 polyfill**，所以不用动。

真正的适配面在 `MidiManager` 这一层，不在业务回调。这比"可能不需要大改"还要乐观：**只要 polyfill 契约对，前端改 0 行**。

### 4. 音频迁移到 Rust 是远期目标，不是原型范围

`src/audio.ts:906-927` 的实时按键已经走 `ctx.currentTime + 0.004`（原生时钟、4ms 前瞻），Tone 的 100ms lookAhead 早已绕开。整条链是 `VelocityLayeredSampler`（5 层共享 AudioBuffer）→ Panner → Distortion → Filter → Chorus → Compressor → Limiter，还有欢迎曲用 `Tone.getTransport()` 排程。

把这些搬到 Rust 实时线程 = 重写整个 audio.ts，属于 Phase 4，不要在原型阶段碰。

---

## 第二条：单一代码库，别再复制产物

前端只有一份，桌面壳只有一层：

```
src/ ──npm run build──> dist/ ──编译期嵌入──> src-tauri（cargo build --release）
```

- 根 `package.json` 的源码（`src/`、`index.html`、`docs.html`）是唯一真相。
- Tauri 壳：`src-tauri/tauri.conf.json` 的 `frontendDist` 指 `../dist`，`cargo build` 时把 `dist` 嵌进 exe。
- **禁止**把 `src/` 或 `dist/` 复制一份到 `src-tauri/`，禁止维护第二份前端代码。

日常改前端：`npm run build`，然后 `cd src-tauri && cargo build --release`。

日常改 Rust 壳：只动 `src-tauri/src/`，与前端无关。

---

## 第三条：分阶段开发计划

### Phase 0 — Tauri 原型跑通（已完成，2026-12-13）

- [x] 工具链：Rust 1.100.1 + MSVC 14.44 + Windows SDK 26100，装在 `E:\Program Files`，crates 走 rsproxy 镜像
- [x] 工程：`src-tauri/`，release 构建产物 23.33 MB 单文件 exe
- [x] 前端单一源码：`src/app.ts` 未改；`index.html` / `docs.html` 内联 `window.chordflowWindow` 兼容层，Tauri 下直接嵌同一份 `dist`
- [x] 产物：`release/ChordFlow.exe` 为最新壳层，冒烟启动与窗口状态恢复通过
- [x] Electron 壳已移除，无备份、无第二套壳

### Phase 1 — MIDI 真机验证（已完成，2026-12-13 用户实测）

目标：确认 WebView2 原生 Web MIDI 能替代 Electron 的自动放行。结论：**能，且没有引入新缺陷**。

| 项目 | 结果 |
|---|---|
| 权限弹窗 | ✅ 与普通浏览器一致，首次确认后持续放行 |
| 设备识别与键数适配 | ✅ 正常 |
| NoteOn / NoteOff | ✅ 正常 |
| 多端口去重 | ✅ 正常 |
| CC64 延音踏板 | ⬜ 未单独报告，按 NoteOn/Off 同源推断正常 |
| 热插拔重绑 | ✅ 已修（v2.7.0）：首次打开失败改为退避重试 + 每 2s 巡检自愈，静默失效不再发生。真机复验待做 |

**热插拔这条记牢**：`tauri-plugin-midi` 的 polyfill 每秒轮询一次端口，所以"设备出现在下拉里"和"能收到消息"是两件事——前者靠轮询，后者靠 `open_input` 成功。`bindInputs()` 只在 `statechange` 时被调用，而 polyfill 只对端口集合变化派发该事件，所以**首次 open 失败就是静默永久失效**（旧实现把错误 `.catch(() => {})` 吞掉了）。修法是三条兜底一起上：`openPort()` 退避重试（200/500/1200ms）、`startReconcile()` 每 2s 把"应监听、已连接、未打开"的端口再拉一次、端口级 `statechange` 再试一次。改动都在 `src/midi.ts`，不涉及插件本身。

**验收结论**：Phase 1 通过，Tauri 原生 Web MIDI 可用；Phase 2 插件无需为 MIDI 输入启动。

### Phase 2 — 已接入 `tauri-plugin-midi`（编译通过，待真机复验）

- [x] `Cargo.toml` 加 `tauri-plugin-midi = "0.2"`；`tauri::Builder` 注册 `.plugin(tauri_plugin_midi::init())`；`capabilities/default.json` 加 `midi:default`。
- [x] 保持 `withGlobalTauri: true`；插件通过 `js_init_script` 注入 `navigator.requestMIDIAccess` polyfill，Rust 侧走原生 `midir`。
- [x] 最新壳层编译通过并正常启动；前端重建与四道校验全过。
- [ ] 插件 polyfill 下的真机复验尚未做：Phase 1 清单（权限 / 设备识别 / NoteOn/Off / 多端口去重）要重跑，尤其确认 `sysexEnabled` 恒 true 与当前 `{ sysex: false }` 请求不冲突。

注意：Phase 1 的通过结论来自 WebView2 **原生** Web MIDI，不等同于插件 polyfill 已通过。

### Phase 3 — 补齐壳层能力（对齐旧版行为）

原型目前做了窗口控制/主题/尺寸钳制/窗口状态持久化；说明页与下列能力仍待对齐：

- 全局快捷键 `Ctrl+Shift+W`——需 `tauri-plugin-global-shortcut`，会增加编译量，按"可控"原则可砍。
- [x] 窗口状态持久化（尺寸/位置）：已用 Win32 HWND 自管理完成，见下方「窗口状态实现」；未使用 `tauri-plugin-window-state`。
- 外部链接处理：当前自建说明页链路未随最新壳层复验；要确认 README / docs 里的外链仍能点开系统浏览器（需 `opener` plugin）。
- 退出确认、单实例等。

**验收标准**：旧版用户能感知的行为，逐条对照无缺失。

### 窗口状态实现（2026-12-13）

- 状态文件：`%APPDATA%\com.chordflow.desktop\window-state.json`（Tauri `app_config_dir()`，不是 WebView 缓存目录 `chordflow-desktop`）。
- 机制：`main.rs` 用 `FindWindowW("ChordFlow")` 直接拿 HWND；每 700ms 用 `GetWindowRect` / `IsZoomed` 采样，状态变化才写盘；启动后 15 秒内轮询 HWND 并 `MoveWindow` / `ShowWindow` 恢复。
- DPI 与单位约定（**最容易踩**）：进程启动时调用 `SetProcessDPIAware()`，于是 Win32 的 `GetWindowRect` / `MoveWindow` 一律是**物理像素**；前端 `setContentSize` 传的是**逻辑像素（DIP）**，两者必须用 `GetDpiForWindow()/96` 换算，否则每次缩放窗口都会被放大一点点（实测 3268 → 3401 → 3498 逐次漂移）。
- 状态文件存物理像素原样记录，恢复时也按物理像素回填，保证「存什么、回填什么」同一单位。DPI-unaware 工具看到的是逻辑像素，约为其 1/2.25（本机 225% 缩放），属正常差异。
- 启动抑制：前端固定调用 `setContentSize(1440,900,scale)`；**若读到过状态文件**，恢复后的 3 秒内忽略该调用，避免覆盖用户上次尺寸；首次运行没有状态文件则放行，让前端按当前缩放档位决定窗口尺寸。
- 窗口尺寸钳制用 `MonitorFromWindow` + `GetMonitorInfoW` 取**当前显示器**工作区（多屏时不能只取主屏），工作区留 16px 边距，最小内容区 1024×620（逻辑像素）。
- 验证结果：移动/缩放后状态文件更新；结束进程并重启，窗口恢复到上次的矩形（实测逻辑 `1452×907`，对应状态文件物理 `3268×2041`），单位一致、无漂移。
- 已知限制：手动建窗路径下 Tauri manager 注册不可靠，窗口事件回调（`WindowEvent`）收不到；因此本实现不走 manager，事件无关的持久化与窗口控制全部用 Win32 实现。

### Phase 4 — 原生音频层（远期，单独立项，不在本计划内）

前提：Phase 1–3 全部通过，且用户明确要求更低延迟。

1. cpal 共享模式输出，先跑通采样播放。
2. wasapi-rs 独占模式作可选后端，失败自动回退共享。
3. 前端 `noteOn/Off` 改走 `invoke('note_on', ...)`，Rust 侧维护 voice 状态。
4. 效果链（失真/滤波/chorus/压缩）逐个搬到 Rust，用 AB 对比听感。
5. 欢迎曲调度从 `Tone.getTransport()` 迁到 Rust 时间轴。

**这是重写级工程，必须以"听感 AB 测试通过"为每步的门槛，不许一把梭。**

### Phase 5 — 发布准备

- debug → release profile（当前 `Cargo.toml` 已配低算力 release：`lto=false`、`codegen-units=16`、`opt-level=1`、`strip=true`）。
- 版本号单一来源仍是根 `package.json`，构建脚本同步到壳。
- 生成安装包或 zip，写更新日志。

---

## 第四条：Tauri 壳层开发踩坑清单

这些是原型阶段实打实撞出来的，别再踩：

1. **目录约定**：`Cargo.toml` 必须和 `tauri.conf.json` 同在 `src-tauri/` 下。放工程根会报 `failed to watch ...\Cargo.toml`。
2. **`devUrl` 会吞掉资源**：debug 构建时只要配了 `devUrl`，codegen 走 `dev && dev_url.is_some()` 分支返回空资源，exe 只有 11MB（正常 30MB）。原型不需要 dev server，删掉 `devUrl`。
3. **`frontendDist` 相对 `tauri.conf.json` 所在目录**，不是工程根。从 `src-tauri/` 指到根 `dist` 要写 `../dist`。写错会在 `config_parent.join(path)` 处 panic。
4. **Tauri 2.13 的 API 差异**：
   - `work_area()` 返回 `&PhysicalRect`，不是 `Option`。
   - 没有 `toggle_maximize`，要用 `is_maximized()` 分支调 `maximize()` / `unmaximize()`。
   - `on_page_load` 给的是 `Webview`，不是 `Window`，最大化状态要 `webview.window().is_maximized()`。
   - `Emitter::emit` 要求 payload `Serialize + Clone`。
   - `WebviewEvent` 只有 `DragDrop`，新窗口请求要用 `WebviewWindowBuilder::on_new_window`。
5. **`withGlobalTauri: true` 必须开**：兼容层靠 `window.__TAURI__` 调后端。
6. **主窗口别在 `setup` 里同步 `build()`**：`create_window` 通过 channel 等事件循环处理，主线程在 setup 里会死锁；本次改为 HWND 自管理持久化绕开 manager 依赖。
7. **`app_config_dir()` 是 `%APPDATA%\com.chordflow.desktop`**：`%APPDATA%\chordflow-desktop` 只是 WebView2 缓存目录，别把状态文件写错地方。
8. **Win32 坐标要先声明 DPI 感知**：不调 `SetProcessDPIAware()` 会拿到虚拟化坐标，状态文件尺寸会莫名放大 2.25 倍。
9. **逻辑像素 ≠ 物理像素，别混用**：前端 `setContentSize` 给的是 DIP，Win32 `MoveWindow` 收的是物理像素，必须用 `GetDpiForWindow()/96` 换算；直接照搬会让窗口每次缩放都涨一点（实测 1452 → 1512 → 1555 逻辑像素逐次漂移）。
10. **钳制要用当前显示器工作区**：`SystemParametersInfoW(SPI_GETWORKAREA)` 只给主屏；多屏场景用 `MonitorFromWindow` + `GetMonitorInfoW`。
11. **`main.rs` 必须有 `#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]`**：缺这条 Rust 默认按 console 子系统链接，双击 exe 会多开一个黑色控制台窗口，关掉它等于向进程发 CTRL_CLOSE，主程序一起退出（看起来像"关控制台软件就崩了"）。验收方式不必靠肉眼——读 PE 头 OptionalHeader 偏移 `0x44` 的 Subsystem 字段，`2` = GUI、`3` = Console。debug 构建保留控制台便于看 panic 输出。
12. **最小化窗口的 `GetWindowRect` 是假的**：返回 `(-32000, -32000)` 加一个虚尺寸（实测 `353×56`）。轮询线程若无条件把这个读数写进 `window-state.json`，下次启动 `MoveWindow(-32000, -32000)` 就把窗口搬到桌面外——任务栏缩略图照样有画面，窗口却怎么也找不到。两条规矩：**最小化时（`IsIconic`）不写状态**；**恢复时先验位置**（矩形必须和所在显示器工作区有 `≥320×160` 物理像素的可见交集，`MonitorFromRect(MONITOR_DEFAULTTONULL)` 返回 NULL 也算不可用），不可用就回主屏居中。同理，拔掉副屏、改分辨率、改缩放以后旧坐标也会失效，全靠这一步兜。

---

## 第五条：验证清单（每次改壳层都走一遍）

1. `npm run build` 四道校验全过（tsc + 进行 + 品质 + 指法）。
2. `cd src-tauri && cargo build --release`，要求零 error。
3. 把 `src-tauri/target/release/chordflow-desktop.exe` 复制为 `release/ChordFlow.exe`。
4. 启动冒烟：窗口标题 `ChordFlow`、无 stderr、内存合理（原型约 29MB）。
5. MIDI 真机：Phase 1 清单逐项过；插件 polyfill 接入后需在插件下重跑同一清单。
6. 窗口状态：移动/改尺寸后重启，确认恢复到上次矩形；确认 `%APPDATA%\com.chordflow.desktop\window-state.json` 存在且数值为物理像素。再补一条反例：**最小化后退出再启动**，窗口必须回到屏幕内（不能出现"任务栏有缩略图、桌面找不到窗口"）。
7. 与上一版 `release/` 里的 exe AB 对比：跟弹判定、欢迎曲、说明页、缩放档位。

---

## 第六条：红线

- **不许维护两份前端源码**。改源码只改根 `src/`。
- **不许把 cpal 当成独占模式方案**。要独占就用 wasapi-rs，并写好回退。
- **不许在原型阶段动 audio.ts 的调度链**。那是 Phase 4。
- **不许为了 Mac 交 Apple 年费或换 WKWebView 方案**（见《产品经理有话说》第九条）。
- **不许保留第二套壳**。Electron 已移除，别把 `.build-stage`、`main.js`、`preload.js` 之类加回来。
