import { build } from 'esbuild'

await build({
  entryPoints: { 'case-sharing': 'server/case-sharing/handler.ts', 'raw-import': 'server/raw-import/handler.ts' },
  bundle: true, platform: 'node', format: 'esm', target: 'node22', external: ['firebase/firestore'],
  outdir: 'server/generated', outExtension: { '.js': '.mjs' },
})
