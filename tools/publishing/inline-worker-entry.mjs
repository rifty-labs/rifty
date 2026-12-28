// esbuild plugin: Worker entries built as one file (ADR-0622 2026-12-28), in the asset builder's
// `dist/assets`. esbuild gives every chunk that holds a file with `export` a static import of its
// runtime chunk (with CommonJS anywhere in the graph): a request ahead of the entry's own
// `import()`s, in every realm the entry starts. tsup's `dist` has the entry in one file without it:
// no CommonJS in that graph (packages are external), no other entry shares the entry's modules
// (`check:no-coi-worker-entry` reads both). An entry's static imports are inlined into it and its
// `import()`s left to the outer build under their own specifiers, so they land on the outer graph's
// chunks; the outer build minifies, targets and maps the returned text. What it inlines imports
// nothing (asserted): more would copy a graph the outer build holds.
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** The entries built as one file: stock's no-COI Worker entry, whose `startNoCoiWorker` the set imports. */
export const ONE_FILE_WORKER_ENTRIES = Object.freeze([
  'packages/workbench/src/workers/no-coi-toolchain-worker.ts',
]);

export function inlineWorkerEntry() {
  const paths = ONE_FILE_WORKER_ENTRIES.map((entry) => resolve(ROOT, entry));
  return {
    name: 'inline-worker-entry',
    setup(setup) {
      setup.onLoad({ filter: /\.[cm]?[jt]s$/ }, async ({ path }) => {
        if (!paths.includes(path)) return undefined;
        return inlinedEntry(path);
      });
    },
  };
}

/** The entry at `path` with its static imports inlined; throws naming what it may not inline. */
export async function inlinedEntry(path) {
  const { metafile, outputFiles } = await build({
    absWorkingDir: ROOT,
    entryPoints: [path],
    outdir: dirname(path), // its map's sources relative to where the outer build reads it back
    bundle: true,
    format: 'esm', // what the outer build reads back
    platform: 'neutral', // `process.env.NODE_ENV` stays the outer build's to define
    logOverride: { 'ignored-bare-import': 'error' }, // the outer build no longer sees one
    sourcemap: 'inline', // the outer build's map reaches the sources through it
    metafile: true,
    write: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'outer-imports',
        setup(inner) {
          inner.onResolve({ filter: /.*/ }, ({ path: specifier, kind }) =>
            kind === 'dynamic-import' ? { path: specifier, external: true } : undefined,
          );
        },
      },
    ],
  });
  const inlined = Object.entries(metafile.inputs).filter(
    ([input]) => resolve(ROOT, input) !== path,
  );
  const importing = inlined.filter(([, { imports }]) => imports.length > 0).map(([input]) => input);
  const [output] = Object.values(metafile.outputs);
  if (importing.length > 0 || output.exports.length > 0)
    throw new Error(
      `${path}: a Worker entry built as one file inlines only modules that import nothing, and exports nothing: ${[...importing, ...output.exports.map((name) => `export ${name}`)].join(', ')}`,
    );
  return {
    contents: outputFiles[0].text,
    loader: 'js',
    resolveDir: dirname(path),
    watchFiles: Object.keys(metafile.inputs).map((input) => resolve(ROOT, input)),
  };
}
