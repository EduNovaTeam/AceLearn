<h1 align="center"><img src="build/icon.svg" width="112" alt="AceLearn"/><br>AceLearn</h1>

<p align="center">
	<a href="https://suxue.pro"><strong>尝试我们的Web版，包含更多的功能与更方便的使用体验！<br>Try our Web version for more features and a more convenient experience!</strong></a>
</p>

<p align="center">
	<a href="README.md">English</a>
	&nbsp;&nbsp;&nbsp;|&nbsp;&nbsp;&nbsp;
	<a href="README_zh.md">简体中文</a>
</p>

<p align="center" style="color:gray;">
	本机运行的单用户课件速读工具：PDF、PPTX、DOCX、Markdown 逐页讲解，按页提问。
</p>

<p align="center">
	<img src="https://img.shields.io/badge/Language-TypeScript-3178c6?logo=typescript&logoColor=white" alt="TypeScript">
	<img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-informational?logo=electron&logoColor=white" alt="Platform">
	<img src="https://img.shields.io/badge/License-AGPL--3.0-blue?logo=opensourceinitiative&logoColor=white" alt="License">
	<img src="https://img.shields.io/github/stars/EduNovaTeam/AceLearn?style=flat&label=Stars&color=FFC700&logo=github&logoColor=white" alt="Stars">
	<img src="https://img.shields.io/github/forks/EduNovaTeam/AceLearn?style=flat&label=Forks&color=60adff&logo=git-fork&logoColor=white" alt="Forks">
	<img src="https://img.shields.io/github/v/release/EduNovaTeam/AceLearn?color=32cd32&label=Release&logo=github-actions&logoColor=white" alt="Release">
	<img src="https://img.shields.io/github/last-commit/EduNovaTeam/AceLearn?color=rebeccapurple&logo=git&logoColor=white" alt="Last Commit">
	<img src="https://img.shields.io/github/commit-activity/m/EduNovaTeam/AceLearn?style=flat&color=FF69B4&logo=github&logoColor=white" alt="Commit Activity">
	<img src="https://img.shields.io/github/languages/code-size/EduNovaTeam/AceLearn?style=flat&color=blueviolet&logo=github&logoColor=white" alt="Code Size">
</p>

## 项目概述

AceLearn 是一个在本机运行的课件速读桌面应用。
打开一份 PDF、PowerPoint（`.pptx`）或 Word（`.docx`）课件后，学习区分为三栏：

- **讲解栏**：流式生成当前聚焦页的讲解，每页一份；
- **文件预览**：整份课件纵向排列，可缩放、可跳页；
- **对话栏**：提问绑定当前页，可引用页面或讲解中的文字。

不需要注册账号，也没有云端存储：课件、会话与学习记忆都保存在本机的数据目录中。网络访问仅限你配置的模型接口、启动时的 GitHub 版本检查、经你确认后的 Windows 安装包下载，以及开启联网搜索后你选定的搜索服务（见[数据与隐私](#数据与隐私)）。

> 每次发出的请求会把页面文字、页面截图、对话历史和相关的学习记忆发送给模型服务商。接入云端模型前请先读[数据与隐私](#数据与隐私)。

## 应用截图

<p align="center" width="100%">
	<img src="docs/screenshots/workspace.png" width="45%" alt="学习区：讲解、预览与对话">
	&nbsp;
	<img src="docs/screenshots/thinking.png" width="45%" alt="展开思考过程的回答">
	<br><sub>学习区——本页讲解、文件预览与针对本页的提问；回答上方展开的思考过程</sub>
</p>

<p align="center" width="100%">
	<img src="docs/screenshots/memory.png" width="45%" alt="设置：学习记忆">
	&nbsp;
	<img src="docs/screenshots/dark-theme.png" width="45%" alt="Rosé Pine Moon 主题下的学习区">
	<br><sub>「设置 → 学习记忆」中模型记下的画像条目；Rosé Pine Moon 主题</sub>
</p>

## 主要功能

### 阅读

- 支持 PDF、PPTX、DOCX 与 Markdown（`.md`），不限大小，每个会话一份课件；PPT、Word 与 Markdown 在本机渲染
- 桌面版直接打开磁盘上的文件，只记住它的位置，不会复制到数据目录。文件被移动、改名或删除后，会话照常打开、讲解与对话都在，预览区提示并提供「重新选择文件」；再次打开同一个文件会新建一个会话
- 整份课件纵向排列；离预览区中心最近的页就是当前聚焦页，点击某页可固定聚焦
- 缩放比例左侧是**目录**和**查找**。可跳转到 PDF 书签、PPT 幻灯片、Word 标题或 Markdown 的任一级标题。PDF 没有书签或 Word 没有可识别的标题时，目录按页列出。
- **Ctrl/⌘ + F** 在本机查找原文，Enter / Shift + Enter 切换高亮匹配项，Esc 关闭查找。只显示译文时，查找会临时并排显示原文。图片不做 OCR。
- PDF 可直接点击页面中的链接；前进、后退会恢复阅读位置和缩放。左下角支持输入页序号或 `iv` 等页码标签（数字优先按页序号）。
- 支持阅读 PDF 批注、切换图层、保存内嵌附件。填写表单后请在离开课件前另存副本。加密 PDF 每次打开时在本机输入密码，不保存密码。不运行 PDF 内嵌脚本，不自动打开外部目标，也不打开指向其他本地文件的链接。
- Markdown 不分页：聚焦与讲解按标题划分（默认划分到 3 级标题，见「设置 → 阅读」）。文档只读，支持：
  - 公式（`$…$`、`$$…$$`、`\(…\)`、`\[…\]`、化学式 `\ce{…}`）、表格、任务列表、脚注与原始 HTML
  - highlight.js 支持的全部语言的代码高亮，以及按主题配色绘制的 Mermaid 图表
  - YAML Front Matter、`[TOC]` 目录、标题链接（`[…](#标题)`、`{#自定义-id}`）
  - GitHub / Obsidian 提示块（`> [!NOTE]`、可折叠的 `> [!tip]-`）与 `::: tip`、`::: details` 容器
  - Obsidian 双链与嵌入（`[[笔记|别名]]`、`![[图片.png|200]]`）、图片尺寸（`![说明|200](图片.png)`）
  - 文件旁的图片、音频与视频
- 指向其它本地文件的链接会显示，但不能在预览里打开；网页链接在系统浏览器中打开
- Ctrl/⌘ + 滚轮或捏合以指针为中心缩放（20%～400%）；左上角百分比按预览区当前宽度计算，改变窗口或两侧栏宽度只会改这个数字、不改变页面大小，点它按当前宽度重新适配为 100%；点击左下角页码可输入页码跳页
- 两侧栏可拖动改宽、可收起，宽度与收起状态会被记住；「设置 → 阅读」可以关闭任一侧栏

### 讲解

- 点「讲解本页」流式生成当前聚焦页的讲解（Markdown + LaTeX 公式），多页可以同时生成
- 请求带上本页截图与文字（Markdown：该标题及其全部下层内容的原文，不附截图）；可停止、可重新讲解，每页的讲解都会保留
- 讲解栏标题旁的箭头展开全部页面列表：有讲解的页可重新生成，没有讲解的页（置灰）可直接生成
- Markdown 改标题层级后只影响之后生成的讲解；之前的讲解保留，滚动到对应位置仍会显示
- 讲解语言跟随界面语言，不显示模型的思考过程

### 提问

- 每个问题都绑定提问时所在的页（Markdown：当前聚焦的标题；提问带上该标题自身的内容与全部下层标题，下层标题不含内容）
- 对话栏顶部是标签页：每个标签页是一个独立的对话，以第一条提问命名；点「+」新开对话，标签页放不下时可横向滚动。拖动标签页或在聚焦时按 Alt + 左右方向键调整顺序，每份课件分别记住对话顺序。模型只看到当前标签页的问答（讲解各标签页共享），不同标签页可以同时回答；关闭有问答的标签页需要再点一次确认，它的问答会被删除
- 在预览或讲解中选中文字点「引用」，引用随问题一起发送（默认最多 4 段，见「设置 → 对话」）
- 点输入框左侧的截图按钮后学习区变暗，拖动框选任意区域（预览、讲解、对话都可以）并确认，截图作为图片随问题发送（默认每个问题最多 3 张，见「设置 → 对话」）；提问模型不支持图片输入时按钮不可用
- 模型需要更多上下文时，可以通过工具调用读取前后页的文字（默认前后各 5 页，见「设置 → 对话」）；每次提问默认最多调用模型 2 轮，可在同一处调整
- 开启思考的模型回答时，思考过程随回答保存，在回答上方折叠为「思考过程」；调用工具（读前后页、联网搜索、学习记忆）时，思考行显示正在做的事（如「读取第 1 页、第 3 页」「联网搜索：… · 博查 · 找到 5 条」），展开后按发生顺序列在思考文字之间，联网搜索的结果可点击打开来源
- 长对话会自动压缩：历史超过预算时总结更早的轮次，最近几轮保留原文
- 问题与回答均可复制原始文字。编辑已发送的问题时，整行输入区会按原消息的显示顺序带入引用与截图，超宽时整行横向滚动；可新增或悬停删除，再取消或重新发送。固定的本页引用保持原位置，不可删除。原问题及其后续对话作为旧分支保留，通过问题下方的 `< n/m >` 切换。切换不调用模型，继续提问只使用当前分支。
- 模型开始最终回答前，最新问题置顶；最终正文开始后，思考与回答整体置顶，流式增长不吸底。最后一条回答下的圆环无边框，已用部分为主题色，未用部分为主题中的灰色。悬停显示「当前已用 | 上下文窗口 | 占用百分比」；估算值明确标注，不是所有请求的累计用量。

### 翻译

- 文件预览右下角的翻译按钮：点击翻译课件，再点隐藏译文；指针停在按钮上会展开选项：**展示原文**、**源语言**（自动检测或 20 种语言之一）、**翻译成**（系统语言或指定语言）
- 开启「展示原文」时预览区分成两列，左列原件、右列译文；关闭后译文显示在原文的位置
- PDF 的译文按原文周围的颜色覆盖在页面上；PPT、Word 与 Markdown 的译文替换进渲染副本，保留字体、颜色、项目符号与标题锚点。Markdown 的标题、紧凑与嵌套列表、表格单元格、引用与正文都会翻译；代码、公式、图片与链接地址保持原样。图片中的文字不翻译，文字太少的文件按钮不可用
- 只翻译可见页及前后各两页，最多两页同时进行；缓存按原文、源语言和目标语言匹配。自动检测时，纯汉字段落也可能是繁体中文或日语，因此仍可能发送给翻译模型。
- 每批通过校验的译文立即保存；后续失败或中断后，重试只翻译尚未完成的块，已成功部分继续显示。漏项和无效译文不会用原文冒充成功缓存；浏览器兜底只处理未完成块，结果仅保留在内存、不落库。
- 结构化公式（KaTeX / MathML）与明确的 LaTeX 片段保持原样，只翻译周围文字。「设置 → 阅读 → 翻译过滤公式」默认开启，还会跳过高置信度的纯公式文本；含自然语言说明的段落不会整段跳过。已明确保存的关闭设置保持不变。
- 译文中的文字同样可以引用

### 会话

- 每个打开的课件会话是一个标签，可在「设置 → 个性化」选择左侧栏或顶部栏；拖动标签排序，或聚焦标签后用 Alt + 方向键调整。新建、搜索固定在起始端，设置固定在末端。
- 关闭标签会删除该会话的学习记录，不会动课件原件。有讲解或提问记录的标签需要再点一次关闭按钮确认（首击后变为垃圾桶）；移开会取消确认。未使用的标签立即关闭。
- 切换课件时，等待当次正在进行的生成完成并保存，再释放原课件；主动点击停止按钮仍会立即取消。
- 栏的固定／不固定只在「设置 → 个性化 → 隐藏工具栏」中设置，侧边栏和顶部栏都不放隐藏、固定按钮。自动隐藏模式下，鼠标移到左侧或顶部边缘可唤出浮层，Ctrl/⌘ + B 也只临时显示／收起，不改变固定设置。顶部栏最左侧保留 Logo，标签顺序与布局偏好会被记住。
- 重新打开会话会回到离开时的页；打开「设置 → 通用 → 启动时恢复上次的会话」（默认关闭）后，启动时直接回到上次关闭时停留的会话
- 在「设置 → 个性化 → 界面文字大小」中，拖动滑条选择 12、13、14、15 或 16 px（默认 14 px），也可直接输入范围内的数值，最多两位小数。界面字号不影响课件原文或预览缩放。
- 「搜索会话」在独立窗口中打开，可按会话名、课件文件名或消息内容检索。用方向键选择后按回车，或点击结果，在主窗口中打开会话；按 Esc 关闭搜索窗口。
- 「设置 → 通用 → 悬浮提示」默认开启。关闭后，主窗口、设置窗口和搜索窗口都不再显示操作提示；将鼠标悬停在翻译图标上仍可展开翻译选项。

### 键盘快捷键

- 在「设置 → 快捷键」中点击键位，按下新组合即可保存。按 Esc 取消录入，按退格或 Delete 清除。冲突时不会覆盖原操作，也可逐项或全部恢复默认。修改后立即生效，悬浮提示同步更新。
- 以下为默认键位。**Ctrl/⌘ + ,** 打开或聚焦独立设置窗口。**Ctrl + Tab** 与 **Ctrl + Shift + Tab** 按显示顺序循环切换课件，macOS 上也用 Ctrl。
- **Page Up / Page Down** 按页翻阅，Markdown 按章节切换。**Ctrl/⌘ + G** 跳页或打开章节目录。**Ctrl/⌘ + 加号、减号、0** 分别放大、缩小课件和适应预览宽度，不缩放应用界面。
- 在输入框外按 **/** 聚焦提问框；选中文字后按 **Ctrl + Shift + Q** 引用（macOS 为 **⌘ + Shift + U**）。**Ctrl/⌘ + E** 查看当前讲解，没有时请求生成；**Ctrl/⌘ + Shift + T** 切换翻译。两项都可能调用模型。**Ctrl/⌘ + .** 只停止当前对话的回答。

### 学习记忆

- 从提问中逐步记下你是谁——背景、目标、偏好（画像）——以及你正在做的事（记忆片段）
- 讲解和回答会参考相关记忆；回答问题时模型也可以直接记下或查找记忆
- 「设置 → 学习记忆」中的「用户画像」和「记忆片段」可分别折叠；折叠不删除数据，也不改变记忆或个性化开关。
- 「设置 → 学习记忆」可修改、停用、恢复或回滚画像条目，查看或解除证据，删除记忆片段。自动整理不会覆盖手动修改，也不会重新启用已停用的偏好。
- 记录记忆与使用记忆是两个独立开关（见[能力开关](#能力开关)）

### 界面

- 界面语言：中文 / English，或跟随系统
- 18 套主题，默认 Rosé Pine Dawn
- 「设置 → 个性化 → 课件使用主题配色」（BETA，默认关闭）：PDF、PPT、Word 页面按当前主题的底色和文字色显示。深色主题下明暗反转、色相保留（红仍是红）；不到半页的图片保持原样，更大的图片、背景与图表跟着变；深色主题下本来就是深色的页保持原样。发给模型的页面图片仍是原色，随提问附上的截图则是屏幕上看到的样子。Markdown 始终使用主题配色
- 外部链接在系统浏览器中打开

## 安装

### 发行包

可从 [GitHub Releases](https://github.com/EduNovaTeam/AceLearn/releases) 下载发行包，保留便携版并额外提供 Windows 安装版。v0.1.3 及以前的发行包保留原文件名 `DeckRush`，之后的构建使用 `AceLearn`。

| 系统 | 文件 | 运行方式 |
| --- | --- | --- |
| Windows 10 / 11（x64） | `AceLearn-<版本>-win-x64-portable.exe` | 双击运行 |
| Windows 10 / 11（x64），安装版 | `AceLearn-<版本>-win-x64-setup.exe` | 为当前用户或所有用户安装 |
| macOS（Apple 芯片 / Intel） | `AceLearn-<版本>-mac-arm64.zip` / `-mac-x64.zip` | 解压后打开 `AceLearn.app` |
| Linux（x64） | `AceLearn-<版本>-linux-x86_64.AppImage` | `chmod +x` 后运行 |

每个版本都附带 `SHA256SUMS`，可用来校验下载的文件（例如 `sha256sum --check --ignore-missing SHA256SUMS`）。

发行包**没有代码签名**，第一次打开时系统会拦截：

- **Windows**：出现「Windows 已保护你的电脑」时，点「更多信息」→「仍要运行」。
- **macOS**：提示无法打开时，到「系统设置 → 隐私与安全性」，在页面下方点「仍要打开」。

### 更新版本

从 v0.2.0 起，Windows NSIS 安装版在启动时检查官方 GitHub Releases，恢复上次会话时也会提示。发现更新的正式版本后，可选择「更新版本」或「稍后提醒」。更新时先显示下载进度，等待当前生成与翻译完成并保存，然后关闭 AceLearn，由安装器替换原安装目录中的程序文件。安装器显示安装进度，完成后展示「更新完成」窗口，点击「开始使用」以原数据目录启动新版。

未经确认不会下载安装包或执行安装；「稍后提醒」推迟至下次启动，下载失败可以重试。更新会校验发布文件的 SHA-512，但仍没有代码签名，Windows 可能继续要求授权。0.2.0 之前的版本需要先手动安装新版 NSIS 包。Windows 便携版、macOS 与 Linux 仍在新建会话页显示 Release 链接，由用户手动更新。

### 从系统打开文件

在文件管理器中用 AceLearn 打开 PDF、PPTX、DOCX、MD 或 Markdown 文件，或使用「文件 → 打开…」/ Ctrl/⌘ + O。每次明确打开都会新建会话，同一文件也不例外。多文件按顺序打开，某个文件失败不会丢弃其余文件；打开文件本身不会调用模型。

Windows 安装版与 macOS 应用声明支持的文档类型；Windows 便携版可在「打开方式」中手动选择。Linux 在「文件」菜单中明确安装或移除桌面集成，请将 AppImage 放在稳定位置。集成只把 AceLearn 加为可选应用，不更改默认阅读器。

### 从源码构建

```bash
git clone https://github.com/EduNovaTeam/AceLearn.git
cd AceLearn
npm ci
npm run install:web   # 安装 frontend/ 的依赖（同时复制 PDF.js 资源）
npm run dist          # 生成当前系统的发行包到 release/
```

### 环境要求

- 构建：Node.js 24.15 或更高版本（`node:sqlite`）和 npm
- 运行发行包：无需其它依赖，Electron 已随包附带
- 一个 OpenAI 兼容的模型接口；用于讲解的模型最好支持图像输入。使用本机的模型服务（例如在 Ollama 中运行一个视觉模型）时，整个过程都不离开你的电脑

## 首次运行与数据目录

首次使用前，在左下角「设置 → 模型」中填写默认模型，再讲解或提问。

数据目录按以下顺序取第一个可用的：

1. 命令行参数 `--data-dir <路径>`
2. 环境变量 `DECKRUSH_DATA_DIR`
3. **便携模式**：程序旁边名为 `data` 的文件夹——Windows 是 `.exe` 所在文件夹，Linux 是 `.AppImage` 所在文件夹，macOS 是 `AceLearn.app` 所在文件夹
4. 系统默认位置：

| 系统 | 默认位置 |
| --- | --- |
| Windows | `%APPDATA%\AceLearn` |
| macOS | `~/Library/Application Support/AceLearn` |
| Linux | `~/.config/AceLearn` |

从 DeckRush 升级时，如果原 `DeckRush` 目录有数据库、同级 `AceLearn` 目录还没有数据库，应用会继续使用原目录，不搬动文件。原有的 `DECKRUSH_*` 环境变量仍然有效。

在 macOS 上使用便携模式时，请先用访达把 `AceLearn.app` 从「下载」移到别的位置再打开，否则系统会在一个临时位置运行它，旁边的 `data` 文件夹不会生效。

数据目录中包含：

- `deckrush.db`：SQLite 数据库，保存会话、讲解与对话（含模型的思考过程）、译文、学习记忆和设置（含 API Key）
- `documents/`：0.1.2 之前上传的课件，以及开发时在浏览器里打开的课件（桌面版现在只记录每份课件的位置）
- `attachments/`：随提问发送的截图（随会话删除；没有发出的截图在下次启动时清理）
- `browser/`：窗口的浏览器配置
- `port`：上次使用的本地端口，再次启动时沿用，以保留窗口缓存的主题与语言

## 配置

### 模型

「设置 → 模型」中有一个**默认模型**，还可以点「添加模型」配置任意多个模型，每个模型包含：

| 字段 | 说明 |
| --- | --- |
| 接口地址 | OpenAI 兼容接口的前缀，通常以 `/v1` 结尾（不要填完整的 `/chat/completions`） |
| API Key | 默认显示为圆点，点眼睛图标可以查看 |
| 模型 | 接口要求的完整模型 ID，包含 `Qwen/` 等必要前缀，按原样发送 |
| 上下文窗口 | 历史与压缩使用的 token 预算 |
| 思考强度 | 可选；`none` 表示不请求思考，其余档位按模型支持程度发送 |
| 支持图片输入 | 默认开启；纯文本模型请关闭 |
| 支持工具调用 | 默认开启；不支持工具调用的模型请关闭 |

在「功能模型」中，每个功能都可以用下拉框另选模型。每个功能默认使用默认模型；选择的模型未填写接口地址或模型时，同样使用默认模型：

| 功能 | 用途 |
| --- | --- |
| 讲解 | 「讲解本页」 |
| 提问 | 对话栏中的回答 |
| 上下文压缩 | 总结更早的轮次 |
| 记忆提取 | 把积累的对话整理为记忆候选 |
| 记忆整理 | 把候选合并进用户画像 |
| 翻译 | 文件预览中的一键翻译 |

### 对话

在「设置 → 对话」中调整每次提问的上下文和调用上限：

| 设置项 | 默认值 | 范围 |
| --- | --- | --- |
| 课件上下文范围（聚焦页之前 / 之后的页数） | 5 / 5 | 各 0～20 |
| 课件图片范围（聚焦页之前 / 之后的页数） | 0 / 0 | 各 0～对应的课件上下文范围 |
| 每个问题最多截图 | 3 | 1～10 |
| 每个问题最多引用 | 4 | 1～20 |
| Agent 最大调用轮数 | 2 | 1～10 |

每次模型调用算一轮，同一轮可调用多个工具。最后一轮只回答，不再调用工具；模型可以提前作答。设为 1 时直接附带前后页文字，不调用工具。修改从下次提问生效，不影响「讲解本页」或截断后的续写。

「讲解本页」取前后各最多 5 页。优先保留当前页材料和手动附加的截图，再按输入预算补充邻页文字与图片。部分模型接口还限制单次请求的图片数量。

提问时，「课件图片范围」控制临近页截图，0 / 0 表示不增加临近页图片。只有大模型主动通过 `read_pages` 读取、且位于此范围内的页面，才按需生成截图并与文字一起发送。两侧分别以对应的课件上下文范围为上限，输入超限或缩小上下文范围时均自动收窄。未开启图片输入的模型及 Markdown 课件仍只读取文字；手动附加的问题截图另行设置。

当模型达到输出上限（`finish_reason` 为 `length`），应用会尝试接着写完同一条回答或讲解。若开启了上下文压缩，会先尝试压缩历史；续写前还会确认已有正文能放入上下文。默认最多续写两次（`CHAT_OUTPUT_CONTINUATIONS`，0 表示不续写）。达到次数上限或剩余空间不足时，保留已有正文；提问的回答标记为「已停止」，未完成的讲解不会覆盖上一份完整讲解。

### 阅读

「设置 → 阅读」：

| 设置项 | 默认值 |
| --- | --- |
| 显示讲解栏 | 开 |
| 显示对话栏 | 开 |
| Markdown 标题层级（聚焦与讲解按标题划分到第几级） | 3（1～6） |
| 翻译时跳过纯公式文本 | 开 |

「设置 → 通用 → 启动时恢复上次的会话」（默认关闭）：启动时回到上次关闭时停留的会话。Windows NSIS 安装版在这里也会弹出更新提示；其它包的新版本链接仍只在新建会话页显示。

### 搜索

「设置 → 搜索」：

| 设置项 | 默认值 |
| --- | --- |
| 联网搜索 | 关 |
| 搜索服务与顺序 | 博查 → Tavily → Brave Search → Exa → DeepSeek（整组和单项均可折叠；拖动服务标题或聚焦后按 ↑ / ↓ 排序） |
| 每次搜索结果数 | 5（1～10） |
| 各服务的 API Key | 空；每个服务各存一份 |

开启后，提问时模型可以按需联网搜索课件之外的资料，并在回答中用链接标明来源。每次搜索按列表从上到下尝试：没填 API Key 的服务跳过，一个服务出错（网络、密钥、额度、超时）就换下一个。只有总开关开启、至少一个服务填了 API Key、提问模型支持工具调用时才会提供搜索；关闭时模型看不到搜索工具。

### 能力开关

| 开关 | 关闭后 |
| --- | --- |
| 支持图片输入（按模型） | 只发送页面文字，不发送页面截图；扫描版课件将无法讲解，提问时也不能附带截图 |
| 支持工具调用（按模型） | 提问时直接附带前后页的文字，只请求一次模型；模型也不能直接记下或查找学习记忆 |
| 上下文压缩（设置 → 模型） | 不再压缩历史，只保留预算内最近的完整问答 |
| 记录学习记忆（设置 → 学习记忆） | 不再从对话中提取记忆，模型也不能新增、修改或删除记忆；已有记忆保留 |
| 回答时参考学习记忆（设置 → 学习记忆） | 讲解和回答不再带上已有记忆，模型也不能查找记忆 |
| 联网搜索（设置 → 搜索） | 不向模型提供搜索，不连接任何搜索服务 |

## 数据与隐私

- 课件原件、会话、讲解与对话（含模型的思考过程）、截图、学习记忆、设置（含 API Key）都只保存在本机的数据目录中；API Key 以明文存放在本机数据库里，只在设置界面中按需显示。
- 只有在你点击「讲解本页」、发送问题或开启翻译时，才会把所需的页面文字、页面截图、问题附带的截图、对话历史和相关的学习记忆发送给你配置的模型接口，翻译只发送所翻译页面上的文字；开启记录学习记忆时，应用还会在后台把积累的对话交给「记忆提取」「记忆整理」所选的模型来整理记忆。
- 应用内的服务只监听本机回环地址（127.0.0.1），并拒绝来自其他网页的请求。
- 桌面版启动时检查 GitHub 上的 AceLearn 官方版本，不发送课件、对话、设置、API Key 或持久化安装标识（GitHub 能看到你的 IP 地址）。Windows NSIS 安装版读取版本元数据并弹出更新提示，只有选择「更新版本」后才从 GitHub 下载安装包并应用更新；其它包在新建会话页提供 Release 链接。启动检查失败时保持安静；关闭提示后，本次启动期间刷新窗口也不会再提醒或自动安装。
- 开启联网搜索后，模型在回答问题时可以发起搜索：每次只把模型写的搜索词（可能含有问题或课件里的词语）和你填写的 API Key 发给所选的搜索服务（博查 `api.bocha.cn`、Tavily `api.tavily.com`、Brave `api.search.brave.com`、Exa `api.exa.ai`、DeepSeek `api.deepseek.com`），不发送课件文件、页面图片或截图，也不会打开或下载搜索结果中的网页。

## 说明

- 命令行：`--data-dir <路径>` 指定数据目录；文档路径或本地 `file://` URL 会作为新会话打开。
- 环境变量：`DECKRUSH_DATA_DIR`（数据目录）；`DECKRUSH_MODEL_BASE_URL`、`DECKRUSH_MODEL_ID`、`DECKRUSH_MODEL_API_KEY` 只在默认模型的接口地址仍为空时用来补齐；`MODEL_TIMEOUT_MS`（默认 `120000`）、`MODEL_OUTPUT_TOKENS`（默认 `4096`）与 `MODEL_EXPLAIN_OUTPUT_TOKENS` 限制模型请求。
- 同一个数据目录只运行一个实例；再次启动会把已打开的窗口切到前台，并在其中打开传入的文档。
- 发行包覆盖 Windows x64、macOS arm64 / x64 与 Linux x64。

## 技术栈

- 桌面外壳：Electron，用 electron-builder 打包（Windows 便携版与 NSIS 安装版、macOS zip、Linux AppImage）
- 本地服务：Hono + `node:sqlite`；课件原件存为文件
- 模型调用：Vercel AI SDK（`@ai-sdk/openai-compatible`）+ Zod
- 界面：Vue 3 + Vite + Naive UI + vue-i18n，Ionicons 5 图标
- 文档：PDF.js；PPTX / DOCX 用 vue-office 渲染，页面截图用 modern-screenshot
- Markdown：markdown-it + KaTeX + highlight.js，经 DOMPurify 净化
- 测试：Vitest、@vue/test-utils、Playwright

## 开发

```bash
npm ci
npm run install:web   # 安装 frontend/ 的依赖（同时复制 PDF.js 资源）
npm run dev           # 本地服务：http://127.0.0.1:3000，数据在 ./.data
npm run dev:web       # 另开终端：界面开发服务器 http://127.0.0.1:5180（/api 代理到 3000）
```

```bash
npm run build         # 构建界面（frontend/dist）与主进程（dist-electron/）
npm start             # 用 Electron 打开
npm run dist          # 生成当前系统的发行包到 release/
```

`frontend/` 是界面，`src/server/` 是本地服务，`src/main/` 是 Electron 主进程；主进程启动本地服务并在窗口中打开它，`npm run dev` 用的是同一个服务。`npm run dev` 还会读取 `DECKRUSH_PORT`、`DECKRUSH_STATIC_DIR` 与 `DECKRUSH_ALLOWED_ORIGINS`。

```bash
npm run typecheck
npm run lint
npm test                        # 服务端与主进程（Vitest）
npm run test:web                # 界面组件与逻辑（Vitest）
npx playwright install chromium
npm run test:e2e                # 浏览器验收，使用确定性的模型替身，不需要真实密钥
```

真实模型验收覆盖讲解、带工具与不带工具的提问、思考过程、学习记忆、英文界面与关闭图片输入。密钥只通过环境变量传入：

```bash
E2E_REAL_MODEL=1 E2E_MODEL_BASE_URL=https://<接口>/v1 E2E_MODEL_ID=<模型> E2E_MODEL_API_KEY=<密钥> npm run test:e2e
```

模型的实际输出保存在 `test-results/browser/` 下；测试数据目录 `test-results/e2e-data/` 中的数据库会含有该密钥，用完请删除。

每次推送到 `main` 和每个 PR 都会运行 CI：`check.yml` 执行类型检查、lint、构建并打一个未封装的 Linux 包；`test.yml` 在 Linux、Windows、macOS 上运行服务端测试，再在 Linux 上运行界面测试与浏览器验收。

发版时先用 `npm version <x.y.z> --no-git-tag-version` 设置版本号，提交到 `main`，再推送标签 `v<x.y.z>`。`release.yml` 核对版本与 main 祖先关系、运行两套检查，构建三平台发行包并连同 `SHA256SUMS` 发布。Windows 还会附带 `latest.yml`，其中记录 NSIS 安装包名与 SHA-512，用于应用内更新。手动运行工作流只保留这些构建产物，不发布。

## 许可证

Copyright (C) 2026 白鞋油 (professor-lee)

AceLearn 以 [AGPL-3.0-only](LICENSE) 发布。

第三方组件及其许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

---
## Star History

[![Star History Chart](https://api.star-history.com/image?repos=EduNovaTeam/AceLearn&type=date&legend=top-left)](https://www.star-history.com/?repos=EduNovaTeam%2FAceLearn&type=date&legend=top-left)
