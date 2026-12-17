import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build as esbuild } from 'esbuild';
import { attributeBytes } from '../../tools/perf/src/no-coi-build-bundle.mjs';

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
  'runtime-js/src/builtins/child_process-sync.ts',
  'runtime-js/src/builtins/kernel-workers.ts',
  'runtime-js/src/builtins/worker_threads-kernel.ts',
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
 * Over the packed packages: the workers of a page without isolation emit no code of a source that
 * needs SharedArrayBuffer, in lazy chunks either; the COI workers hold each one, so the list is live.
 */
export async function provePackedSabKernel(root) {
  const directory = resolve(root, 'sab-kernel');
  await mkdir(directory, { recursive: true });
  for (const [bundler, bundle] of Object.entries(BUNDLERS)) {
    const held = {};
    for (const [name, { entry }] of Object.entries(WORKERS)) {
      const file = resolve(directory, `${name.replaceAll(' ', '-')}.mjs`);
      await writeFile(file, `import '${entry}';\n`);
      held[name] = {};
      for (const { code, map } of await bundle(root, file)) {
        for (const [source, bytes] of Object.entries(attributeBytes(code, map, ownSource))) {
          held[name][source] = (held[name][source] ?? 0) + bytes;
        }
      }
    }
    for (const [name, { sab }] of Object.entries(WORKERS)) {
      const own = Object.keys(held[name]).filter((source) => source.startsWith('kernel/'));
      assert(own.length > 0, `${bundler} ${name}: no provenance`);
      if (sab) continue;
      const shipped = SAB_ONLY.filter((source) => held[name][source] > LOAD_TIME_CONSTANTS);
      assert.deepEqual(shipped, [], `${bundler} ${name}: ships SharedArrayBuffer-only code`);
    }
    const coi = Object.keys(WORKERS).filter((name) => WORKERS[name].sab);
    const stale = SAB_ONLY.filter(
      (source) => !coi.some((name) => held[name][source] > LOAD_TIME_CONSTANTS),
    );
    assert.deepEqual(stale, [], `${bundler}: no COI worker holds these, the list is stale`);
    const bytes = (name) => SAB_ONLY.reduce((sum, source) => sum + (held[name][source] ?? 0), 0);
    console.log(
      `Packed SharedArrayBuffer-only code, ${bundler}: ${Object.keys(WORKERS)
        .map((name) => `${name} ${bytes(name)} B min`)
        .join(', ')}`,
    );
  }
}
