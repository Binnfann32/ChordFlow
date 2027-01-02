# ChordFlow · 顺其自然，顺其和弦

> **Note:** This README is written in Chinese first. Don't worry if that's not your language — the source code already ships with full English and Japanese support. For an English overview, jump to [English readme](#english-readme).

> 把好听的和弦据为己有 —— 不假思索的肌肉记忆。  
> 探索最个人的和弦进行。

| 自由弹奏 · Fmaj9 riff 识别 | 单和弦 · 惩罚态 |
| --- | --- |
| ![Free Play: an Fmaj9 riff recognized as Fmaj9](public/screenshots/free-fmaj9-en.jpg) | ![Chord Challenge: PENALTY TRIGGERED with arpeggio drill](public/screenshots/penalty-en.jpg) |

**在这里练习**：不要求你先学完乐理，也不排课表。插上 MIDI 键盘，从第一个和弦开始——按对了它会亮起来回应你，按错了它先帮你标出来，不急着否定你。

> **文档导航**：本文件是产品与使用介绍的**唯一入口**；改代码、编译、验证、版本号同步等规范统一在 [docs/开发编译规范.md](docs/开发编译规范.md)；逐版变更见 [CHANGELOG.md](CHANGELOG.md)，用户可见说明页见 [docs.html](docs.html)。

## 它能帮上什么

| 你想解决的问题 | 它帮不帮 | 怎么帮 |
| --- | --- | --- |
| 刚买键盘，不知道先练哪几个和弦 | 可以 | 新手池只出基础三和弦，琴键上直接标音名与指法 |
| 听不出 maj7 / m7 / sus4 的区别 | 可以 | 固定根音换色彩，按空格试听，练耳朵 |
| 换和弦时手忙脚乱、声部乱跳 | 可以 | 平滑声部连接，单和弦支持多种排列练习 |
| 想把喜欢的 MIDI 拆开慢慢磨 | 可以 | 跟弹练习支持分轨、分手、圈小节、变速 |
| 想从零认五线谱、练时值 | 可以 | 识谱练习给真谱、逐音判定，按住时长用颜色提示 |
| 想要人带练、弹错有人纠 | 可以 | 弹错标红，连续出错会拆成分解练习；「猜」会在模式间递一步 |
| 考级、即兴 solo、编曲课程、DAW 工程 | 不碰 | 它是陪练，不是老师、宿主或课程 |
| 多人云端同步、跨设备进度 | 不碰 | 完全本地，没有账号和后端 |

一句话：不排课表、不排名、不联网的和弦陪练，用看得见的反馈把「今天这一段弹顺了」变得容易发生。

## 它不做什么

- 不教乐理课、不排练习曲、不给考级大纲；
- 不评判音乐性、不打表现分、不录音频、不接 DAW；
- 不联网、不上传练习数据、不做云同步；
- 不适配手机和平板，需要桌面浏览器与 Web MIDI；
- 采样音源仅供本地非商业练习，重新打包成商业音源需另获授权。

两条硬前提：**Node.js 18+**（首次启动）与 **Chrome / Edge 浏览器**（Web MIDI）。

## 主要功能

| 你得到的 | 对应功能 | 用在什么时候 |
| --- | --- | --- |
| **听得见** | 五款音色、空格试听、MIDI 导出，整段进行自动演示 | 不知道这个和弦该是什么声音 |
| **看得懂** | 琴键标音名与指法、左右手分色、下一和弦预告 | 不知道该按哪几个键、用哪根手指 |
| **按得准** | 按住判定、宽松 / 严格 / 变态三档、音域兜底 | 弹对还是弹错，想要个明确说法 |
| **换得顺** | 单和弦四种策略（同根音 / 同色彩 / 自由 / 手型变换）、平滑声部连接 | 单个和弦会按，连起来就断 |
| **看得见进步** | 今日报告、打卡连胜、隐藏进行解锁、最薄弱项优先复现 | 练完不知道有没有用 |

从哪扇门进都行，没有规定顺序。卡住了随时换一条路，比硬扛更容易坚持；练到意犹未尽时，「猜」会顺着你刚弹的东西，把这一门接到下一门。

## 界面

| 单和弦 · 找手型 | 自由弹奏 · 认音 |
| --- | --- |
| ![单和弦界面](public/screenshots/isolated.jpg) | ![自由弹奏界面](public/screenshots/free.jpg) |
| 琴键标出音名与指法，左右手分色；弹稳后自动换下一个。 | 随手弹奏，按和声段识别和弦名与转位，同时显示在钢琴卷帘上。 |

| 识谱练习 · 学读谱 | 跟弹练习 · 弹成一首歌 |
| --- | --- |
| ![识谱练习界面](public/screenshots/score.jpg) | ![跟弹练习界面](public/screenshots/follow.jpg) |
| 真五线谱逐音判定，按住长短用青色、绿色、红色提示。 | 导入自己的 MIDI 或先弹内置示例，分轨、分手、圈小节反复练。 |

## 第一次打开

打开页面后先点一下窗口激活声音，这是浏览器的要求。默认会响一段欢迎曲，不喜欢可以在配置里关掉。

默认界面是一枚 C 和弦。琴键上写着音名和手指编号，左右手用不同颜色区分。按住对应琴键，判定通过后它会亮起来回应你；连对达到设定次数后自动换下一个和弦。

没有 MIDI 键盘也能用电脑键盘弹奏，键位会直接标在琴键上。

## 五大模式

### 自由弹奏 · 认音

随手弹出一串音，单音会报音名，三个音以上按和声段报和弦名与转位。柱式、扫弦、分解、riff 会分开判断，换和弦即切段，前一个和弦的残留音不会拖累后一个。短促经过音不计入；识不准时会显示「不清晰」并给出最多两条备选读法，不硬猜。

钢琴卷帘会把成组的音和按住时长摊开显示，按住的音光晕会逐渐变亮，提醒何时该松手。识别稳定后，「猜」会根据你的弹法提供下一步：「点此巩固这个和弦」会进入单和弦并自动切到对应难度档与起点；弹出一段 riff 且识别到至少两个和弦时，可以把它直接存成和弦进行。

### 单和弦 · 找手型

四种练习策略：钉住根音换色彩、守住色彩走十二调、随机出题练反应、同和弦换手型。可以再按难度档和色彩族收窄范围，一次只练一类。

弹稳超过设定次数后，如果还没切题，「猜」会问要不要听听这个和弦能放到哪些进行里；点击后会进入一段包含它的和弦进行，并先自动演示一遍。

### 和弦进行 · 串成流动

一屏三格显示上一个、当前、下一个和弦，当前格居中，切换时整条带横向滚动。下一和弦会提前预告；弹对当前和弦并松开琴键后才前进，不抢拍。

想跟节拍器练，打开顶部节拍器：第一次进入进行模式会提示可以跟拍，但不会自动替你起拍。跟拍时按拍推进，切换瞬间手还没完全松开不算错。内置进行库包含流行、R&B、J-Pop 等分类，也可以把节奏型改为柱式、分解或上行 / 下行滚奏。

「更多」里还有定制和弦进行：自己编一条进行存进曲库，自由弹奏里「猜」出的 riff 也能一键存到这里。支持柱式、分解与上行 / 下行滚奏等节奏型，每个和弦可以单独配置；存好的进行能导出为文件或分享码，也可以再导入。

### 识谱练习 · 学会读谱

真正的五线谱：给谱、照弹、逐音判定。先认音高，再练按住时长，状态条会用青色表示太短、绿色表示正好、红色表示太久。内置两首小曲，也能导入自己的 MusicXML；难点可以设小节重复，反复练到顺再继续。

### 跟弹练习 · 弹成一首歌

导入自己的 MIDI，或先用内置原创示例《冬日絮语》。可以挑出要练的轨道和声部，左右手可自动识别也可自己划，圈住卡住的小节反复过，速度从慢到快。

它不评分，只逐个显示「这一组音你弹到了几个」：未弹到的是黄色，弹对转绿，整组按错立刻标红。卡住时按暂停，声音停下而目标音保留原位，找好位置后可以从停下的拍子继续。节拍器开启时，起播会先对齐到下一拍。

## 五大模式，环环相扣

五个模式各练一段，也能彼此接上：自由弹奏认音，单和弦定手型，和弦进行串成流动，识谱练习学读谱，跟弹练习磨整首曲子。

「猜」负责把刚弹的东西递到下一步，三条路径共用一个总开关，默认开启，可在配置中关闭。

- **自由弹奏 → 单和弦**：和声识别稳定后按弹法提示「听上去是……」，点「点此巩固这个和弦」带着该和弦进入单和弦，并自动切好难度档与起点。新弹的和弦会替换旧提示。
- **自由弹奏 → 定制和弦进行**：弹出 riff 且至少识别到两个和弦时，询问是否存成一条进行；确认后生成并自动播放一遍。
- **单和弦 → 和弦进行**：超过巩固次数且仍停留时，询问是否听听这个和弦能去哪里；确认后进入包含它的进行并自动播放。

## 五款音色

音色在「配置 → 音色与手感」里切换，切歌时正在响的音会立刻释放。默认音色是**采样电钢**。

| 界面名称 | 听感 | 实现 | 适合 |
| --- | --- | --- | --- |
| 采样电钢（默认） | 轻弹温润，重弹带金属感 | 真实琴采样，多采样点 × 5 力度层 | 日常练和弦、练力度层次 |
| FM电钢 | 明亮，带钟鸣与铃铛感 | 经典 FM 电钢离线渲染采样，多采样点 × 3 力度层 | 80s / City Pop 音色 |
| 模拟电钢 | 温暖、偏软，铺底不抢 | Moog 风格减法合成，钉式分音 + 每声部低通 | R&B / Neo-Soul 铺底 |
| 合成铜管 | 明亮、起音有冲击 | 三把锯齿波微失谐 + 每声部低通起音包络 | 短促有力的和弦点缀 |
| 正弦波 | 干净、泛音少 | 双路正弦微失谐 + 少量谐波，24dB/oct 共享链 | 盲听训练、静态铺底 |

五款音色都会把按键力度映射成明暗变化：轻弹更暗、更轻，重弹推亮亮度与泛音。模拟电钢、合成铜管、正弦波由原生 Web Audio 振荡器实时合成；两款电钢为采样回放。练耳朵时可以先关上键位提示，打开「盲听」，搭配正弦波或采样电钢。

## 默认设置

- 判定默认宽松：音域不够会兜底，八度不对也先算数；可以在配置里调成严格或变态。
- 新手池只出基础三和弦，不拿斜杠低音和变化音为难人。
- 弹错先标红；连续出错才进入分解练习，跟着光圈走一遍即可。跟拍切换有一小段宽容期，旧和弦残音不会立刻算错。
- 指法提示、左右手分色、空格试听都在手边，不想看指法可以关闭。
- 节拍器默认不响；第一次进入和弦进行时只提示可以跟拍。
- 声音要点击页面后才响；点过之后，本次会话不再重复提示。
- 音色、键数、八度、判定、巩固次数、界面缩放等设置会自动记住。

## 报告与成长

- **今日报告**：列出哪些和弦变稳了、哪些还薄，以及明天可以先练哪几个。
- **打卡与连胜**：走完热身、主练、进阶三段算一次打卡；连续回来会解锁新的和弦进行。
- **今日倒计时**：30 分钟练习倒计时会记住当天进度，刷新或重新打开页面接着走，日期翻页后回到 30:00。
- **路标**：从四种基础色彩，到十二调漫游、手型与听觉、进行与节奏，最后到隐藏的当代 R&B 进行。路标只提示，不限制顺序。
- **最薄弱项**：隔天回来会优先从最容易忘的内容开始。

报告里的「强项 / 弱项」比总分更有参考价值：先看弱项有没有从红转黄、再转绿，再看连对次数是否稳定。每次只挑一个最弱的和弦重点练，比铺开练十个更有效。数据只保存在本机，清浏览器数据会归零。

## 数据与隐私

完全本地运行，没有后端、没有账号、不上传练习记录。配置与统计保存在浏览器本地；换电脑或清浏览器数据会归零。也可以由本地 Node 服务将进度、统计与 MIDI 选段落盘到本机 `practice.json`。自己编的和弦进行可以导出成文件或分享码，带走、分享、再导入都行。

## 快速开始

### 从源码运行

需要 **Node.js 18+**（M 系列 Mac 请安装 **Apple Silicon / arm64** 版）与 **Chrome / Edge**（Web MIDI 需要 Chromium 内核浏览器，Safari 不支持）。

```bash
git clone https://github.com/Binnfann32/ChordFlow.git
cd ChordFlow
npm install
npm run dev -- --port 5191 --strictPort
```

启动后用 Chrome 或 Edge 打开 <http://localhost:5191>。

macOS 也可以直接双击 `start.command`（若提示没有权限，先在终端执行一次 `chmod +x start.command check-env.command`，或直接 `bash start.command`）；想先检查环境可双击 `check-env.command`。`start.command` 会自动识别当前架构、清理不匹配的 `node_modules` 并重装依赖。

> 当前仓库包含网页版源码与 macOS 启动脚本；Windows 桌面壳暂未包含在本仓库中。若之后补充或拿到包含 Windows 壳的完整发布包，可再使用 `start.bat` / `ChordFlow.exe`。

1. 点一下页面激活声音，欢迎曲可跳过；插上 MIDI 键盘（支持热插拔，37/49/61/88 键自适应），或者直接用电脑键盘 `A~;` 弹奏。
2. 想跟自己的歌练，切到「跟弹练习」，导入 `.mid` / `.midi`，选轨道、圈难点、设预备拍，再播放。

第一次来想少走弯路：先只待在「单和弦」，根音固定 C，在 C / Cm / Csus2 / Csus4 之间换，听熟了再开色彩与进行的更多变化。一次只变一个东西。判定异常时打开浏览器控制台，找 `[MIDI]` 开头的日志。

## 常见问题

| 现象 | 怎么办 |
| --- | --- |
| 没声音 | 点一下页面重新激活；检查「更多」里的音频输出设备 |
| MIDI 键盘没反应 | 先插键盘再开页面；换根数据线；确认用的是 Chrome / Edge |
| 判定时对时错 | 配置里把判定调宽松；检查八度偏移和键数视图 |
| 目标音弹不到 | 保持「根音兜底」开着；必要时降一个八度 |
| 导入的 MIDI 没声音或太快 | 确认所选轨道有音符、循环范围包含音符；取消「跟随节拍器」后可自由调速度 |
| 跟弹起播前等了一下 | 节拍器正在响时会先对齐到下一拍；不想等就先关节拍器 |
| 想看按键有没有进来 | 打开开发者控制台（Windows：`F12`；macOS Chrome：`⌥⌘J`，Safari：`⌥⌘I`），找 `[MIDI]` 开头的日志 |
| macOS 装完 Node.js 仍大量报错 / 提示架构不适配 | 确认装的是 Apple Silicon（arm64）版 Node.js；双击 `start.command` 会自动检查并清理从 Windows / Intel Mac 拷来的 `node_modules` 后重装 |

## 版本与更新日志

版本号的唯一来源是 `package.json` 的 `version`，构建时自动注入界面——主程序顶栏「更多」下拉栏底部会显示当前版本与构建时间。完整变更记录见 [CHANGELOG.md](CHANGELOG.md)，用户可见的摘要版在 [docs.html](docs.html) 的「更新日志」一节（只留转折点，不复述逐条修复）。发布新版本涉及多处同步（含程序坞壳的 `Info.plist`），按 [docs/开发编译规范.md §1](docs/开发编译规范.md#1-版本号与同步点最易漏) 执行。

## 开发、编译与维护

所有开发规矩、每次改代码后的必走清单、版本号同步点、构建校验、验证流程、技术参考速查与专题档案索引，已统一收拢到 **[docs/开发编译规范.md](docs/开发编译规范.md)**。改代码前先读 §0 清单，避免遗漏关键步骤。

在 Mac 上程序坞 `.app` 直接启动源码开发服务，**不需要编译就能用上新改动**；此时说「编译」仅指 `npm run build` 做静态校验并更新 `dist/` 静态副本。

## 授权

- 本项目原创代码与文档采用 [MIT License](LICENSE)。
- 内置示例 MIDI `public/examples/whispering-from-december-1-8.mid` 为作者原创，同样采用 MIT License。
- 采样电钢琴采样来自 Jeff Learman 的 jRhodes3d，采用 CC BY-NC 4.0，**仅限非商业使用**；商业使用需另行授权。
- FM 电钢琴采样来自 FreePats FM Piano 1（作者 Roberto），采用 CC0 1.0。
- 乐谱字体 Bravura 采用 SIL OFL 1.1。
- 完整来源、文件清单与许可文本见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 与 `licenses/` 目录。

## English readme

**ChordFlow · follow the chords, find your flow**

> Make the progressions you love your own — through muscle memory, not guesswork.
> Explore the most personal chord progressions.

ChordFlow is a local chord practice partner. There is no theory course to finish and no schedule to keep. Plug in a MIDI keyboard and start with one chord: it lights up when you play it right, marks the miss when you don't, and doesn't rush you.

### What it helps with

- **New to the keyboard:** the beginner pool only offers basic triads, with note names and fingerings right on the keys.
- **Training your ear:** keep the root fixed and swap chord colors such as maj7, m7, and sus4; press Space to preview.
- **Moving between chords:** smooth voice leading and several single-chord voicing strategies.
- **Learning a song from a MIDI file:** follow-along practice lets you pick tracks, split hands, loop bars, and slow down.
- **Learning to read music:** sight-reading uses real staff notation, judges note by note, and shows hold length in color.
- **Wanting a nudge when stuck:** wrong notes are marked, repeated misses lead into a breakdown drill, and the "guess" feature points toward the next step.

It is not a graded theory class, a performance scorer, a recorder, a DAW, or a cloud sync service. It needs desktop Chrome/Edge with Web MIDI and Node.js 18+ for local running; phones and tablets are not supported.

### Main features

- Five sound presets, Space-to-preview, MIDI export, and full-progression playback.
- Note names and fingertips on the keys, left/right-hand coloring, and next-chord preview.
- Hold-based judging with Relaxed / Strict / Brutal modes and range fallback.
- Four Chord Challenge strategies: pin the root / keep the color / free / shape-shift, plus smooth voice leading.
- Today's report, practice streaks, unlockable progressions, and weakest-first review.

### Modes

- **Free Play:** play freely; single notes are named, and three or more notes are recognized as chords with inversions. The piano roll shows held notes, and "guess" can turn a stable chord or riff into practice or a saved progression.
- **Chord Challenge:** practice chords by root, color, or shape; after enough clean repetitions it suggests progressions that use the chord.
- **Chord Progression:** a three-card carousel shows previous / current / next; next chord is previewed, and the progression advances after you release the current chord. Includes metronome support, rhythm patterns such as block chords, arpeggios, and up/down rolls, and a custom progression editor under "More" for writing, exporting, sharing, and importing your own progression. Riffs recognized in Free Play can also be saved here.
- **Sight-Reading:** real staff notation with note-by-note judging, hold-length colors, two built-in pieces, MusicXML import, and bar looping.
- **Follow-Along:** import a MIDI file or start with the original example *Winter Whisper*; choose tracks and hands, loop tricky bars, and practice at your own tempo.

### Five modes, interlocked

The five modes each cover one part of practice and hand off to one another: Free Play names what you play, Chord Challenge drills the shapes, Chord Progression strings them together, Sight-Reading teaches notation, and Follow-Along polishes a whole song.

The "guess" feature hands what you just played to the next step: Free Play can lead to Chord Challenge or a saved progression, and Chord Challenge can lead to a matching Chord Progression. It can be turned off in settings.

### Sound and settings

Five presets are available: Sampled E-Piano (default, CC BY-NC 4.0 jRhodes3d samples), FM E-Piano (CC0 FreePats samples), Analog E-Piano, Synth Brass, and Sine. The last three are synthesized live with Web Audio. Velocity changes brightness as well as loudness. Settings such as timbre, key count, octave, judging mode, repetition target, and zoom are remembered locally; audio activation is required after opening the page.

### Quick start

```bash
git clone https://github.com/Binnfann32/ChordFlow.git
cd ChordFlow
npm install
npm run dev -- --port 5191 --strictPort
```

Open `http://localhost:5191` in Chrome or Edge. On macOS you can also double-click `start.command`. The current repository contains the web source and macOS launch scripts; the Windows desktop shell is not included here yet. Click the page to enable audio, connect a MIDI keyboard if available (or use the computer keyboard), and pick a mode from the top bar.

### Data and license

Everything runs locally: no account, no backend, no uploaded practice data. Settings and stats stay in the browser and can also be saved to a local `practice.json` through the local Node server. Custom progressions can be exported as a file or share code.

Original code, documentation, and the built-in example MIDI are MIT licensed. Sampled E-Piano audio is CC BY-NC 4.0 and is for non-commercial use only; FM E-Piano samples are CC0; Bravura uses SIL OFL 1.1. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and `licenses/` for details.

For development, build, verification, and versioning rules, see [docs/开发编译规范.md](docs/开发编译规范.md); for the full changelog, see [CHANGELOG.md](CHANGELOG.md).
