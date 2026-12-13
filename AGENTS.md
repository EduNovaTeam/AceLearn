# Maintainer and AI agent rules

AceLearn is a single-user, local desktop app. Read the relevant code before changing it, reuse existing helpers,
components, theme tokens and API wrappers, and ask the maintainer instead of guessing product, data or visual decisions.

## Layout

- `src/server/` — local HTTP server (Hono on `@hono/node-server`, `node:sqlite`). `src/server/index.ts` starts it; `src/server/dev.ts` is the standalone dev/test entry.
- `src/lib/` — request validation and teaching rules shared by the server.
- `src/main/` — Electron main process: data directory, local server, window, OS document-open queue, opt-in desktop integration, and the sandboxed preload bridge for screenshots, file paths, queued documents and update checks.
- `frontend/` — Vue 3 + Vite (JavaScript) + Naive UI app. Pages and components reach the server only through `frontend/src/api/`.
- `tests/` — Vitest for server and main (`tests/server`, `tests/main`), Playwright browser acceptance (`tests/e2e`, model stand-in `tests/e2e/provider.mjs`). Frontend tests live in `frontend/tests`.
- `scripts/build-main.mjs` bundles main + server into `dist-electron/main.js`; runtime libraries are therefore devDependencies.
- `.github/workflows/` — `check.yml` (type check, lint, build, unpacked Linux package), `test.yml` (server tests on Linux/Windows/macOS, interface tests, browser acceptance), `release.yml` (tag `vX.Y.Z` → both gates → Windows/macOS/Linux packages → GitHub Release with `SHA256SUMS`; manual run = dry run).

## Hard rules

- Local only: the server listens on 127.0.0.1, checks `Host`, and rejects foreign `Origin`s on writes. Never add CORS, remote listeners, accounts, telemetry or cloud storage. Outbound requests are limited to: the configured model endpoints; the startup lookup of official GitHub release metadata (`src/main/update.ts`, `src/main/installed-update.ts`), which sends no user data; only after explicit user consent, the Windows NSIS build may download its checksum-verified installer from that release and run it to update the existing installation; and web search (`src/server/search/`), which is off by default and runs only when the user has turned it on in Settings, picked a provider and entered its API Key, the question's model supports tool calls, and the model asks for it. A search sends one HTTPS request to the chosen provider (Bocha, Tavily, Brave, Exa or DeepSeek) with the model-written query (which may contain words from the question or the courseware) and the user's own API Key — never a courseware file, page image or screenshot — and nothing is fetched or downloaded from result pages.
- Model calls happen only when the user asks for an explanation or sends a question, and only to the endpoints configured in Settings. API keys are stored in the local database and returned only to the local settings UI (shown masked until revealed); never log them or send them anywhere else.
- Every model capability stays optional: image input and tool calls are per model configuration, context compaction is global, and the code must keep working with any of them turned off.
- Data lives in the data directory (`deckrush.db`, `documents/`, `attachments/`, Chromium profile in `browser/`). Only an explicit desktop-integration install/remove action may write the app's OS registration outside it; never change the default reader or overwrite unrelated registrations. Courseware stays where the user keeps it: only its path is recorded, and it is read, never written, moved or deleted. Markdown media are confined to the courseware's own folder and media types.
- All user-visible text goes through `t()` with matching zh and en keys. Server error texts stay Chinese in code and get an English entry in `frontend/src/api/ServerTextCatalog.js` (`tests/server-text-catalog.test.ts` enforces it).
- Styling uses Naive UI and the `--nw-*` theme tokens; icons from `@vicons/ionicons5`. No other component or CSS framework.

## Workflow

- Develop on a branch, keep commits focused: `type(scope): 摘要`, body says why, what changed and how it was verified.
- Every change comes with updated or new tests; do not weaken or skip existing ones to make a change pass.
- Before handing over: `npm run typecheck`, `npm run lint`, `npm test`, `npm run test:web`, and `npm run test:e2e` when UI behavior changed.
- Do not commit build or test output (`dist-electron/`, `frontend/dist/`, `release/`, `test-results/`, `.data/`).
- Releases: `npm version <x.y.z> --no-git-tag-version`, commit to `main`, push the tag `v<x.y.z>`. The release workflow refuses tags that differ from `package.json` or are not on `main`.
