import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { buildSupportAssets, supportAssets } from './build-support-assets.mjs';
import { inlineWorkerEntry } from './inline-worker-entry.mjs';
import { minifyPageScript } from './minify-page-script.mjs';
import { buildNpmImage, npmAsset, npmSource } from './npm-image.mjs';
import { LINK, metafileInputs, recordBundleInputs } from './third-party-notices.mjs';
import { hostBuiltinAliases } from './workbench-asset-builtins.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const workbench = resolve(root, 'packages/workbench');
const requireWorkbench = createRequire(resolve(workbench, 'package.json'));
const requireRuntime = createRequire(resolve(root, 'packages/runtime-js/package.json'));
const requireNet = createRequire(resolve(root, 'packages/net/package.json'));

export const WORKBENCH_WORKER_ENTRIES = Object.freeze({
  'owner-worker': '@riftydev/workbench/owner-worker',
  'kernel-worker': './tools/publishing/workbench-kernel-start.ts',
  'node-worker': '@riftydev/workbench/node-worker',
  'dev-server-worker': '@riftydev/workbench/dev-server-worker',
  'typescript-worker': '@riftydev/workbench/typescript-worker',
});

/**
 * Its own graph: no realm holds it beside the workers above, and a chunk shared with them would
 * bring their SharedArrayBuffer code (a chunk keeps a file whole).
 */
export const NO_COI_WORKER_ENTRIES = Object.freeze({
  'no-coi-toolchain-worker': '@riftydev/workbench/no-coi-toolchain-worker',
});

/** The no-COI owner's start graph: the worker and the owner's start, before it asks for a program (ADR-0620). */
export const NO_COI_START_ENTRIES = Object.freeze([
  'no-coi-toolchain-worker',
  'no-coi-toolchain-owner',
]);

export const WORKBENCH_WASM_SOURCES = Object.freeze({
  'quickjs.wasm': requireRuntime.resolve('@jitl/quickjs-wasmfile-release-sync/wasm'),
  'sql-wasm.wasm': requireNet.resolve('@riftydev/net/sql.wasm'),
  // Beside every chunk: the module that reads it asks for its sibling (ADR-0640).
  'amaro.wasm': requireRuntime.resolve('@riftydev/runtime-js/amaro.wasm'),
  'node-crypto.wasm': requireRuntime.resolve('@riftydev/runtime-js/node-crypto.wasm'),
  'http-parser.wasm': requireRuntime.resolve('@riftydev/runtime-js/http-parser.wasm'),
  'node-source-map.js': requireRuntime.resolve('@riftydev/runtime-js/node-source-map.js'),
  'zlib.wasm': requireRuntime.resolve('@riftydev/runtime-js/zlib.wasm'),
  'brotli.wasm': requireRuntime.resolve('@riftydev/runtime-js/brotli.wasm'),
  'better-sqlite3.wasm': requireRuntime.resolve('@riftydev/runtime-js/better-sqlite3.wasm'),
  'node-assert.js': requireRuntime.resolve('@riftydev/runtime-js/node-assert.js'),
  'node-comparisons.js': requireRuntime.resolve('@riftydev/runtime-js/node-comparisons.js'),
  'node-domain.js': requireRuntime.resolve('@riftydev/runtime-js/node-domain.js'),
  'node-members.js': requireRuntime.resolve('@riftydev/runtime-js/node-members.js'),
  'node-sockets.js': requireRuntime.resolve('@riftydev/runtime-js/node-sockets.js'),
  'node-websocket.js': requireRuntime.resolve('@riftydev/runtime-js/node-websocket.js'),
  'node-glob.js': requireRuntime.resolve('@riftydev/runtime-js/node-glob.js'),
  'node-test.js': requireRuntime.resolve('@riftydev/runtime-js/node-test.js'),
  'vm-engine.js': requireRuntime.resolve('@riftydev/runtime-js/vm-engine.js'),
  'module-hooks.js': requireRuntime.resolve('@riftydev/runtime-js/module-hooks.js'),
  'parcel-watcher.js': requireRuntime.resolve('@riftydev/runtime-js/parcel-watcher.js'),
  'fs-cp.js': requireRuntime.resolve('@riftydev/runtime-js/fs-cp.js'),
  'watch-mode.js': requireRuntime.resolve('@riftydev/runtime-js/watch-mode.js'),
  'node-options.js': requireRuntime.resolve('@riftydev/runtime-js/node-options.js'),
});

/** Outputs the entries' outputs load without an `import()`; each entry must be in the graph. */
function eagerOutputs(metafile, entries) {
  const pending = Object.entries(metafile.outputs)
    .filter(([, output]) => entries.includes(output.entryPoint))
    .map(([path]) => path);
  assert.equal(pending.length, entries.length, `Missing entry in the worker graph: ${entries}`);
  const visited = new Set();
  while (pending.length > 0) {
    const path = pending.pop();
    if (visited.has(path)) continue;
    visited.add(path);
    for (const edge of metafile.outputs[path].imports) {
      if (!edge.external && edge.kind !== 'dynamic-import') pending.push(edge.path);
    }
  }
  return visited;
}

/**
 * Single production builder for the Workbench worker ESM splitting graph.
 * Shared by `packages/workbench/dist/assets` and `apps/playground/dist` so both
 * emit one copy of every shared runtime module per realm by construction.
 */
export async function buildWorkbenchWorkerGraph({
  outdir,
  entries = WORKBENCH_WORKER_ENTRIES,
  extraEntries = {},
  entryNames,
  chunkNames,
  minify = false,
  // Whitespace and comments only: every binding keeps its name.
  minifyWhitespace = false,
  sourcemap = false,
  footer = LINK,
  plugins = [],
} = {}) {
  const rawEntries = {
    ...entries,
    ...extraEntries,
  };
  const entryPoints = Object.fromEntries(
    Object.entries(rawEntries).map(([name, entry]) => [
      name,
      entry.startsWith('.') || entry.startsWith('/')
        ? resolve(root, entry)
        : requireWorkbench.resolve(entry),
    ]),
  );
  const workerResult = await build({
    absWorkingDir: root,
    entryPoints,
    outdir,
    ...(entryNames === undefined ? {} : { entryNames }),
    ...(chunkNames === undefined ? {} : { chunkNames }),
    bundle: true,
    splitting: true,
    minify,
    ...(minifyWhitespace ? { minifyWhitespace } : {}),
    sourcemap,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    alias: Object.fromEntries(
      Object.entries({
        ...hostBuiltinAliases,
        '@riftydev/workbench/kernel-worker': '@riftydev/workbench/kernel-worker',
      }).map(([name, target]) => [name, requireWorkbench.resolve(target)]),
    ),
    // The kernel wrapper here resolves what workbench does. No alias: it would catch `/internal/*` too.
    nodePaths: [resolve(workbench, 'node_modules')],
    define: { __filename: '"/typescript.js"', __dirname: '"/"' },
    // A module imported for what it does, dropped by its package's `sideEffects`.
    logOverride: { 'ignored-bare-import': 'error' },
    // Node-only fallbacks must disappear from the emitted graph below.
    external: ['node:*'],
    ...(footer ? { footer: { js: footer } } : {}),
    plugins: [minifyPageScript, inlineWorkerEntry(), ...plugins],
    metafile: true,
    write: false,
  });
  // ADR-0381: unconditional runtime boot must not pull in the eval compiler.
  // The no-COI entry boots through an import() of the owner's or the child's graph; the owner
  // asks for what runs a program from its start, beside opening.
  const bootEntries = rawEntries['no-coi-toolchain-worker']
    ? [...NO_COI_START_ENTRIES, 'no-coi-owner-program', 'no-coi-child-entry'].map(
        (name) => `packages/workbench/src/workers/${name}.ts`,
      )
    : [];
  for (const path of eagerOutputs(workerResult.metafile, bootEntries)) {
    assert(
      !Object.keys(workerResult.metafile.outputs[path].inputs).some((input) =>
        /(?:typescript\/lib\/typescript|generated\/typescript-browser)\.js$/u.test(input),
      ),
      `Eager Workbench eval compiler: ${path}`,
    );
  }
  // Every Node process, script and worker thread starts this graph: the Shell with its commands
  // and git load on a first `sh`, never with the program (child-commands.ts).
  const nodeEntries = rawEntries['node-worker']
    ? ['node-entry-bootstrap', 'node-entry-main'].map(
        (name) => `packages/workbench/src/workers/${name}.ts`,
      )
    : [];
  for (const path of eagerOutputs(workerResult.metafile, nodeEntries)) {
    const leaked = Object.keys(workerResult.metafile.outputs[path].inputs).find((input) =>
      /(?:^|\/)(?:packages\/shell\/src\/(?:shell\.ts|commands\/)|packages\/git\/|isomorphic-git\/)/u.test(
        input,
      ),
    );
    assert(leaked === undefined, `Eager Shell or git in the Node Worker: ${path} holds ${leaked}`);
  }
  // The kernel arrives by the start file's `import()` alone (workbench-kernel-start.ts).
  if (rawEntries['kernel-worker'] === WORKBENCH_WORKER_ENTRIES['kernel-worker']) {
    const start = rawEntries['kernel-worker'].slice(2);
    const output = Object.values(workerResult.metafile.outputs).find((o) => o.entryPoint === start);
    assert.deepEqual(
      { inputs: Object.keys(output.inputs), imports: output.imports.map(({ kind }) => kind) },
      { inputs: [start], imports: ['dynamic-import'] },
      'The kernel Worker starts with more than its start file',
    );
  }
  // Stock's no-COI entry starts its realms with nothing but its own file (inline-worker-entry.mjs).
  if (rawEntries['no-coi-toolchain-worker']) {
    const start = relative(root, entryPoints['no-coi-toolchain-worker']).replaceAll('\\', '/');
    const output = Object.values(workerResult.metafile.outputs).find((o) => o.entryPoint === start);
    assert.deepEqual(
      output.imports.filter(({ kind }) => kind !== 'dynamic-import'),
      [],
      'The no-COI Worker entry imports a file before its owner or child',
    );
  }
  for (const [path, output] of Object.entries(workerResult.metafile.outputs)) {
    for (const edge of output.imports) {
      assert(!edge.external, `External Workbench asset import: ${path} -> ${edge.path}`);
      assert(workerResult.metafile.outputs[edge.path], `Missing Workbench asset: ${edge.path}`);
    }
  }
  const entryPathToName = new Map(
    Object.entries(entryPoints).map(([name, abs]) => [
      relative(root, abs).replaceAll('\\', '/'),
      name,
    ]),
  );
  /** @type {Record<string, string>} */
  const entryOutputs = {};
  for (const [outPath, output] of Object.entries(workerResult.metafile.outputs)) {
    if (!output.entryPoint) continue;
    const name = entryPathToName.get(output.entryPoint.replaceAll('\\', '/'));
    if (name !== undefined) {
      entryOutputs[name] = relative(outdir, resolve(root, outPath)).replaceAll('\\', '/');
    }
  }
  for (const name of Object.keys(entryPoints)) {
    assert(entryOutputs[name], `Missing emitted Workbench worker entry: ${name}`);
  }
  return { workerResult, entryOutputs, wasmSources: WORKBENCH_WASM_SOURCES };
}

/**
 * The published worker graphs (COI, no-COI), whitespace-minified: hosts serve `dist/assets` as
 * published and every guest process starts from it. Not `minify`: renamed bindings reach guests
 * (`Stats` → `In`), and with `keepNames` renamed parameters and locals still show in `String(fn)`.
 */
export function buildPublishedWorkerGraphs(outdir = resolve(workbench, 'dist/assets')) {
  return Promise.all([
    buildWorkbenchWorkerGraph({ outdir, minifyWhitespace: true }),
    buildWorkbenchWorkerGraph({ outdir, entries: NO_COI_WORKER_ENTRIES, minifyWhitespace: true }),
  ]);
}

async function buildPublishedWorkbenchAssets() {
  const outdir = resolve(workbench, 'dist/assets');
  const [{ workerResult }, { workerResult: noCoiResult }] =
    await buildPublishedWorkerGraphs(outdir);
  // Workbench's native registration uses a classic Service Worker.
  const swResult = await build({
    absWorkingDir: root,
    entryPoints: { sw: requireWorkbench.resolve('@riftydev/service-worker/sw') },
    outdir,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    footer: { js: LINK },
    metafile: true,
    write: false,
  });
  for (const [path, output] of Object.entries(swResult.metafile.outputs)) {
    for (const edge of output.imports) {
      assert(!edge.external, `External Workbench asset import: ${path} -> ${edge.path}`);
      assert(swResult.metafile.outputs[edge.path], `Missing Workbench asset: ${edge.path}`);
    }
  }
  await rm(outdir, { recursive: true, force: true });
  await mkdir(outdir, { recursive: true });
  for (const output of [
    ...workerResult.outputFiles,
    ...noCoiResult.outputFiles,
    ...swResult.outputFiles,
  ]) {
    await mkdir(dirname(output.path), { recursive: true });
    await writeFile(output.path, output.contents);
  }
  for (const [name, from] of Object.entries(WORKBENCH_WASM_SOURCES)) {
    await copyFile(from, resolve(outdir, name));
  }
  await buildSupportAssets(outdir);
  await writeFile(resolve(outdir, npmAsset), buildNpmImage());
  // Bundler inputs per emitted file, for dist/THIRD_PARTY_NOTICES.md (build:libs).
  recordBundleInputs(
    workbench,
    {
      [resolve(outdir, npmAsset)]: [npmSource],
      ...metafileInputs(workerResult.metafile, root),
      ...metafileInputs(noCoiResult.metafile, root),
      ...metafileInputs(swResult.metafile, root),
      ...Object.fromEntries(
        Object.entries(WORKBENCH_WASM_SOURCES).map(([name, from]) => [
          resolve(outdir, name),
          [relative(root, from)],
        ]),
      ),
      ...Object.fromEntries(
        supportAssets.map((name) => [
          resolve(outdir, `${name}.js`),
          [`packages/workbench/src/support/${name}.ts`],
        ]),
      ),
    },
    { reset: true },
  );
  // Hosts copy these by filename (docs/public/sandbox-support.md); a missing one fails in a browser.
  for (const name of supportAssets) {
    assert(
      existsSync(resolve(outdir, `${name}.js`)),
      `Missing Workbench support asset: ${name}.js`,
    );
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildPublishedWorkbenchAssets();
}
