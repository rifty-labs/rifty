/**
 * Node's stream stack (io's `streams/host.ts`) is not in the no-COI owner's start graph (ADR-0620): the
 * static closure of `NO_COI_START_ENTRIES` in the Workbench's no-COI worker graph, built from sources in
 * memory. The repoint states the same rule: a file in that closure imports `@riftydev/io/internal/primitives`,
 * not the root. Browser lanes prove it on the served graph (set spec, packed proof); this reds in the
 * static stage, before them.
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  NO_COI_START_ENTRIES,
  NO_COI_WORKER_ENTRIES,
  buildWorkbenchWorkerGraph,
} from '../publishing/build-workbench-assets.mjs';

const ROOT = 'packages/io/src/index.ts';
const STREAMS = 'packages/io/src/streams/host.ts';

/** `[]`, or the start-graph files that bring the stream stack: root importers (else its own importers). */
export async function noCoiStartStreamImporters({ plugins } = {}) {
  const { inputs } = (
    await buildWorkbenchWorkerGraph({
      outdir: resolve('packages/workbench/dist/assets'),
      entries: NO_COI_WORKER_ENTRIES,
      plugins,
    })
  ).workerResult.metafile;
  const statics = (file) =>
    inputs[file].imports.filter((edge) => edge.kind === 'import-statement' && !edge.external);
  const closure = new Set();
  const pending = NO_COI_START_ENTRIES.map((name) => `packages/workbench/src/workers/${name}.ts`);
  while (pending.length > 0) {
    const file = pending.pop();
    if (closure.has(file) || !inputs[file]) continue;
    closure.add(file);
    for (const edge of statics(file)) pending.push(edge.path);
  }
  if (!closure.has(STREAMS)) return [];
  const importersOf = (target) =>
    [...closure].filter((file) => statics(file).some((edge) => edge.path === target)).sort();
  const viaRoot = importersOf(ROOT);
  return viaRoot.length > 0 ? viaRoot : importersOf(STREAMS);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = await noCoiStartStreamImporters();
  if (files.length > 0) {
    console.error(
      `Node's stream stack is in the no-COI owner's start graph (ADR-0620). These files import the root \`@riftydev/io\` inside it; import \`@riftydev/io/internal/primitives\` (no stream value) instead:\n${files.map((file) => `  ${file}`).join('\n')}`,
    );
    process.exit(1);
  }
  console.log('no-COI start graph: no Node stream stack');
}
