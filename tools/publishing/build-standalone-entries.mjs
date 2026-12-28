// Entries built alone, after tsup's split build (ADR-0622 2026-12-28): a module two tsup entries
// share is a chunk both import, and a host's esbuild then gives the importer its runtime chunk, one
// request ahead of the importer's own `import()`s. A standalone entry is its module's second file, so
// the other entry keeps the module inline. It imports nothing (asserted): what it imported would be a
// second copy beside tsup's chunks, a second module instance.
import { build } from 'esbuild';

/** @param {Record<string, string>} entries dist name → source, as tsup's `entry`. */
export async function buildStandaloneEntries(entries) {
  const { metafile } = await build({
    entryPoints: entries,
    outdir: 'dist',
    bundle: true,
    format: 'esm',
    target: 'es2022',
    sourcemap: true,
    metafile: true,
    logLevel: 'error',
  });
  const inputs = Object.keys(metafile.inputs);
  const sources = Object.values(entries);
  const imported = inputs.filter((input) => !sources.includes(input));
  if (imported.length > 0 || inputs.length !== sources.length)
    throw new Error(`A standalone entry imports ${imported.join(', ')}: it would copy them`);
}
