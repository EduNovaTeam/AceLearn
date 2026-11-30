# DeckRush

DeckRush 是一个在本机运行的课件速读工具：打开一份 PDF、PowerPoint（.pptx）或 Word（.docx）课件，逐页生成讲解，并针对当前页提问。它是单用户的桌面应用，不需要注册账号，课件和学习记录只保存在你的电脑上。

*DeckRush is a local, single-user desktop app for speed-reading courseware (PDF, PPTX, DOCX): page-by-page explanations and page-bound Q&A with the OpenAI-compatible model you configure. No account, no cloud storage.*

源代码：<https://github.com/professor-lee/DeckRush>

## 功能

- **三栏学习区**：每页讲解 | 文件预览 | 对话。两侧栏可拖动改宽、收起，宽度与收起状态会被记住。
- **文件预览**：整份课件纵向排列，Ctrl/⌘ + 滚轮或捏合缩放（20%～400%），点击左下角页码可跳页；离预览区中心最近的页就是当前聚焦页。
- **逐页讲解**：点「讲解本页」流式生成本页讲解（Markdown + LaTeX 公式），可停止、可重新讲解。
- **页内提问**：问题绑定当前页；在预览或讲解中选中文字点「引用」，最多 4 段引用随问题一起发送。模型需要更多上下文时可以读取前后最多 5 页的文字（工具调用，最多两次请求）。
- **会话**：每份课件一个会话，侧栏可新建、搜索（按会话名、文件名和对话内容）、改名、两步确认删除；重新打开会回到离开时的页。
- **长对话**：历史超过预算时自动压缩更早的轮次，保留最近几轮原文。
- **学习记忆**：从提问里逐步记下你的背景、目标、偏好（画像）和正在做的事（记忆片段），之后讲解和回答会参考它们；提问时模型也可以直接记下或查找。在「设置 → 学习记忆」里可以查看、修改、停用画像条目，删除记忆片段，也可以整体关闭记录或使用。
- **思考过程**：开启思考的模型在对话中回答时，思考过程随回答保存，在回答上方折叠为「思考过程」，点开即可查看；每页讲解不显示思考过程。
- **界面**：中文 / English（可跟随系统），18 套主题。讲解和回答的语言跟随界面语言。

## 下载与运行

DeckRush 不需要安装：

| 系统 | 文件 | 运行方式 |
| --- | --- | --- |
| Windows 10 / 11（x64） | `DeckRush-<版本>-win-x64-portable.exe` | 双击运行 |
| macOS（Apple 芯片 / Intel） | `DeckRush-<版本>-mac-arm64.zip` / `-mac-x64.zip` | 解压后打开 `DeckRush.app` |
| Linux（x64） | `DeckRush-<版本>-linux-x86_64.AppImage` | `chmod +x` 后运行 |

目前的发行包**没有代码签名**，第一次打开时系统会拦截：

- **Windows**：出现「Windows 已保护你的电脑」时，点「更多信息」→「仍要运行」。
- **macOS**：提示无法打开时，到「系统设置 → 隐私与安全性」，在页面下方点「仍要打开」。

## 配置模型

首次使用前，在左下角「设置 → 模型」中填写**默认模型**：

- **接口地址**：OpenAI 兼容接口的前缀，通常以 `/v1` 结尾（不要填完整的 `/chat/completions`）。
- **API Key**：默认显示为圆点，点眼睛图标可以查看。
- **模型**、**上下文窗口**、**思考强度**（可选）。

点「添加模型」可以再配置任意多个模型（各自的接口地址、Key 与模型），然后在「功能模型」里用下拉框为讲解、提问、上下文压缩、记忆提取、记忆整理分别选择，不选则使用默认模型。

讲解会把当前页的截图发给模型，因此用于讲解的模型最好支持图像输入。也可以使用本机的模型服务（例如在 Ollama 中运行一个视觉模型），这样整个过程都不离开你的电脑。

### 能力开关

每个模型都有「支持图片输入」「支持工具调用」两个开关，默认开启，模型不支持时关闭即可；「上下文压缩」在「设置 → 模型」、两个记忆开关在「设置 → 学习记忆」，都是全局开关：

| 开关 | 关闭后 |
| --- | --- |
| 支持图片输入（按模型） | 只发送页面文字，不发送截图；扫描版课件将无法讲解 |
| 支持工具调用（按模型） | 提问时直接附带前后页的文字，只请求一次模型；模型也不能直接记下或查找学习记忆 |
| 上下文压缩（全局） | 不再压缩历史，只保留预算内最近的完整问答 |
| 记录学习记忆（全局） | 不再从对话中提取记忆，模型也不能新增、修改或删除记忆；已有记忆保留 |
| 回答时参考学习记忆（全局） | 讲解和回答不再带上已有记忆，模型也不能查找记忆 |

## 数据与隐私

- 课件原件、会话、讲解与对话（含对话中模型的思考过程）、学习记忆、设置（含 API Key）都只保存在本机的数据目录中；API Key 以明文存放在本机数据库里，只在设置界面中按需显示。
- 只有在你点击「讲解本页」或发送问题时，才会把所需的页面文字、截图、对话历史和相关的学习记忆发送给你配置的模型接口；开启记录学习记忆时，应用还会在后台把积累的对话交给「记忆提取」「记忆整理」所选的模型来整理记忆。
- 应用内的服务只监听本机回环地址（127.0.0.1），并拒绝来自其他网页的请求。

数据目录：

| 系统 | 默认位置 |
| --- | --- |
| Windows | `%APPDATA%\DeckRush` |
| macOS | `~/Library/Application Support/DeckRush` |
| Linux | `~/.config/DeckRush` |

**便携模式**：在程序旁边新建一个名为 `data` 的文件夹，DeckRush 就会把数据存在那里（例如放在 U 盘里随身携带）。Windows 是 `.exe` 所在的文件夹，Linux 是 `.AppImage` 所在的文件夹，macOS 是 `DeckRush.app` 所在的文件夹。macOS 上请先用访达把 DeckRush.app 从「下载」移到别的位置再打开，否则系统会在一个临时位置运行它，旁边的 `data` 文件夹不会生效。

也可以用 `--data-dir <路径>` 参数或 `DECKRUSH_DATA_DIR` 环境变量指定数据目录。

## 开发

需要 Node.js 24.15 或更高版本（`node:sqlite`）和 npm。

```bash
npm ci
npm run install:web      # 安装 frontend/ 的依赖（同时复制 PDF.js 资源）
npm run dev              # 本地服务：http://127.0.0.1:3000，数据在 ./.data
npm run dev:web          # 另开终端：界面开发服务器 http://127.0.0.1:5180（/api 代理到 3000）
```

打包与运行桌面应用：

```bash
npm run build            # 构建界面（frontend/dist）与主进程（dist-electron/）
npm start                # 用 Electron 打开
npm run dist             # 生成当前系统的发行包到 release/
```

结构：`frontend/` 是界面（Vue 3 + Vite + Naive UI），`src/server/` 是本地服务（Hono + `node:sqlite`），`src/main/` 是 Electron 主进程。主进程启动本地服务并在窗口中打开它；`npm run dev` 用的是同一个服务。

## 验证

```bash
npm run typecheck
npm run lint
npm test                 # 服务端与主进程（Vitest）
npm run test:web         # 界面组件与逻辑（Vitest）
npx playwright install chromium
npm run test:e2e         # 浏览器验收，使用确定性的模型替身，不需要真实密钥
```

用真实模型验收（讲解、带工具与不带工具的提问、开启思考后的思考过程、学习记忆写入、英文界面、关闭图片输入）。密钥只通过环境变量传入，不要写进仓库：

```bash
E2E_REAL_MODEL=1 E2E_MODEL_BASE_URL=https://<接口>/v1 E2E_MODEL_ID=<模型> E2E_MODEL_API_KEY=<密钥> npm run test:e2e
```

模型的实际输出保存在 `test-results/browser/` 下对应用例的目录里；测试数据目录 `test-results/e2e-data/` 中的数据库会含有该密钥，用完请删除。

## 许可证

Copyright (C) 2026 白鞋油 (professor-lee)

本项目以 [GNU Affero General Public License v3.0 only](LICENSE) 发布。第三方组件的许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
