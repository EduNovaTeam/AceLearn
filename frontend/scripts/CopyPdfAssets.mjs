// Copies the PDF.js worker, CMaps, standard fonts and WASM into public/pdfjs so
// both `vite dev` and the built bundle serve them from the same origin (no CDN).
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { cp, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const pdfRoot = dirname(require.resolve('pdfjs-dist/package.json'))
const target = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'pdfjs')
await mkdir(target, { recursive: true })
await cp(join(pdfRoot, 'build', 'pdf.worker.min.mjs'), join(target, 'pdf.worker.min.mjs'))
for (const name of ['cmaps', 'standard_fonts', 'wasm']) {
  await cp(join(pdfRoot, name), join(target, name), { recursive: true })
}
await cp(join(pdfRoot, 'LICENSE'), join(target, 'LICENSE'))
