import { build } from 'esbuild';
import { mkdir, copyFile } from 'node:fs/promises';
await mkdir('dist', { recursive: true });
await build({
  entryPoints: ['src/worker.mjs', 'src/mcp.mjs'],
  outdir: '.',
  outExtension: { '.js': '.mjs' },
  platform: 'node',
  target: 'node22',
  format: 'esm',
  bundle: true,
  banner: { js: "import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);" },
  external: ['bufferutil', 'utf-8-validate'],
});
for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.txt', 'orca-plugin.json', 'panel.tsx', 'worker.mjs', 'mcp.mjs'])
  await copyFile(file, 'dist/' + file);
