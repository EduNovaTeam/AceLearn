# Third-party notices

AceLearn bundles the open-source components below. Exact versions are pinned by `package-lock.json` and
`frontend/package-lock.json`; each package's own LICENSE and NOTICE files in `node_modules` are authoritative.

## Desktop shell and local server

| Component | License | Source |
| --- | --- | --- |
| Electron (includes Chromium and Node.js; their notices ship as `LICENSES.chromium.html` and `LICENSE` in every build) | MIT | https://github.com/electron/electron |
| electron-updater and builder-util-runtime | MIT | https://github.com/electron-userland/electron-builder |
| Hono, @hono/node-server | MIT | https://github.com/honojs/hono · https://github.com/honojs/node-server |
| Vercel AI SDK (`ai`, `@ai-sdk/openai-compatible`) | Apache-2.0 | https://github.com/vercel/ai |
| Zod | MIT | https://github.com/colinhacks/zod |

## User interface

| Component | License | Source |
| --- | --- | --- |
| Vue, vue-router, vue-i18n | MIT | https://github.com/vuejs/core · https://github.com/vuejs/router · https://github.com/intlify/vue-i18n |
| Naive UI, vfonts | MIT | https://github.com/tusen-ai/naive-ui · https://github.com/07akioni/vfonts |
| xicons (`@vicons/ionicons5`, Ionicons 5 icons) | MIT | https://github.com/07akioni/xicons · https://github.com/ionic-team/ionicons |
| PDF.js (`pdfjs-dist`) | Apache-2.0 | https://github.com/mozilla/pdf.js |
| vue-office (`@vue-office/pptx`, `@vue-office/docx`) | MIT | https://github.com/501351981/vue-office |
| modern-screenshot | MIT | https://github.com/qq15725/modern-screenshot |
| markdown-it and plugins (abbr, container, deflist, emoji, footnote, front-matter, ins, mark, sub, sup, task-lists), markdown-it-cjk-friendly | MIT | https://github.com/markdown-it/markdown-it · https://github.com/tats-u/markdown-cjk-friendly |
| KaTeX (with the mhchem extension), @vscode/markdown-it-katex | MIT | https://github.com/KaTeX/KaTeX · https://github.com/microsoft/vscode-markdown-it-katex |
| Mermaid | MIT | https://github.com/mermaid-js/mermaid |
| Mermaid's dependencies: D3 modules, dagre, khroma, marked, roughjs, robust-predicates and others | MIT / ISC / BSD-3-Clause / Unlicense | see `frontend/package-lock.json` |
| Chevrotain (used by Mermaid) | Apache-2.0 | https://github.com/Chevrotain/chevrotain |
| Cytoscape.js and layouts (used by Mermaid) | MIT | https://github.com/cytoscape/cytoscape.js |
| ELK.js (`elkjs`, used by Mermaid's elk layout; dual-licensed, used under GPL-3.0-or-later) | EPL-2.0 or GPL-3.0-or-later | https://github.com/kieler/elkjs |
| highlight.js | BSD-3-Clause | https://github.com/highlightjs/highlight.js |
| DOMPurify | MPL-2.0 or Apache-2.0 | https://github.com/cure53/DOMPurify |
| axios | MIT | https://github.com/axios/axios |

PDF.js static assets (worker, CMaps, standard fonts, WASM) and its Apache-2.0 LICENSE are copied to
`frontend/public/pdfjs` when the frontend dependencies are installed. The PDF text-layer styles are taken from
`pdfjs-dist/web/pdf_viewer.css` (Apache-2.0).

## Development and tests (not shipped)

Vite, Vitest, @vue/test-utils, jsdom, esbuild, tsx, TypeScript, ESLint, typescript-eslint, electron-builder (MIT);
Playwright (Apache-2.0); pdf-lib (MIT).
