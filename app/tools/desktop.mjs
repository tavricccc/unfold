import { build } from 'esbuild';

const options = { bundle: true, platform: 'node', target: 'node22', format: 'cjs', logLevel: 'info' };
await build({
  ...options, entryPoints: ['sidecar/agent.ts'], outfile: 'out/agent.cjs',
  // The SDK resolves its CLI relative to the module URL, including in a CJS bundle.
  define: { 'import.meta.url': 'agentUrl' },
  banner: { js: "const agentUrl = require('node:url').pathToFileURL(__filename).href;" },
});
if (!process.argv.includes('--agent')) {
  await build({
    ...options, entryPoints: ['electron/main.ts', 'electron/preload.ts', 'tests/smoke.ts'],
    outdir: 'out', outbase: '.', entryNames: '[name]', outExtension: { '.js': '.cjs' },
    define: { 'process.env.UNFOLD_CONTEST': JSON.stringify(process.argv.includes('--contest') ? '1' : '0') },
    external: ['electron', 'electron-updater', 'bufferutil', 'utf-8-validate'],
  });
}
