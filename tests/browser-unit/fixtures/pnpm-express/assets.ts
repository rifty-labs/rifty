import { copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildWorkbenchWorkerGraph } from '../../../../tools/publishing/build-workbench-assets.mjs';

// The Vite dev graph loads thousands of modules for each pnpm Worker.
// Serve the production ESM graph from a fresh, Vite-ignored directory.
export async function assets(outdir: string) {
  const { workerResult, entryOutputs, wasmSources } = await buildWorkbenchWorkerGraph({
    outdir,
    includeNoCoiToolchain: false,
    footer: '',
  });
  for (const file of workerResult.outputFiles) writeFileSync(file.path, file.contents);
  for (const [name, source] of Object.entries(wasmSources))
    copyFileSync(source, join(outdir, name));
  const base = `/@fs${outdir.replaceAll('\\', '/')}/`;
  return {
    workers: {
      owner: base + entryOutputs['owner-worker'],
      kernel: base + entryOutputs['kernel-worker'],
      node: base + entryOutputs['node-worker'],
      devServer: base + entryOutputs['dev-server-worker'],
      typescript: base + entryOutputs['typescript-worker'],
    },
    wasm: { sqlite: `${base}sql-wasm.wasm` },
  };
}
