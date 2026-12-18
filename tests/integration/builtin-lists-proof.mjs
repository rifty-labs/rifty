import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build as esbuild } from 'esbuild';
import { withClientServer } from './client-bundle-browser-proof.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** Each group, the builtins it gives and the sources nothing else in a worker may hold. */
const GROUPS = {
  childProcessBuiltins: {
    from: '@riftydev/runtime-js/internal/builtins/child-process',
    names: ['child_process'],
    sources: /\/runtime-js\/src\/builtins\/child_process/u,
  },
  workerThreadsBuiltins: {
    from: '@riftydev/runtime-js/internal/builtins/worker-threads',
    names: ['worker_threads'],
    // Every realm's clone admission (`structuredClone`, `postMessage`) checks transfer lists with it.
    sources: /\/runtime-js\/src\/builtins\/worker_threads(?!-transfer-list\.ts)/u,
  },
  vmBuiltins: {
    from: '@riftydev/runtime-js/internal/builtins/vm',
    names: ['vm'],
    // Every realm's error stacks read callsite-projection, every boot the engine's name.
    sources:
      /\/runtime-js\/src\/builtins\/vm\/(?!callsite-projection\.ts|engine-name\.ts)|\/(?:quickjs-emscripten-core|@jitl\/quickjs-[^/]+)\//u,
  },
  wasiBuiltins: {
    from: '@riftydev/runtime-js/internal/builtins/wasi',
    names: ['wasi'],
    sources: /\/runtime-wasi\/src\/|\/runtime-js\/src\/builtins\/wasi\.ts/u,
  },
  netBuiltins: {
    from: '@riftydev/net/internal/builtins',
    names: ['net', 'http', 'https'],
    sources: /\/net\/src\//u,
  },
};

const entrySource = (groups) => `import { registerBuiltins } from '@riftydev/io';
import { baseBuiltins } from '@riftydev/runtime-js/internal/builtins/base';
${groups.map((name) => `import { ${name} } from '${GROUPS[name].from}';\n`).join('')}import { startRuntimeWorker } from '@riftydev/runtime-js/internal/runtime-worker';
registerBuiltins([${['baseBuiltins', ...groups].join(', ')}]);
startRuntimeWorker();
`;

/** Hosts that name no list: each has all runtime-js has, whatever its bundler drops. */
const HOSTS = {
  loader: `import { listBuiltins } from '@riftydev/io';
import { createModuleLoader } from '@riftydev/runtime-js/loader';
import { MemoryFsSync } from '@riftydev/vfs/internal';
createModuleLoader(new MemoryFsSync());
console.log(JSON.stringify(listBuiltins()));
process.exit(0);
`,
  'install-process': `import { listBuiltins } from '@riftydev/io';
import { getKernelPreEntryHook } from '@riftydev/kernel/worker-entry';
import { installNodeProcessShim } from '@riftydev/runtime-js/install-process';
const host = process;
const { port1: ipc, port2 } = new MessageChannel();
const [stdin, stdout, stderr] = [ipc, port2, port2];
installNodeProcessShim({ pid: 1, ppid: 0, argv: [], env: {}, cwd: '/', stdio: { stdin, stdout, stderr, ipc } });
if (typeof getKernelPreEntryHook() !== 'function') throw new Error('no pre-entry hook');
host.stdout.write(JSON.stringify(listBuiltins()));
host.exit(0);
`,
  root: `import * as runtime from '@riftydev/sdk/runtime';
console.log(JSON.stringify(runtime.listBuiltins()));
process.exit(0);
`,
};

const posix = (path) => path.replaceAll('\\', '/');

/** Both bundlers: `{ bytes, inputs }`, the packed files with code in the output; written to `outdir`. */
const BUNDLERS = {
  async esbuild(root, entry, outdir) {
    const result = await esbuild({
      absWorkingDir: root,
      entryPoints: { entry },
      outdir,
      bundle: true,
      splitting: true,
      minify: true,
      format: 'esm',
      platform: 'browser',
      target: 'chrome148',
      external: ['node:*'],
      metafile: true,
      logLevel: 'error',
    });
    const outputs = Object.values(result.metafile.outputs);
    return {
      bytes: outputs.reduce((total, output) => total + output.bytes, 0),
      inputs: new Set(
        outputs.flatMap((output) =>
          Object.entries(output.inputs)
            .filter(([, info]) => info.bytesInOutput > 0)
            .map(([input]) => resolve(root, input)),
        ),
      ),
    };
  },
  async rollup(root, entry, outdir) {
    // Rollup with a real resolver: the one Vite an embedder bundles with.
    const require = createRequire(resolve(repoRoot, 'apps/playground/package.json'));
    const vite = resolve(dirname(require.resolve('vite/package.json')), 'dist/node/index.js');
    const { build } = await import(pathToFileURL(vite).href);
    const { NODE_ENV } = process.env;
    const result = await build({
      root,
      configFile: false,
      logLevel: 'error',
      build: {
        outDir: outdir,
        target: 'esnext',
        modulePreload: false,
        rollupOptions: {
          input: { entry },
          external: /^node:/u,
          preserveEntrySignatures: 'strict',
          output: { entryFileNames: '[name].js', chunkFileNames: '[name]-[hash].js' },
        },
      },
    }).finally(() => {
      // Vite leaves `production` behind; the journey's `npm install` would then skip devDependencies.
      if (NODE_ENV === undefined) Reflect.deleteProperty(process.env, 'NODE_ENV');
      else process.env.NODE_ENV = NODE_ENV;
    });
    const chunks = result.output.filter((output) => output.type === 'chunk');
    return {
      bytes: chunks.reduce((total, chunk) => total + Buffer.byteLength(chunk.code), 0),
      inputs: new Set(
        chunks.flatMap((chunk) =>
          Object.entries(chunk.modules)
            .filter(([, module]) => module.renderedLength > 0)
            .map(([id]) => id.split('?')[0]),
        ),
      ),
    };
  },
};

const sourceMaps = new Map();
/** The sources a packed file was built from; a file without a map is its own source. */
async function sourcesOf(path) {
  if (!sourceMaps.has(path)) {
    const map = await readFile(`${path}.map`, 'utf8').then(JSON.parse, () => undefined);
    const own = posix(path);
    sourceMaps.set(
      path,
      own.includes('/@riftydev/') && map !== undefined
        ? map.sources.map((source) => posix(resolve(dirname(path), source)))
        : [own],
    );
  }
  return sourceMaps.get(path);
}

async function heldSources(inputs, pattern) {
  const held = [];
  for (const input of inputs) {
    for (const source of await sourcesOf(input)) if (pattern.test(`/${source}`)) held.push(source);
  }
  return held;
}

/**
 * Over the packed packages, with esbuild and Rollup: an entry that leaves a group out holds none of
 * its code and still runs programs; a host that lists none still has every builtin.
 */
export async function provePackedBuiltinLists(root) {
  const directory = resolve(root, 'builtin-lists');
  await mkdir(directory, { recursive: true });
  const all = Object.keys(GROUPS);
  const compositions = {
    full: all,
    ...Object.fromEntries(all.map((name) => [`no-${name}`, all.filter((other) => other !== name)])),
    'base-only': [],
  };
  const rows = [];
  for (const bundler of Object.keys(BUNDLERS)) {
    for (const [name, groups] of Object.entries(compositions)) {
      const entry = resolve(directory, `${name}.mjs`);
      await writeFile(entry, entrySource(groups));
      const outdir = resolve(directory, bundler, name);
      const { bytes, inputs } = await BUNDLERS[bundler](root, entry, outdir);
      for (const [group, { sources }] of Object.entries(GROUPS)) {
        const held = await heldSources(inputs, sources);
        if (groups.includes(group)) {
          assert(held.length > 0, `${bundler} ${name}: no provenance for ${group}`);
        } else {
          assert.deepEqual(held, [], `${bundler} ${name}: ${group} is not listed and is shipped`);
        }
      }
      rows.push({
        bundler,
        name,
        groups,
        bytes,
        url: `/${posix(relative(root, resolve(outdir, 'entry.js')))}`,
      });
    }
    for (const host of Object.keys(HOSTS)) await proveHost(root, directory, bundler, host);
  }
  await proveComposedWorkersRun(root, rows);
  for (const bundler of Object.keys(BUNDLERS)) {
    const own = rows.filter((row) => row.bundler === bundler);
    const full = own.find((row) => row.name === 'full').bytes;
    console.log(
      `Packed builtin lists, ${bundler}: full ${full} B min; ${own
        .filter((row) => row.name !== 'full')
        .map((row) => `${row.name} -${full - row.bytes}`)
        .join(', ')}`,
    );
  }
}

async function proveHost(root, directory, bundler, host) {
  const entry = resolve(directory, `host-${host}.mjs`);
  await writeFile(entry, HOSTS[host]);
  const outdir = resolve(directory, bundler, `host-${host}`);
  await BUNDLERS[bundler](root, entry, outdir);
  const list = (path) =>
    JSON.parse(execFileSync(process.execPath, [path], { encoding: 'utf8', timeout: 30_000 }));
  const unbundled = list(entry);
  for (const name of ['vm', 'wasi', 'worker_threads', 'child_process', 'fs'])
    assert(unbundled.includes(name), `packed ${host} without ${name}`);
  assert.deepEqual(
    list(resolve(outdir, 'entry.js')),
    unbundled,
    `${bundler} ${host}: lost a registration`,
  );
}

const PROGRAM = `const { builtinModules } = require('module');
console.log(JSON.stringify([builtinModules, require('os').EOL, typeof require('fs').readFileSync]));`;

async function proveComposedWorkersRun(root, rows) {
  await writeFile(
    resolve(root, 'builtin-lists/page.mjs'),
    "export { spawnRuntime } from '@riftydev/runtime-js';",
  );
  await BUNDLERS.esbuild(
    root,
    resolve(root, 'builtin-lists/page.mjs'),
    resolve(root, 'builtin-lists/page'),
  );
  await withClientServer(root, async (browser, base) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(base);
    const lists = new Map();
    for (const row of rows) {
      const output = await page.evaluate(
        async ({ url, program }) => {
          const { spawnRuntime } = await import('/builtin-lists/page/entry.js');
          const runtime = await spawnRuntime({ workerUrl: new URL(url, location.href).href });
          try {
            let stdout = '';
            runtime.on((event) => {
              if (event.type === 'stdout') stdout += event.chunk;
            });
            const result = await runtime.eval(program);
            if (!result.ok) throw new Error(JSON.stringify(result));
            return stdout;
          } finally {
            runtime.dispose();
          }
        },
        { url: row.url, program: PROGRAM },
      );
      const [names, eol, readFileSync] = JSON.parse(output.trim().split('\n')[0]);
      assert.deepEqual([eol, readFileSync], ['\n', 'function'], `${row.bundler} ${row.name}`);
      lists.set(`${row.bundler} ${row.name}`, names);
      const out = Object.entries(GROUPS).flatMap(([group, { names }]) =>
        row.groups.includes(group) ? [] : names,
      );
      assert.deepEqual(
        names,
        lists.get(`${row.bundler} full`).filter((name) => !out.includes(name)),
        `${row.bundler} ${row.name}: module.builtinModules`,
      );
    }
    await context.close();
  });
}
