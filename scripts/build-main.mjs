// Bundles the Electron main process (and the local server it starts) into dist-electron/main.js.
// Runtime dependencies are inlined, so the packaged app needs no node_modules.
import { build } from 'esbuild';

await build({
  entryPoints: ['src/main/main.ts'],
  outfile: 'dist-electron/main.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: ['electron'],
  tsconfig: 'tsconfig.json',
  // Some bundled CommonJS dependencies call require() for Node built-ins.
  banner: { js: "import { createRequire as __deckrushRequire } from 'node:module'; const require = __deckrushRequire(import.meta.url);" },
  logLevel: 'info',
});
