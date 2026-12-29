# 第三方素材与许可声明

本仓库原创代码与文档采用根目录 [`LICENSE`](LICENSE) 中的 MIT 许可。
下列第三方素材适用各自原始许可，不受 MIT 许可影响；如有冲突，以本文件及 `licenses/` 目录中的对应许可文本为准。

## 1. 采样电钢（jRhodes3d）

- 原始名称：jRhodes3d
- 原始乐器：1977 Fender Rhodes Mark I Stage 73
- 作者：Jeff Learman
- 来源页面：<https://sfzinstruments.github.io/pianos/jrhodes3d>
- 许可：Creative Commons Attribution-NonCommercial 4.0 International（CC BY-NC 4.0）
- 许可链接：<https://creativecommons.org/licenses/by-nc/4.0/>
- 完整法律文本：[`licenses/CC-BY-NC-4.0.txt`](licenses/CC-BY-NC-4.0.txt)
- 本仓库中的文件：
  - `samples-src/rhodes/`：原始 ogg 采样（65 个）
  - `public/samples/rhodes-d84adada61.pack`：由源采样重新打包的整包
  - `public/samples/rhodes.json`：打包索引
- 修改说明：原始 ogg 采样被重新打包为带哈希的整包与索引，用于浏览器一次加载。
- 限制：**仅限非商业使用**。将本采样重新打包为商业音源，或用于商业产品或商业分发，需另行取得原作者的授权。

## 2. FM 电钢（FreePats FM Piano 1）

- 原始名称：FM Piano 1
- 作者：Roberto（FreePats）
- 来源页面：<https://freepats.zenvoid.org/ElectricPiano/synthesized-piano.html>
- 许可：CC0 1.0 Universal（公共领域）
- 许可链接：<https://creativecommons.org/publicdomain/zero/1.0/>
- 完整法律文本：[`licenses/CC0-1.0.txt`](licenses/CC0-1.0.txt)
- 本仓库中的文件：
  - `samples-src/dx7/`：原始 ogg 采样（36 个）
  - `public/samples/dx7-d86de86b00.pack`：重新打包的整包
  - `public/samples/dx7.json`：打包索引
- 修改说明：原始 ogg 采样被重新打包为带哈希的整包与索引。

## 3. 乐谱字体（Bravura）

- 文件：`public/fonts/bravura.woff2`
- 版权：Copyright © 2019, Steinberg Media Technologies GmbH
- Reserved Font Name："Bravura"
- 许可：SIL Open Font License, Version 1.1
- 完整许可与版权声明：[`licenses/Bravura-OFL.txt`](licenses/Bravura-OFL.txt)
- 说明：Bravura 仅用于五线谱 SMuFL 字形渲染，不单独售卖。

## 4. 运行时与开发依赖

以下依赖的源码不直接包含在本仓库中（`node_modules/` 不入库），通过 `package-lock.json` 安装：

- Tone.js 15.1.22 — MIT License
- VexFlow 5.11.0 — MIT License（其发行包内附带 Bravura 许可文本）
- TypeScript 5.9.3 — Apache License 2.0（仅开发期）
- Vite 5.4.21 — MIT License（仅开发期）
- esbuild 0.21.5 — MIT License（仅开发期）
- 其余传递依赖见 `package-lock.json` 及各包内 LICENSE 文件。

如果发布构建产物（`dist/` 或桌面安装包），请一并附带本声明与 `licenses/` 目录，或在应用内“关于 / 授权”页面展示。