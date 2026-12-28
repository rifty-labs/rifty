#!/usr/bin/env node
/**
 * Stock's no-COI Worker entry, as published, imports nothing statically and exports nothing; its
 * `import()`s are files beside it (ADR-0622 2026-12-28): in `dist` (what a host bundles: a static
 * import or an export there puts the host's esbuild runtime chunk in the entry's closure whenever the
 * host's graph holds CommonJS) and in `dist/assets` (the graph built from sources, where that chunk is
 * already an import). Either is a request ahead of the owner's and the child's `import()`, which the
 * bench's stage totals do not show (the file is fetched in the start set either way). Reads
 * `build:libs`' output.
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';

const ENTRIES = [
  'packages/workbench/dist/no-coi-toolchain-worker.js',
  'packages/workbench/dist/assets/no-coi-toolchain-worker.js',
];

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
  const stages = output.imports.filter(({ kind }) => kind === 'dynamic-import');
  if (stages.length === 0) faults.push('no import(): it starts neither realm');
  for (const { path: target } of stages)
    if (!target.startsWith('./') || !existsSync(join(dirname(path), target)))
      faults.push(`import() of ${target}, not a file of its dist`);
  return faults;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let failed = false;
  for (const entry of ENTRIES) {
    const faults = entryFaults(entry);
    if (faults.length > 0) {
      failed = true;
      console.error(`${entry}:\n${faults.map((fault) => `  ${fault}`).join('\n')}`);
    } else console.log(`${entry}: no static import, no export`);
  }
  if (failed) process.exit(1);
}
