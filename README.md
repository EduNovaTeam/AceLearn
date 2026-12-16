<h1 align="center"><img src="build/icon.svg" width="112" alt="AceLearn"/><br>AceLearn</h1>

<p align="center">
	<a href="https://suxue.pro"><strong>Try our Web version for more features and a more convenient experience!<br>尝试我们的Web版，包含更多的功能与更方便的使用体验！</strong></a>
</p>

<p align="center">
	<a href="README.md">English</a>
	&nbsp;&nbsp;&nbsp;|&nbsp;&nbsp;&nbsp;
	<a href="README_zh.md">简体中文</a>
</p>

<p align="center" style="color:gray;">
	A local, single-user courseware speed reader: page-by-page explanations and page-bound Q&A for PDF, PPTX, DOCX and Markdown.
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

## Project Overview

AceLearn is a desktop app for speed-reading courseware on your own computer.
Open a PDF, PowerPoint (`.pptx`) or Word (`.docx`) file and the workspace splits into three columns:

- the **explanation column** — a streamed explanation of the focused page, one per page;
- the **preview** — the whole document laid out vertically, with zoom and page jumps;
- the **chat column** — questions bound to the current page, with quotes from the page or the explanation.

There is no account and no cloud storage: courseware, sessions and learning memory stay in a local data directory. Network access is limited to your configured model, a GitHub release check at startup, Windows installer downloads after your confirmation, and your selected search provider when web search is enabled (see [Privacy](#privacy)).

> The model provider receives the page text, page screenshot, conversation history and relevant learning memory of each request you send. Read [Privacy](#privacy) before pointing AceLearn at a hosted model.

## Screenshots

<p align="center" width="100%">
	<img src="docs/screenshots/workspace.png" width="45%" alt="Workspace: explanation, preview and chat">
	&nbsp;
	<img src="docs/screenshots/thinking.png" width="45%" alt="Chat answer with its reasoning expanded">
	<br><sub>Workspace — page explanation, preview and a question about the page; the model's reasoning expanded above its answer</sub>
</p>

<p align="center" width="100%">
	<img src="docs/screenshots/memory.png" width="45%" alt="Settings: Memory tab">
	&nbsp;
	<img src="docs/screenshots/dark-theme.png" width="45%" alt="Workspace in the Rosé Pine Moon theme">
	<br><sub>Settings → Memory with profile entries the model saved; the Rosé Pine Moon theme</sub>
</p>

## Features

### Reading

- PDF, PPTX, DOCX and Markdown (`.md`) of any size, one file per session; PowerPoint, Word and Markdown files are rendered locally
- The desktop app opens the file where it is and only remembers its location: nothing is copied into the data directory. If the file is moved, renamed or deleted, the session still opens with its explanations and chats, and the preview offers **Choose the file again**. Opening the same file again starts a new session
- The whole document is laid out vertically; the page nearest the centre of the preview is the focused page, and clicking a page pins the focus
- **Outline** and **Find** sit to the left of the zoom percentage. Jump to PDF bookmarks, PowerPoint slides, Word headings or any Markdown heading. When the preview has no recognizable bookmarks or Word headings, use the page list instead.
- **Ctrl/⌘ + F** searches the original text locally. Enter and Shift + Enter cycle through highlighted matches; Esc closes the bar. When only the translation is showing, searching temporarily brings the original back alongside it. Images are not OCRed.
- Follow links in a PDF; back and forward restore the reading position and zoom. The page picker accepts physical page numbers and printed labels such as `iv` (a physical number takes precedence).
- Read PDF notes, switch layers and save embedded attachments from the document menu. Fill in forms and save a separate copy before leaving the document. Passwords are requested locally on each open and are not stored. PDF scripts, automatic external actions and links to other local files are not run.
- Markdown files have no pages: focus and explanations follow headings (down to level 3 by default, see **Settings → Reading**). The file is read-only and renders with:
  - formulas (`$…$`, `$$…$$`, `\(…\)`, `\[…\]`, `\ce{…}` chemistry), tables, task lists, footnotes and raw HTML
  - code highlighting in every language highlight.js knows, and Mermaid diagrams drawn in the theme colours
  - YAML front matter, `[TOC]`, heading links (`[…](#heading)`, `{#custom-id}`)
  - GitHub / Obsidian callouts (`> [!NOTE]`, foldable `> [!tip]-`) and `::: tip` / `::: details` containers
  - Obsidian links and embeds (`[[note|alias]]`, `![[image.png|200]]`), image sizes (`![alt|200](image.png)`)
  - images, audio and video next to the file
- Links to other local files are shown but cannot be opened from the preview; web links open in the system browser
- Ctrl/⌘ + wheel or pinch zooms from 20% to 400% around the pointer; the percentage at the top-left counts against the preview width as it is now, so resizing the window or the side columns only changes that number (pages keep their size) — click it to fit the pages to the current width; clicking the page number in the bottom-left corner jumps to a typed page
- Both side columns can be dragged wider or narrower and collapsed; their widths and collapsed state are remembered. **Settings → Reading** can hide either column

### Explanations

- **Explain this page** streams a Markdown explanation of the focused page, with LaTeX formulas; several pages can be explained at the same time
- The request carries the page screenshot and its text (Markdown: the Markdown source of the heading and everything under it, no screenshot); explanations can be stopped and regenerated, and are kept per page
- The title of the explanation column opens a list of all pages: explained pages can be regenerated, the others (greyed) explained from there
- For Markdown, changing the heading level only affects new explanations; earlier ones stay and still show at their place
- Explanations are written in the interface language and never show the model's reasoning

### Questions

- Every question is bound to the page it was asked on (Markdown: the focused heading; the question carries that heading's text and the headings below it, without their text)
- The chat column has tabs at the top: each tab is a separate conversation, named after its first question. **+** opens a new one; when the tabs do not fit they scroll sideways. Drag a tab or press Alt + Left/Right on a focused tab to reorder conversations. Each courseware session remembers its own order. The model sees only the open tab's questions (explanations are shared by all tabs), and different tabs can answer at the same time. Closing a tab with questions takes a second click and deletes them
- Select text in the preview or in an explanation and click **Quote**; the quotes are sent with the question (4 by default, see **Settings → Chat**)
- The screenshot button on the left of the input box dims the learning area: drag to frame any part of it (the preview, an explanation, the chat) and confirm; the screenshots go with the question as images (3 per question by default, see **Settings → Chat**). The button is disabled when the question model does not accept images
- When the model needs more context it can read the text of the pages before and after the current one through a tool call (5 on each side by default, see **Settings → Chat**), with an adjustable limit of 2 Agent rounds per question by default
- With a thinking model, the reasoning is saved with the answer and shown collapsed above it as **Reasoning**. While the model calls a tool (reading nearby pages, searching the web, learning memory) the row shows what it is doing (for example **Reading page 1, page 3** or **Web search: … · Bocha · 5 results**), and expanding it lists each call in order between the reasoning passages, with clickable web-search results
- Long conversations are compacted: older turns are summarized once the history exceeds its budget, and the latest turns stay verbatim
- Copy the original text of a question or answer. Editing opens a full-width input with the original quotes and screenshots in the same order as the sent message; the attachment row scrolls horizontally when it does not fit. Add new ones or hover to remove them, then cancel or resend. The fixed page reference stays in place and cannot be removed. The original question and its continuation remain on the old branch; use `< n/m >` below the question to switch. Switching does not call a model, and subsequent questions use only the selected branch.
- The latest question stays at the top until final answer text starts; then the reasoning and answer move to the top together without following the streaming tail. The borderless ring below the latest answer shows used context in the theme's primary colour and unused context in its neutral grey. Hover for `used | context window | usage percentage`; estimates are labelled and values are not cumulative request usage.

### Translation

- The translate button at the bottom-right of the preview translates the courseware in place; click it again to hide the translation. Hovering over it opens the options: **Show original**, **Source language** (detect automatically or one of 20 languages) and **Translate to** (the system language or a chosen one)
- With **Show original** on, the preview shows two columns, the original on the left and the translation on the right; with it off, the translation takes the place of the original text
- PDF translations are drawn over the page in the surrounding colours; PowerPoint, Word and Markdown translations replace the text in a copy of the rendered pages or sections, keeping fonts, colours, bullets and heading anchors. Markdown headings, compact and nested lists, table cells, quotes and body text are all translated; code, formulas, images and link targets stay in place. Text inside images is not translated, and the button is disabled for files without enough text
- Only visible pages and up to two on each side are translated, at most two at a time. The cache matches the source text, source language and target language. With automatic detection, a passage written entirely in Han characters can still be sent for translation: it may be Traditional Chinese or Japanese.
- Validated batches are saved immediately. If a later batch fails or is interrupted, retry translates only unfinished blocks and keeps completed translations visible. Missing or invalid model output is not cached as a successful copy of the original. Browser fallback only handles unfinished blocks and remains in memory, not the database.
- Structured formulas (KaTeX / MathML) and explicit LaTeX stay unchanged while surrounding prose is translated. **Settings → Reading → Skip formulas when translating** is on by default and additionally skips high-confidence formula-only text, never entire paragraphs containing explanatory prose. An explicitly saved off setting is retained.
- Translated text can be quoted like the original

### Sessions

- Each open courseware session is a tab. Choose a left sidebar or top bar under **Settings → Personalization**, drag tabs to reorder them, or use Alt + an arrow key on a focused tab. New session and search stay at the beginning; settings stays at the end.
- Closing a tab deletes that session's learning records, never its original file. A tab with explanations or questions needs a second click on the close button (which changes into a trash icon); moving away cancels the confirmation. Unused tabs close immediately.
- Switching courseware lets the current generations finish and saves their results before releasing the previous courseware. The stop button still cancels immediately.
- Only **Settings → Personalization → Hide toolbar** changes whether the bar stays pinned. Neither the sidebar nor the top bar has pin/hide buttons. In auto-hide mode, hover the left or top edge, or use Ctrl/⌘ + B to reveal an overlay temporarily; the shortcut never changes the saved mode. The top bar starts with the logo. Tab order and layout preferences survive a restart.
- Reopening a session returns to the page you left. With **Settings → General → Reopen the last session at startup** (off by default) the app starts on the session it was closed on
- In **Settings → Personalization → Interface text size**, choose 12, 13, 14, 15 or 16 px (default: 14 px), or enter any size in that range with up to two decimal places. This does not change courseware text or preview zoom.
- **Search sessions** opens a separate window. Search by session title, filename or message text. Use the arrow keys and Enter, or click a result, to open it in the reader. Esc closes the search window.
- **Settings → General → Hover hints** is on by default. Turn it off to hide tooltips in all windows. Hovering over Translate still opens the translation controls.

### Keyboard shortcuts

- In **Settings → Shortcuts**, click a binding and press the new combination to save it. Press Esc to cancel or Backspace/Delete to clear it. Conflicts leave existing bindings intact. Restore one or all defaults at any time. Changes apply immediately, including in hover hints.
- The following are defaults. **Ctrl/⌘ + ,** opens or focuses the separate settings window. **Ctrl + Tab** and **Ctrl + Shift + Tab** cycle through courseware tabs in display order, including on macOS.
- **Page Up / Page Down** move by page or Markdown section. **Ctrl/⌘ + G** jumps to a page or opens the section list. **Ctrl/⌘ + +, −, 0** zoom the preview or fit it to width without resizing the interface.
- Press **/** outside an editor to focus the question input. Quote a selection with **Ctrl + Shift + Q** (macOS: **⌘ + Shift + U**). **Ctrl/⌘ + E** shows the current explanation or requests one if missing. **Ctrl/⌘ + Shift + T** toggles translation. Both can make model requests. **Ctrl/⌘ + .** stops only the active conversation’s response.

### Learning memory

- From your questions AceLearn gradually records who you are — background, goals, preferences (the profile) — and what you are working on (memory notes)
- Explanations and answers take the relevant memory into account; while answering a question the model can also save or look up memory directly
- In **Settings → Learning memory**, the learner profile and memory snippets fold independently. Folding does not delete data or change the memory and personalization switches.
- Settings → Memory lists profile entries and memory notes. You can edit, disable, restore or roll back an entry, inspect or unlink evidence and delete notes. Automatic consolidation respects your edits and disabled preferences.
- Recording and using memory are two separate switches (see [Capability switches](#capability-switches))

### Interface

- Interface language: 中文 / English, or follow the system
- 18 themes, Rosé Pine Dawn by default
- **Settings → Personalization → Theme-coloured courseware** (BETA, off by default): PDF, PowerPoint and Word pages take the page and text colours of the current theme. Dark themes flip lightness but keep hues (red stays red). Pictures smaller than half a page keep their colours; larger pictures, backgrounds and charts follow the theme; in dark themes, pages that are already dark stay as designed. Page images sent to the model keep the original colours, while screenshots you attach show what is on screen. Markdown always uses the theme colours
- External links open in the system browser

## Installation

### Prebuilt packages

Download the packages from [GitHub Releases](https://github.com/EduNovaTeam/AceLearn/releases). Portable builds remain available alongside the Windows installer. Packages through v0.1.3 keep their original `DeckRush` filenames; newer builds use `AceLearn`.

| System | File | Run |
| --- | --- | --- |
| Windows 10 / 11 (x64) | `AceLearn-<version>-win-x64-portable.exe` | Double-click |
| Windows 10 / 11 (x64), installer | `AceLearn-<version>-win-x64-setup.exe` | Install for the current user or all users |
| macOS (Apple silicon / Intel) | `AceLearn-<version>-mac-arm64.zip` / `-mac-x64.zip` | Unzip and open `AceLearn.app` |
| Linux (x64) | `AceLearn-<version>-linux-x86_64.AppImage` | `chmod +x`, then run |

Each release also carries `SHA256SUMS` for checking the downloads (for example `sha256sum --check --ignore-missing SHA256SUMS`).

The packages are **not code-signed**, so the first launch is blocked:

- **Windows**: on "Windows protected your PC", click "More info" → "Run anyway".
- **macOS**: when the app cannot be opened, go to System Settings → Privacy & Security and click "Open Anyway" at the bottom of the page.

### Updating

From v0.2.0, the Windows NSIS installation checks official GitHub Releases at startup, including when reopening a session. A newer stable version offers **Update version** or **Remind me later**. Updating shows download progress, waits for the current generation and translation to finish and save, then closes AceLearn so the installer can replace the files in the existing installation directory. The installer shows installation progress and an **Update complete** window; **Start using** launches the updated app with the same data directory.

No installer is downloaded or run without confirmation; **Remind me later** defers until the next launch. Failed downloads can be retried. Updates verify the release's SHA-512 checksum but do not add a code signature; Windows may still ask for permission. Versions before 0.2.0 must first be upgraded manually using the NSIS installer. Portable Windows, macOS and Linux packages retain the release-page notice on the new-session page and manual updates.

### Opening files from the system

Open a PDF, PPTX, DOCX, MD or Markdown file with AceLearn from your file manager, or use **File → Open…** / Ctrl/⌘ + O. Each explicit open creates a new session, even for the same file. Multiple files open in order; a failed file does not discard the remaining ones. Opening a file does not start a model request.

The Windows installer and macOS app declare supported document types. The Windows portable build can be selected manually in **Open with**. On Linux, explicitly install or remove desktop integration from the **File** menu; keep the AppImage in a stable location. Integration registers AceLearn as an available application without changing the default reader.

### Build from source

```bash
git clone https://github.com/EduNovaTeam/AceLearn.git
cd AceLearn
npm ci
npm run install:web   # dependencies of frontend/ (also copies the PDF.js assets)
npm run dist          # package for the current system into release/
```

### Requirements

- Building: Node.js 24.15 or later (`node:sqlite`) and npm
- Running a package: nothing else; Electron ships with it
- An OpenAI-compatible model endpoint; the model used for explanations should accept image input. A local server (for example a vision model in Ollama) keeps everything on your computer

## First Run and Data Directory

On first launch, open Settings (bottom-left) → Model and fill in the default model before explaining or asking.

Data is stored in the first of:

1. `--data-dir <path>` on the command line
2. the `DECKRUSH_DATA_DIR` environment variable
3. **portable mode** — a folder named `data` next to the program: next to the `.exe` on Windows, the `.AppImage` on Linux, or `AceLearn.app` on macOS
4. the system default:

| System | Default location |
| --- | --- |
| Windows | `%APPDATA%\AceLearn` |
| macOS | `~/Library/Application Support/AceLearn` |
| Linux | `~/.config/AceLearn` |

When upgrading from DeckRush, AceLearn continues to use the sibling `DeckRush` data directory if it contains your database and the `AceLearn` directory does not. No files are moved. Existing `DECKRUSH_*` environment settings still work.

For portable mode on macOS, move `AceLearn.app` out of Downloads with Finder before opening it; otherwise macOS runs it from a temporary location and the `data` folder next to it is not found.

The data directory holds:

- `deckrush.db` — SQLite database: sessions, explanations and messages (with the model's reasoning), translations, learning memory and settings (including API keys)
- `documents/` — courseware uploaded before 0.1.2 or opened in a browser during development (the desktop app now only records where each file is)
- `attachments/` — screenshots sent with questions (removed with their session; screenshots never sent are cleaned up on the next start)
- `browser/` — the window's browser profile
- `port` — the last local port, reused so the window keeps its cached theme and language

## Configuration

### Models

Settings → Model holds a **Default model** and any number of additional models (**Add model**), each with:

| Field | Notes |
| --- | --- |
| API base URL | Prefix of the OpenAI-compatible API, usually ending in `/v1` (not the full `/chat/completions`) |
| API key | Hidden as dots; the eye icon reveals it |
| Model | Exact model ID sent to the endpoint, including any required namespace such as `Qwen/` |
| Context window | Token budget used for history and compaction |
| Reasoning effort | Optional; `none` disables thinking, other levels are sent as the model supports them |
| Supports image input | On by default; turn off for text-only models |
| Supports tool calls | On by default; turn off for models without tool calling |

Under **Feature models**, each feature can pick a model from a dropdown. Every feature uses the default model unless you pick another, and a picked model without an API base URL or model id also falls back to the default model:

| Feature | Used for |
| --- | --- |
| Explain | **Explain this page** |
| Question | Answers in the chat column |
| Context compaction | Summarizing older turns |
| Memory extraction | Turning accumulated conversations into memory candidates |
| Memory consolidation | Merging candidates into the profile |
| Translation | Translating the preview |

### Chat

**Settings → Chat** controls the context and limits for each question:

| Setting | Default | Range |
| --- | --- | --- |
| Courseware context (pages before / after the focused page) | 5 / 5 | 0–20 each |
| Courseware image range (pages before / after the focused page) | 0 / 0 | 0 to the corresponding courseware-context limit |
| Screenshots per question | 3 | 1–10 |
| Quotes per question | 4 | 1–20 |
| Maximum Agent rounds | 2 | 1–10 |

Each model call counts as one round and can request multiple tools. The last round is reserved for the answer, but the model can finish earlier. At 1, nearby page text is included directly and no tools are offered. Changes apply to the next question, not to **Explain this page** or continuations of truncated answers.

**Explain this page** considers up to five pages on each side. Current-page material and your screenshots take priority; nearby text and images are included only as the input budget allows. Some model APIs also limit the number of images per request.

For questions, **Courseware image range** controls neighboring-page screenshots: 0 / 0 adds none. Only pages actively requested through `read_pages` and inside this range are rendered and sent as images alongside their text. Each side is clamped to its courseware-context limit, including when that limit is reduced. Models without image input and Markdown courseware keep text-only page reads; explicit question screenshots are a separate setting.

When a model hits its output limit (`finish_reason: length`), AceLearn can continue the same answer or explanation. It compacts older turns if enabled and checks that the partial text fits before continuing. The default limit is two continuations (`CHAT_OUTPUT_CONTINUATIONS`; set to 0 to disable). If the limit or context window prevents completion, the partial text is kept. A question is marked **Stopped**; an incomplete explanation does not replace the last complete one.

### Reading

**Settings → Reading**:

| Setting | Default |
| --- | --- |
| Show the explanation column | on |
| Show the chat column | on |
| Markdown heading depth (focus and explanations follow headings down to this level) | 3 (1–6) |
| Skip formula-only text when translating | on |

**Settings → General → Reopen the last session at startup** (off by default) reopens the session the app was closed on. Windows NSIS update prompts also appear there; other packages show their release-page notice only on the new-session page.

### Search

**Settings → Search**:

| Setting | Default |
| --- | --- |
| Web search | off |
| Search services and order | Bocha → Tavily → Brave Search → Exa → DeepSeek (collapse the group or individual services; drag a header or use ↑ / ↓ to reorder) |
| Results per search | 5 (1–10) |
| API keys | empty; one per service |

When on, the model can search the web for material outside the courseware while answering a question and cites its sources as links. Each search tries the services from top to bottom: services without an API key are skipped, and when one fails (network, key, quota, timeout) the next one is tried. Search is offered only while the switch is on, at least one service has an API key and the question model supports tool calls; when off, the model never sees the search tool.

### Capability switches

| Switch | When off |
| --- | --- |
| Supports image input (per model) | Only page text is sent, no page screenshot; scanned courseware cannot be explained, and questions cannot carry screenshots |
| Supports tool calls (per model) | Nearby pages' text is attached to the question and the model is called once; the model cannot save or look up memory |
| Context compaction (Settings → Model) | History is no longer summarized; only the latest complete turns within budget are kept |
| Record learning memory (Settings → Memory) | No memory is extracted from conversations, and the model cannot add, edit or delete memory; existing memory is kept |
| Use learning memory in answers (Settings → Memory) | Explanations and answers no longer include memory, and the model cannot look it up |
| Web search (Settings → Search) | No search is offered to the model and no search service is contacted |

## Privacy

- Courseware, sessions, explanations and messages (with the model's reasoning), screenshots, learning memory and settings (including API keys) stay in the local data directory. API keys are stored in plain text in the local database and shown in Settings only on request.
- Data leaves your computer only when you click **Explain this page**, send a question or turn on translation: the page text, page screenshot, the screenshots attached to the question, conversation history and relevant learning memory go to the model endpoint you configured, and translation sends only the text of the pages it translates. While recording learning memory is on, accumulated conversations are also sent in the background to the models chosen for memory extraction and consolidation.
- The app's local server listens on the loopback address (127.0.0.1) only and rejects requests from other web pages.
- At startup the desktop app checks official AceLearn releases on GitHub; the request contains no courseware, messages, settings, API keys or persistent installation identifier (GitHub sees your IP address). Windows NSIS installations read release metadata and offer an update dialog; only **Update version** authorizes downloading the installer from GitHub and applying it. Other packages link to the release page from the new-session page. Failed startup checks stay silent; dismissing the prompt lasts until the next launch, even across window reloads, and never schedules installation on exit.
- With web search on, the model may search while answering a question: each search sends only the query the model writes (which may contain words from your question or the courseware) and your API key to the chosen service (Bocha `api.bocha.cn`, Tavily `api.tavily.com`, Brave `api.search.brave.com`, Exa `api.exa.ai`, DeepSeek `api.deepseek.com`). Courseware files, page images and screenshots are never sent, and result pages are never opened or downloaded.

## Notes

- Command line: `--data-dir <path>` selects the data directory; document paths or local `file://` URLs open as new sessions.
- Environment variables: `DECKRUSH_DATA_DIR` (data directory); `DECKRUSH_MODEL_BASE_URL`, `DECKRUSH_MODEL_ID` and `DECKRUSH_MODEL_API_KEY` fill in the default model only while its base URL is still empty; `MODEL_TIMEOUT_MS` (default `120000`), `MODEL_OUTPUT_TOKENS` (default `4096`) and `MODEL_EXPLAIN_OUTPUT_TOKENS` limit model requests.
- One instance runs per data directory; launching again with the same directory brings the existing window to the front and opens any supplied documents there.
- Packages are produced for Windows x64, macOS arm64 / x64 and Linux x64.

## Tech Stack

- Desktop shell: Electron, packaged with electron-builder (Windows portable and NSIS installer, macOS zip, Linux AppImage)
- Local server: Hono + `node:sqlite`; courseware files stored on disk
- Model calls: Vercel AI SDK (`@ai-sdk/openai-compatible`) + Zod
- Interface: Vue 3 + Vite + Naive UI + vue-i18n, Ionicons 5
- Documents: PDF.js; vue-office for PPTX / DOCX, modern-screenshot for their page images
- Markdown: markdown-it + KaTeX + highlight.js, sanitized with DOMPurify
- Tests: Vitest, @vue/test-utils, Playwright

## Development

```bash
npm ci
npm run install:web   # dependencies of frontend/ (also copies the PDF.js assets)
npm run dev           # local server on http://127.0.0.1:3000, data in ./.data
npm run dev:web       # in another terminal: UI dev server on http://127.0.0.1:5180 (/api proxied to 3000)
```

```bash
npm run build         # UI (frontend/dist) and main process (dist-electron/)
npm start             # open with Electron
npm run dist          # package for the current system into release/
```

`frontend/` is the interface, `src/server/` the local server and `src/main/` the Electron main process, which starts the server and opens it in a window; `npm run dev` runs the same server. `npm run dev` also reads `DECKRUSH_PORT`, `DECKRUSH_STATIC_DIR` and `DECKRUSH_ALLOWED_ORIGINS`.

```bash
npm run typecheck
npm run lint
npm test                        # server and main process (Vitest)
npm run test:web                # interface components and logic (Vitest)
npx playwright install chromium
npm run test:e2e                # browser acceptance against a deterministic model stand-in; no real key needed
```

The real-model acceptance test covers explanations, questions with and without tools, reasoning, learning memory, the English interface and text-only requests. Pass the key through the environment only:

```bash
E2E_REAL_MODEL=1 E2E_MODEL_BASE_URL=https://<endpoint>/v1 E2E_MODEL_ID=<model> E2E_MODEL_API_KEY=<key> npm run test:e2e
```

The model's output is saved under `test-results/browser/`; the database in `test-results/e2e-data/` then contains the key, so delete it afterwards.

CI runs on every push to `main` and every pull request: `check.yml` runs the type check, lint, build and an unpacked Linux package; `test.yml` runs the server tests on Linux, Windows and macOS, then the interface tests and the browser acceptance tests on Linux.

To release, set the new version with `npm version <x.y.z> --no-git-tag-version`, commit it to `main` and push the tag `v<x.y.z>`. `release.yml` checks the version and main ancestry, runs both gates, and publishes the Windows, macOS and Linux packages with `SHA256SUMS`. Windows releases also include `latest.yml` with the NSIS installer name and SHA-512 checksum for in-app updates. A manual workflow run keeps these files as artifacts without publishing.

## License

Copyright (C) 2026 白鞋油 (professor-lee)

AceLearn is licensed under [AGPL-3.0-only](LICENSE).

Third-party components and their licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

---
## Star History

[![Star History Chart](https://api.star-history.com/image?repos=EduNovaTeam/AceLearn&type=date&legend=top-left)](https://www.star-history.com/?repos=EduNovaTeam%2FAceLearn&type=date&legend=top-left)
