#!/usr/bin/env node
/**
 * The packed stock no-COI Worker entry (`packages/workbench/dist/no-coi-toolchain-worker.js`)
 * imports nothing statically and exports nothing; its `import()`s are files of the same `dist`
 * (ADR-0622 2026-12-28). A static import or an export puts a host's esbuild runtime chunk in the
 * entry's closure whenever the host's graph holds CommonJS: one request ahead of the owner's and the
 * child's `import()`, a file the bench's stage totals do not show (it is fetched in the start set
 * either way). Reads `build:libs`' output.
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildSync } from 'esbuild';

const ENTRY = 'packages/workbench/dist/no-coi-toolchain-worker.js';

/** @returns {string[]} what the file at `path` does that a Worker entry built like stock's must not. */
export function entryFaults(path) {
  const { metafile } = buildSync({
    entryPoints: [path],
    bundle: false,
    format: 'esm',
    outdir: '/out',
    metafile: true,
    write: false,
    logLevel: 'error',
  });
  const [output] = Object.values(metafile.outputs);
  const faults = output.imports
    .filter(({ kind }) => kind !== 'dynamic-import')
    .map(({ path: target, kind }) => `${kind} ${target}`);
  if (output.exports.length > 0) faults.push(`export ${output.exports.join(', ')}`);
  for (const { path: target, kind } of output.imports)
    if (kind === 'dynamic-import' && !existsSync(join(dirname(path), target)))
      faults.push(`import() of ${target}, not a file of its dist`);
  return faults;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const faults = entryFaults(ENTRY);
  if (faults.length > 0) {
    console.error(`${ENTRY}:\n${faults.map((fault) => `  ${fault}`).join('\n')}`);
    process.exit(1);
  }
  console.log(`${ENTRY}: no static import, no export`);
}
