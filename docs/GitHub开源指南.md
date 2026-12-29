# ChordFlow GitHub 开源指南

本指南按当前项目实际情况（v2.13.0，macOS 工作目录 `/Applications/ChordFlow-mac`）编写，从注册 GitHub、补齐开源文件、检查素材授权，到初始化仓库、首次推送、打版本标签和后续维护，按顺序照做即可。

---

## 0. 先看结论

### 推荐发布方式

**源码公开到 GitHub，但分层授权，不把整个仓库统一写成 MIT。**

| 内容 | 位置 | 授权 | 能否商用 |
| --- | --- | --- | --- |
| 代码、文档、界面与原创资源 | `src/`、`scripts/`、`server/`、`index.html`、`docs.html`、`docs/` 等 | MIT（见下方 `LICENSE` 模板） | 可以 |
| 采样电钢 jRhodes3d（源文件与打包产物） | `samples-src/rhodes/`、`public/samples/rhodes-*` | **CC BY-NC 4.0**，署名 Jeff Learman | **不可以**，商业使用需另行取得授权 |
| FM 电钢琴采样 FreePats FM Piano 1 | `samples-src/dx7/`、`public/samples/dx7-*` | **CC0 1.0**，作者 Roberto | 可以，无需强制署名 |
| 乐谱字体 Bravura | `public/fonts/bravura.woff2` | **SIL OFL 1.1**，© 2019 Steinberg Media Technologies GmbH，保留字体名 "Bravura" | 可随软件分发，不能单独售卖字体，必须保留许可与版权声明 |

**重要说明：**

- CC BY-NC 4.0 不是 OSI 认可的开源许可证，带“非商业”限制。因此严格来说，含 Rhodes 采样的仓库属于“**源码公开 + 部分素材非商业授权**”，不是全仓库 OSI 开源。如果希望整个仓库都是宽松开源，就必须移除 jRhodes3d 采样（连同 `samples-src/rhodes/` 与 `public/samples/rhodes-*`），改用 CC0 或自录采样，并同步修改默认音色逻辑与说明。
- 你之前提到“字体都用系统自带”——界面正文确实使用系统字体，但**识谱用的 Bravura 音符字体是随项目分发的 `public/fonts/bravura.woff2`**，必须按 SIL OFL 1.1 保留版权与许可文本，不能当作系统字体忽略。

### 当前目录盘点

| 项目 | 现状 | 处理 |
| --- | --- | --- |
| Git 仓库 | 没有 `.git` | 需要 `git init` |
| `.gitignore` | 没有 | 按第 3 节创建 |
| `LICENSE` | 没有 | 按第 4 节创建（仅覆盖代码） |
| 第三方素材声明 | 没有独立文件 | 按第 4 节创建 `THIRD_PARTY_NOTICES.md` 与 `licenses/` |
| `node_modules/` | 约 89 MB | 忽略，不提交 |
| `dist/` | 约 23 MB | 忽略，不提交 |
| `.DS_Store` | 根目录、`public/`、`samples-src/`、`src/` 均有 | 忽略，不提交 |
| `public/` | 约 18 MB | 提交（含采样整包、Bravura 字体、示例 MIDI） |
| `samples-src/` | 约 18 MB | 提交（含 65 个 Rhodes ogg、36 个 DX7 ogg） |
| 最大单文件 | `rhodes-d84adada61.pack` 约 15 MB | 小于 GitHub 100 MB 限制，无需 Git LFS |
| 预计首次提交体积 | 约 38 MB | 可直接推 GitHub |
| 练习数据 | `~/Library/Application Support/ChordFlow/practice.json`（仓库外） | 本来不在仓库里；仍建议在 `.gitignore` 中排除同名的本地副本与导出文件 |

---

## 1. 注册 GitHub 账号

1. 浏览器打开 <https://github.com>，点击右上角 **Sign up**。
2. 按提示填写：
   - 常用邮箱（能正常收验证码）；
   - 密码；
   - 用户名（英文、数字、连字符，例如 `hobyfan`，之后会出现在仓库地址 `github.com/用户名/chordflow`）。
3. 查收 GitHub 验证邮件，输入邮箱验证码完成注册。
4. 登录后进入 **Settings → Password and authentication**，开启两步验证（2FA，推荐用验证器 App 或通行密钥）。
5. 如果注册页打不开、加载慢或收不到验证码：换网络（蜂窝/其他 Wi-Fi）、换浏览器，或稍后重试；邮箱垃圾箱也看一眼。

> GitHub 不接受账号密码直接做 Git 推送。命令行推送推荐装 GitHub CLI（`gh`）登录，或使用 GitHub Desktop；也可以生成 Personal Access Token 作为密码，详见第 7 节。

---

## 2. 公开前必须确认的内容

### 2.1 素材授权与署名

#### jRhodes3d（采样电钢）

- 来源：Jeff Learman 的 **jRhodes3d**，1977 Fender Rhodes Mark I Stage 73 实录；原始 SFZ 头部声明 **CC BY-NC 4.0**。
- 涉及文件：
  - `samples-src/rhodes/`（65 个 ogg 源文件）
  - `public/samples/rhodes-d84adada61.pack`
  - `public/samples/rhodes.json`
- 必须做到：
  1. 保留作者署名 **Jeff Learman** 与采样库名 **jRhodes3d**；
  2. 明确标注许可为 **CC BY-NC 4.0**，并附协议链接：<https://creativecommons.org/licenses/by-nc/4.0/>；
  3. 说明文件已被修改（原 ogg 被重新打包为 `.pack` 整包与 `.json` 索引），CC BY-NC 要求注明是否修改；
  4. 写清“仅限非商业使用；重新打包为商业音源或商业分发需另行获得授权”；
  5. 把 CC BY-NC 4.0 的完整法律文本保存到 `licenses/CC-BY-NC-4.0.txt`（从上方官方链接下载 legalcode 文本）；
  6. 在 `THIRD_PARTY_NOTICES.md` 里补上你获取采样时的原始页面 URL（从下载来源复制，不要凭空填写）。

#### FreePats FM Piano 1（FM 电钢）

- 来源：FreePats 的 **FM Piano 1**（由 Hexter 精确复刻 DX7 算法后离线渲染），作者 **Roberto**，许可 **CC0 1.0 公共领域**。
- 涉及文件：
  - `samples-src/dx7/`（36 个 ogg 源文件）
  - `public/samples/dx7-d86de86b00.pack`
  - `public/samples/dx7.json`
- 处理：CC0 不强制署名，但建议在 `THIRD_PARTY_NOTICES.md` 保留来源与作者，方便追溯；同样注明“重新打包为 `.pack` 整包”。
- 许可证文本：`licenses/CC0-1.0.txt`（<https://creativecommons.org/publicdomain/zero/1.0/legalcode>）。

#### Bravura 字体

- 文件：`public/fonts/bravura.woff2`。
- 版权行与许可原文可直接从依赖里复制：

```bash
mkdir -p licenses
cp node_modules/vexflow/licenses/Bravura.txt licenses/Bravura-OFL.txt
```

- 该文件开头写明：`Copyright © 2019, Steinberg Media Technologies GmbH`，Reserved Font Name "Bravura"，SIL Open Font License 1.1。
- 不要删掉这段声明，也不要把 Bravura 改名为其他名字后单独售卖；随项目一起分发没有问题。

#### 第三方代码依赖

| 依赖 | 版本 | 许可 | 说明 |
| --- | --- | --- | --- |
| Tone.js | 15.1.22 | MIT | 音频引擎 |
| VexFlow | 5.11.0 | MIT | 五线谱渲染，其 `licenses/Bravura.txt` 已含字体许可 |
| TypeScript | 5.9.3 | Apache-2.0 | 仅开发期使用 |
| Vite | 5.4.21 | MIT | 仅开发期使用 |
| esbuild | 0.21.5 | MIT | 仅开发期使用 |

`node_modules/` 不入库；如果以后发布构建产物（`dist/` 或 Windows 安装包），把 `THIRD_PARTY_NOTICES.md` 一并放进发布包或在应用内“关于/授权”页展示。

#### 示例 MIDI

`public/examples/whispering-from-december-1-8.mid` 为项目作者原创作品，可随项目一并公开；按第 4.1 节随原创代码与文档采用 MIT 许可，建议在 `THIRD_PARTY_NOTICES.md` 或 README 授权段落中补一句“内置示例 MIDI 为作者原创，采用 MIT 许可”，避免后续使用者误以为来自第三方。

### 2.2 个人数据与本地路径

- 练习进度、统计与 MIDI 选段存在 `~/Library/Application Support/ChordFlow/practice.json`，在仓库目录之外，正常不会被提交；但若你手动复制过 `practice.json`、导出 JSON、截图或日志到项目目录，请先删掉或加入 `.gitignore`。
- `README.md` 和 `docs/开发编译规范.md` 里目前有 `/Applications/ChordFlow-mac`、`/Applications/ChordFlow.app` 等本机绝对路径。公开后别人把仓库 clone 到任何目录都能用，建议把 README 的「快速开始」改成通用写法（见第 5 节），内部规范里的路径保留并加一句“示例路径，按实际 clone 路径替换”。
- 当前 macOS 目录里**没有** README 提到的 Windows 文件：`start.bat`、`src-tauri/`、`release/ChordFlow.exe`。如果只公开这一份目录，请二选一：
  - 把 Windows 壳源码 `src-tauri/`、`start.bat` 一起补进仓库；
  - 或修改 README 的「快速开始」和「平台分发策略」，写明“当前仓库仅含 macOS / 网页版源码，Windows 壳暂未包含”，避免使用者按 README 找不到文件。
- `使用说明-mac.txt` 内容已声明合并到 README，可以保留作指引，也可以删除；不影响授权。
- `icon.svg` 若为原创可随代码走 MIT；若使用第三方图标素材，补一条来源说明。

---

## 3. 创建 `.gitignore`

在项目根目录新建 `.gitignore`，内容如下：

```gitignore
# 依赖与构建产物
node_modules/
dist/
release/
src-tauri/target/
*.log

# 本地环境与编辑器
.env
.env.*
.vscode/
.idea/
*.swp

# macOS 系统文件
.DS_Store
.AppleDouble
.LSOverride

# 个人练习记录 / 导出数据 / 临时文件
practice.json
*.practice.json
*.tmp
```

说明：

- `check-env.command`、`start.command` 等启动脚本需要保留，不要忽略。
- 如果后续要提交 `public/samples/` 下的采样整包，保持现状即可；不要用全局 `*.json` 规则误忽略 `package.json`、`public/samples/*.json` 或 `tsconfig.json`。

---

## 4. 补齐开源文件

### 4.1 `LICENSE`（代码 MIT）

在项目根目录新建 `LICENSE`，把年份和版权人替换成你希望显示的名字（例如笔名或 GitHub 用户名）：

```text
MIT License

Copyright (c) 2026 ChordFlow contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

> 这份 MIT 只覆盖你的原创代码与文档，**不覆盖** `samples-src/rhodes/`、`public/samples/rhodes-*`、`public/samples/dx7-*`、`samples-src/dx7/` 与 `public/fonts/bravura.woff2`。在 README 末尾写清楚“素材见 THIRD_PARTY_NOTICES.md，其许可优先于 MIT”。

### 4.2 `THIRD_PARTY_NOTICES.md`

新建 `THIRD_PARTY_NOTICES.md`，模板如下（把 `<原发布页 URL>` 换成你实际获取采样的网址）：

```markdown
# 第三方素材与许可声明

本仓库代码与原创文档采用根目录 `LICENSE` 中的 MIT 许可。
下列素材适用各自原始许可，不受 MIT 许可影响。

## 1. 采样电钢（jRhodes3d）

- 原始名称：jRhodes3d
- 原始乐器：1977 Fender Rhodes Mark I Stage 73
- 作者：Jeff Learman
- 来源页面：<原发布页 URL>
- 许可：Creative Commons Attribution-NonCommercial 4.0 International
  （CC BY-NC 4.0）
- 许可链接：https://creativecommons.org/licenses/by-nc/4.0/
- 完整法律文本：`licenses/CC-BY-NC-4.0.txt`
- 本仓库中的文件：
  - `samples-src/rhodes/`：原始 ogg 采样（65 个）
  - `public/samples/rhodes-d84adada61.pack`：由源采样重新打包的整包
  - `public/samples/rhodes.json`：打包索引
- 修改说明：原始 ogg 采样被重新打包为带哈希的整包与索引，用于浏览器一次加载。
- 限制：仅限非商业使用。将本采样重新打包为商业音源，
  或用于商业产品/商业分发，需另行取得原作者的授权。

## 2. FM 电钢（FreePats FM Piano 1）

- 原始名称：FM Piano 1
- 作者：Roberto（FreePats）
- 来源页面：<原发布页 URL>
- 许可：CC0 1.0 Universal（公共领域）
- 许可链接：https://creativecommons.org/publicdomain/zero/1.0/
- 完整法律文本：`licenses/CC0-1.0.txt`
- 本仓库中的文件：
  - `samples-src/dx7/`：原始 ogg 采样（36 个）
  - `public/samples/dx7-d86de86b00.pack`：重新打包的整包
  - `public/samples/dx7.json`：打包索引
- 修改说明：原始 ogg 采样被重新打包为带哈希的整包与索引。

## 3. 乐谱字体（Bravura）

- 文件：`public/fonts/bravura.woff2`
- 版权：Copyright © 2019, Steinberg Media Technologies GmbH
- Reserved Font Name: "Bravura"
- 许可：SIL Open Font License, Version 1.1
- 完整许可与版权声明：`licenses/Bravura-OFL.txt`
- 说明：Bravura 仅用于五线谱 SMuFL 字形渲染，不单独售卖。

## 4. 运行时与开发依赖

- Tone.js 15.1.22 — MIT License
- VexFlow 5.11.0 — MIT License（其发行包内附带 Bravura 许可文本）
- TypeScript 5.9.3 — Apache License 2.0（仅开发期）
- Vite 5.4.21 — MIT License（仅开发期）
- esbuild 0.21.5 — MIT License（仅开发期）
- 其余传递依赖见 `package-lock.json` 及各包内 LICENSE 文件。
```

随后准备 `licenses/` 目录：

```bash
mkdir -p licenses
cp node_modules/vexflow/licenses/Bravura.txt licenses/Bravura-OFL.txt
```

再手动放入两份 Creative Commons 法律文本（从官方链接下载纯文本或 HTML 保存）：

- `licenses/CC-BY-NC-4.0.txt`：<https://creativecommons.org/licenses/by-nc/4.0/legalcode>
- `licenses/CC0-1.0.txt`：<https://creativecommons.org/publicdomain/zero/1.0/legalcode>

### 4.3 README 需要补的段落

在 `README.md` 末尾「开发、编译与维护」之后增加：

```markdown
## 授权

- 本项目原创代码与文档采用 [MIT License](LICENSE)。
- 内置示例 MIDI `public/examples/whispering-from-december-1-8.mid` 为作者原创，同样采用 MIT License。
- 采样电钢采样来自 Jeff Learman 的 jRhodes3d，采用 CC BY-NC 4.0，**仅限非商业使用**；商业使用需另行授权。
- FM 电钢琴采样来自 FreePats FM Piano 1（作者 Roberto），采用 CC0 1.0。
- 乐谱字体 Bravura 采用 SIL OFL 1.1。
- 完整来源、文件清单与许可文本见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 与 `licenses/` 目录。
```

同时把「快速开始」改成公开仓库可直接复制的通用步骤（当前版本写死了 `/Applications/ChordFlow-mac` 与 `.app`）。建议：

````markdown
## 快速开始（从源码运行）

环境要求：Node.js 18+（Apple Silicon Mac 请安装 arm64 版）与 Chrome / Edge（Web MIDI 需要 Chromium 内核浏览器）。

```bash
git clone https://github.com/<你的用户名>/chordflow.git
cd chordflow
npm install
npm run dev -- --port 5191 --strictPort
```

然后用 Chrome 或 Edge 打开 <http://localhost:5191>。
macOS 也可以继续使用仓库内的 `start.command`（首次可能需要 `chmod +x start.command check-env.command`）。

> 当前仓库为 macOS / 网页版源码；Windows 桌面壳尚未包含在本仓库中。
````

如果之后补入 Windows 壳，再恢复对应的 Windows 启动说明。

### 4.4 可选的仓库门面

- 加 1–2 张界面截图（放 `docs/images/`，在 README 顶部引用），比纯文字更容易让人理解项目。
- 在仓库 About 里填写简介、Topics：`music`、`piano`、`chord-practice`、`midi`、`typescript`、`web-audio`。
- 如果不想让别人提交 PR，可在 Settings → General → Features 关闭 Issues / Pull requests；否则建议保留 Issues 并在 README 加一句反馈方式。

---

## 5. 在 GitHub 创建仓库

1. 登录 GitHub，点右上角 **+ → New repository**。
2. 填写：
   - Owner：你的账号；
   - Repository name：`chordflow`（全小写，简洁）；
   - Description：`本地离线的 MIDI 和弦陪练`（可自行调整）；
   - Visibility：**Public**；
   - **不要勾选** Add a README file / Add .gitignore / Choose a license。因为你本地已经有文件，先创建空仓库，后面直接推送即可。
3. 点击 **Create repository**，复制页面给出的仓库地址，例如：
   `https://github.com/<你的用户名>/chordflow.git`

---

## 6. 本地初始化 Git 并提交

在项目根目录 `/Applications/ChordFlow-mac` 打开终端执行：

```bash
cd /Applications/ChordFlow-mac

# 1. 确认 Git 可用；如果提示找不到，先执行 xcode-select --install
git --version

# 2. 配置提交身份（只需配置一次）
git config --global user.name "你的名字或 GitHub 用户名"
git config --global user.email "你注册 GitHub 的邮箱"

# 3. 初始化主分支
git init -b main

# 4. 把上面的文件都准备好之后，先检查将被忽略的文件
git status --short

# 5. 暂存全部文件
git add .

# 6. 再检查一次暂存清单，确认没有 node_modules、dist、.DS_Store、private/practice.json 等
git status --short

# 7. 首次提交
git commit -m "feat: initial open-source release v2.13.0"
```

如果第 4 步 `git status` 里出现不应该提交的文件，先补 `.gitignore` 再执行：

```bash
git rm --cached <文件或目录>   # 仅当它已经被 add 进暂存区时执行
```

### 检查暂存内容是否干净

提交前建议执行：

```bash
# 查看暂存的文件数量与体积概况
git diff --cached --stat | tail -5

# 确认没有把依赖、构建产物、系统文件提交进去
git ls-files | grep -E '(^|/)(node_modules|dist|release)(/|$)|\.DS_Store$|practice\.json$' || echo "OK：没有发现应忽略的文件"
```

预期结果：只有 `src/`、`scripts/`、`server/`、`public/`、`samples-src/`、`docs/`、根目录配置与说明文件、`.gitignore`、`LICENSE`、`THIRD_PARTY_NOTICES.md`、`licenses/` 等，约 38 MB。

---

## 7. 推送到 GitHub

### 方式 A：命令行（推荐）

先登录授权，推荐安装 GitHub CLI：

```bash
# 如果已装 Homebrew
brew install gh

# 登录并授权 Git 使用 GitHub 凭据
gh auth login
# 依次选择：GitHub.com → HTTPS → Yes（配置 git 凭据）→ 浏览器登录
```

然后关联远程仓库并推送：

```bash
git remote add origin https://github.com/<你的用户名>/chordflow.git
git push -u origin main
```

如果没有安装 `gh`，也可以在 GitHub 网页 **Settings → Developer settings → Personal access tokens** 生成 Fine-grained token（权限至少给该仓库的 `Contents: Read and write`），执行 `git push` 时用户名填 GitHub 用户名、密码填 token。不要把 token 写进任何文件或提交历史里。

### 方式 B：GitHub Desktop（不想敲命令时）

1. 安装并登录 GitHub Desktop。
2. 停在第 6 节之前、先不要手动 `git init`；在 GitHub Desktop 选择 **File → Add local repository**，选中 `/Applications/ChordFlow-mac`，按提示创建 Git 仓库。
3. 在左侧确认变更清单里没有 `node_modules/`、`dist/`、`.DS_Store`。
4. 填提交说明，点 **Commit to main**。
5. 点 **Publish repository**，Repository name 填 `chordflow`，取消勾选 **Keep this code private**（公开），发布。

---

## 8. 推送后的验证

1. 刷新 GitHub 仓库页面，确认：
   - 文件列表没有 `node_modules`、`dist`、`.DS_Store`；
   - 仓库主页右侧显示 **MIT license**（因为根目录有 `LICENSE`）；
   - `THIRD_PARTY_NOTICES.md`、`licenses/` 都在；
   - `public/samples/` 下 4 个文件都在，且 GitHub 页面没有把大文件拒收。
2. 换一个目录做“陌生人克隆测试”：

```bash
cd /tmp
git clone https://github.com/<你的用户名>/chordflow.git chordflow-test
cd chordflow-test
npm ci
npm run build
```

   `npm run build` 会执行类型检查、进行/节奏/品质/i18n/自由识别校验与打包。`npm run check:visual` 依赖本地 5191 服务与无头浏览器，属于可选验证，不在 `build` 里。
3. 测试完删除 `/tmp/chordflow-test`。

---

## 9. 发布第一个版本（Tag / Release）

推荐给首个公开版本打标签，和 `package.json` 的 `2.13.0` 对齐：

```bash
cd /Applications/ChordFlow-mac
git tag -a v2.13.0 -m "ChordFlow v2.13.0"
git push origin v2.13.0
```

然后在 GitHub 仓库页面 **Releases → Draft a new release**：

- Choose a tag：`v2.13.0`；
- Release title：`v2.13.0`；
- 说明：从 `CHANGELOG.md` 的 `[2.13.0]` 摘要一段即可，不用整篇复制；
- 附件：如果只托管源码，选择默认的 auto-generated source zip 即可；**不要**把本机的 `node_modules/`、`dist/`、个人数据或 `.app` 启动器随便塞进去。若以后发布构建包，务必同时附带 `THIRD_PARTY_NOTICES.md` 与 `LICENSE`、`licenses/`，并在说明里写清“含 CC BY-NC 采样，仅限非商业使用”。

---

## 10. 后续维护约定

- 日常改动用分支：`git switch -c fix/xxx`，改完合并回 `main`。
- 每次改动同步更新 `CHANGELOG.md`（按项目现有规范）；版本号只改 `package.json` 的 `version`，并同步 `CHANGELOG.md`、`docs.html` 与程序坞壳版本（按 `docs/开发编译规范.md §1`）。
- 不要把 `practice.json`、个人截图、临时探测脚本、日志提交进仓库。
- 改到采样、字体、依赖时，同步检查 `THIRD_PARTY_NOTICES.md` 与 `licenses/`。
- 不想公开某段历史时，应在首次推送前处理；一旦推送到公开仓库，历史里的文件会被别人 clone 到，删除当前文件并不能清除历史。

---

## 11. 常见坑

1. **把“CC 协议”当成统一开源协议**：本项目的采样是 CC BY-NC 4.0（非商业）+ CC0，二者义务不同；前者必须署名并注明修改，且不能商用。
2. **把 `public/fonts/bravura.woff2` 当系统字体忽略**：它是随仓库分发的 OFL 字体，必须保留 `licenses/Bravura-OFL.txt`。
3. **只改 README 不改源码里的路径**：`README.md` 里 `/Applications/ChordFlow-mac`、`/Applications/ChordFlow.app` 是作者本机路径，公开前要改成 clone 后的通用命令；`docs/开发编译规范.md` 里的内部路径至少注明“示例路径”。
4. **Windows 说明与仓库内容不一致**：当前目录没有 Windows 壳与 `start.bat`，README 要么改说明，要么补源码，避免用户 clone 后找不到文件。
5. **过了很久才发现提交了 `node_modules/` 或 `dist/`**：`.gitignore` 要在 `git add .` 之前写好，并在提交前用 `git status --short` 核对。
6. **忘记在说明里写示例 MIDI 归属**：`public/examples/whispering-from-december-1-8.mid` 是你原创，可放心公开；注明“作者原创、随项目 MIT”即可。
7. **想一键开 GitHub Pages**：当前项目静态资源使用根路径 `/fonts`、`/samples`，并有本地 Node 静态托管与 API 落盘逻辑；直接开 Pages 可能出现资源 404。要部署在线演示需改 Vite `base`、资源路径和 404 fallback，建议先把源码托管与 Release 做好，再单独处理在线演示。

---

## 12. 公开前最终检查清单

- [ ] 已注册 GitHub 并开启两步验证
- [ ] 已创建空仓库 `chordflow`（Public，未初始化 README/.gitignore/LICENSE）
- [ ] `.gitignore` 已创建，`node_modules/`、`dist/`、`.DS_Store`、`practice.json` 不会被提交
- [ ] `LICENSE` 已创建，版权人姓名/笔名已替换
- [ ] `THIRD_PARTY_NOTICES.md` 已补全 jRhodes3d 与 FreePats 的来源页面 URL、署名、许可与修改说明
- [ ] `licenses/Bravura-OFL.txt` 已从 `node_modules/vexflow/licenses/Bravura.txt` 复制
- [ ] `licenses/CC-BY-NC-4.0.txt`、`licenses/CC0-1.0.txt` 已放入
- [x] `public/examples/whispering-from-december-1-8.mid` 为作者原创，可在 README 授权段落注明随项目 MIT
- [ ] README 快速开始已改成 clone + `npm install` + `npm run dev` 通用写法，并说明 Windows 壳是否包含
- [ ] `docs/开发编译规范.md` 里的本机路径已注明示例或替换
- [ ] `git status --short` 检查通过，首次提交完成
- [ ] 已推送到 `main`，并用 `/tmp` 克隆执行 `npm ci && npm run build` 验证通过
- [ ] 已打 `v2.13.0` 标签并创建首个 Release
