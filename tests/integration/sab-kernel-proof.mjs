import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build as esbuild } from 'esbuild';
import { attributeBytes } from '../../tools/perf/src/no-coi-build-bundle.mjs';
import { buildPublishedWorkerGraphs } from '../../tools/publishing/build-workbench-assets.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * A bundler keeps what a module computes at load (`A >> 2`, `new TextEncoder()`) though nothing
 * reads it. Bytes per source; no function of these fits.
 */
const LOAD_TIME_CONSTANTS = 100;

/** Sources only a realm with SharedArrayBuffer runs. */
const SAB_ONLY = [
  'kernel/src/inherited-worker.ts',
  'kernel/src/ipc/sab-ring.ts',
  'kernel/src/ipc/sync-client.ts',
  'kernel/src/ipc/sync-dispatch.ts',
  'kernel/src/spawn-worker.ts',
  'kernel/src/worker-entry.ts',
  'kernel/src/worker-process.ts',
  'kernel/src/worker-stdin.ts',
  'kernel/src/worker-stdio-drain.ts',
  'runtime-js/src/builtins/child_process-kernel.ts',
  'runtime-js/src/builtins/worker_threads-kernel.ts',
  'runtime-js/src/builtins/worker_threads-receive.ts',
  'runtime-js/src/builtins/worker_threads-stdio.ts',
  'runtime-js/src/ipc/handlers.ts',
  'runtime-js/src/ipc/recursive-runner.ts',
];

/** Packed worker entries; `sab`: it runs in kernel Workers or starts them. */
const WORKERS = {
  'no-COI toolchain': { entry: '@riftydev/workbench/no-coi-toolchain-worker', sab: false },
  generic: { entry: '@riftydev/runtime-js/worker', sab: false },
  'COI kernel': { entry: '@riftydev/workbench/kernel-worker', sab: true },
  'COI owner': { entry: '@riftydev/workbench/owner-worker', sab: true },
  'COI node': { entry: '@riftydev/workbench/node-worker', sab: true },
};

const ownSource = (source) =>
  /\/@riftydev\/((?:kernel|runtime-js)\/src\/.+)$/u.exec(source ?? '')?.[1] ?? '(other)';

/** Both bundlers: every emitted chunk as `{ code, map }`, the map reaching the packages' sources. */
const BUNDLERS = {
  async esbuild(root, entry) {
    const { outputFiles } = await esbuild({
      absWorkingDir: root,
      entryPoints: { entry },
      outdir: resolve(root, 'sab-kernel/out'),
      bundle: true,
      splitting: true,
      minify: true,
      sourcemap: 'external',
      sourcesContent: false,
      format: 'esm',
      platform: 'browser',
      target: 'chrome148',
      external: ['node:*'],
      write: false,
      logLevel: 'error',
    });
    const texts = new Map(outputFiles.map((file) => [file.path, file.text]));
    return [...texts]
      .filter(([path]) => path.endsWith('.js'))
      .map(([path, code]) => ({ code, map: JSON.parse(texts.get(`${path}.map`)) }));
  },
  async rollup(root, entry) {
    const require = createRequire(resolve(repoRoot, 'apps/playground/package.json'));
    const vite = resolve(dirname(require.resolve('vite/package.json')), 'dist/node/index.js');
    const { build } = await import(pathToFileURL(vite).href);
    const { NODE_ENV } = process.env;
    const { output } = await build({
      root,
      configFile: false,
      logLevel: 'error',
      plugins: [
        {
          name: 'packed-source-maps',
          async load(id) {
            if (!/\/@riftydev\/[^?]+\.js$/u.test(id.replaceAll('\\', '/'))) return null;
            return {
              code: await readFile(id, 'utf8'),
              map: await readFile(`${id}.map`, 'utf8').catch(() => null),
            };
          },
        },
      ],
      build: {
        write: false,
        sourcemap: 'hidden',
        target: 'esnext',
        modulePreload: false,
        rollupOptions: {
          input: { entry },
          external: /^node:/u,
          preserveEntrySignatures: 'strict',
        },
      },
    }).finally(() => {
      if (NODE_ENV === undefined) Reflect.deleteProperty(process.env, 'NODE_ENV');
      else process.env.NODE_ENV = NODE_ENV;
    });
    return output.filter(({ type }) => type === 'chunk').map(({ code, map }) => ({ code, map }));
  },
};

/**
 * The ready files of `dist/assets`, for hosts without a bundler (whitespace-minified, no source maps): a build
 * of this tree emits each one byte for byte, and its metafile names the bytes of every source.
 */
async function publishedGraph(root) {
  const directory = resolve(root, 'node_modules/@riftydev/workbench/dist/assets');
  const outputs = new Map();
  for (const { workerResult } of await buildPublishedWorkerGraphs()) {
    const built = new Map(workerResult.outputFiles.map((file) => [basename(file.path), file]));
    for (const [path, output] of Object.entries(workerResult.metafile.outputs)) {
      const name = basename(path);
      const published = await readFile(resolve(directory, name));
      assert(
        published.equals(built.get(name).contents),
        `published ${name} is not what a build of this tree emits`,
      );
      outputs.set(name, { inputs: output.inputs, code: published.toString('utf8') });
    }
  }
  return outputs;
}

function publishedSources(outputs, entry) {
  const held = {};
  const queue = [`${entry.split('/').at(-1)}.js`];
  for (const name of queue) {
    const { inputs, code } = outputs.get(name);
    // Every `./x.js` the file names, `new URL()` Worker URLs included: the metafile lists imports only.
    for (const [, next] of code.matchAll(/["']\.\/([\w.-]+\.js)["']/gu)) {
      if (outputs.has(next) && !queue.includes(next)) queue.push(next);
    }
    for (const [input, { bytesInOutput }] of Object.entries(inputs)) {
      const source = /(?:^|\/)packages\/((?:kernel|runtime-js)\/src\/.+)$/u.exec(input)?.[1];
      if (source) held[source] = (held[source] ?? 0) + bytesInOutput;
    }
  }
  return held;
}

async function bundledSources(root, entry, bundle, file) {
  const held = {};
  await writeFile(file, `import '${entry}';\n`);
  for (const { code, map } of await bundle(root, file)) {
    for (const [source, bytes] of Object.entries(attributeBytes(code, map, ownSource))) {
      held[source] = (held[source] ?? 0) + bytes;
    }
  }
  return held;
}

/**
 * Over the packed packages, bundled and as published: the workers of a page without isolation emit no
 * code of a source that needs SharedArrayBuffer, in lazy chunks either; the COI workers hold each one,
 * so the list is live.
 */
export async function provePackedSabKernel(root) {
  const directory = resolve(root, 'sab-kernel');
  await mkdir(directory, { recursive: true });
  const published = await publishedGraph(root);
  for (const bundler of [...Object.keys(BUNDLERS), 'published files']) {
    const held = {};
    const bundle = BUNDLERS[bundler];
    // The generic worker has no published file.
    const workers = Object.entries(WORKERS).filter(([name]) => bundle || name !== 'generic');
    for (const [name, { entry }] of workers) {
      held[name] = bundle
        ? await bundledSources(
            root,
            entry,
            bundle,
            resolve(directory, `${name.replaceAll(' ', '-')}.mjs`),
          )
        : publishedSources(published, entry);
    }
    for (const [name, { sab }] of workers) {
      const own = Object.keys(held[name]).filter((source) => source.startsWith('kernel/'));
      assert(own.length > 0, `${bundler} ${name}: no provenance`);
      if (sab) continue;
      const shipped = SAB_ONLY.filter((source) => held[name][source] > LOAD_TIME_CONSTANTS);
      assert.deepEqual(shipped, [], `${bundler} ${name}: ships SharedArrayBuffer-only code`);
    }
    const coi = workers.filter(([, { sab }]) => sab).map(([name]) => name);
    const stale = SAB_ONLY.filter(
      (source) => !coi.some((name) => held[name][source] > LOAD_TIME_CONSTANTS),
    );
    assert.deepEqual(stale, [], `${bundler}: no COI worker holds these, the list is stale`);
    const bytes = (name) => SAB_ONLY.reduce((sum, source) => sum + (held[name][source] ?? 0), 0);
    console.log(
      `Packed SharedArrayBuffer-only code, ${bundler}: ${workers
        .map(([name]) => `${name} ${bytes(name)} B`)
        .join(', ')}`,
    );
  }
}
