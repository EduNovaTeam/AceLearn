// Copies the PDF.js worker, CMaps, standard fonts and WASM into public/pdfjs so
// both `vite dev` and the built bundle serve them from the same origin (no CDN).
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const pdfRoot = dirname(require.resolve('pdfjs-dist/package.json'))
const target = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'pdfjs')
await mkdir(target, { recursive: true })
await cp(join(pdfRoot, 'build', 'pdf.worker.min.mjs'), join(target, 'pdf.worker.min.mjs'))
for (const name of ['cmaps', 'standard_fonts', 'wasm']) {
  await cp(join(pdfRoot, name), join(target, name), { recursive: true })
}
// The viewer also styles generic names like .sidebar and .dialog. Scope its form,
// annotation, rotation and XFA rules to PDF pages rather than the application shell.
const viewer = await readFile(join(pdfRoot, 'web', 'pdf_viewer.css'), 'utf8')
await writeFile(join(target, 'viewer.css'), `@scope (.pdf-page) {\n${viewer.replaceAll(':root', ':scope')}\n}\n`)
await cp(join(pdfRoot, 'web', 'images'), join(target, 'images'), { recursive: true })
await cp(join(pdfRoot, 'LICENSE'), join(target, 'LICENSE'))
