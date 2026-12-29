import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build as esbuild } from 'esbuild';
import { NO_COI_START_IO } from '../../tools/checks/no-coi-start-io.mjs';
import { withClientServer } from './client-bundle-browser-proof.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * Each group, the builtins it gives, the sources nothing else in a worker may hold (and `text`, one
 * pattern or several: code of a shared source file it alone ships), and the absence group an entry
 * lists without it (ADR-0621), with the capability its errors name.
 */
const GROUPS = {
  childProcessBuiltins: {
    from: '@riftydev/runtime-js/internal/builtins/child-process',
    names: ['child_process'],
    sources: /\/runtime-js\/src\/builtins\/child_process/u,
    absent: 'childProcessAbsent',
    capability: 'child-process',
  },
  workerThreadsBuiltins: {
    from: '@riftydev/runtime-js/internal/builtins/worker-threads',
    names: ['worker_threads'],
    // Every realm's clone admission (`structuredClone`, `postMessage`) checks transfer lists with it.
    sources: /\/runtime-js\/src\/builtins\/worker_threads(?!-transfer-list\.ts)/u,
    absent: 'workerThreadsAbsent',
    capability: 'worker-threads',
  },
  readlineBuiltins: {
    from: '@riftydev/runtime-js/internal/builtins/readline',
    names: ['readline', 'readline/promises'],
    // Node's lib/readline (generated), its bindings and string width.
    sources: /\/runtime-js\/src\/builtins\/readline(?:\.ts|\/)/u,
    absent: 'readlineAbsent',
    capability: 'readline',
  },
  webStreamsBuiltins: {
    from: '@riftydev/runtime-js/internal/builtins/web-streams',
    names: ['stream/web'],
    // Node's web streams (generated), their bindings and io's way in; the group, `node:stream/web`
    // and their transfer between realms.
    sources:
      /\/io\/src\/streams\/(?:web-streams\.ts|node\/web\.ts|node\/generated\/node-webstreams\.js)|\/runtime-js\/src\/(?:internal\/web-stream-transfer|builtins\/stream-web|builtins\/groups\/web-streams)\.ts/u,
    absent: 'webStreamsAbsent',
    capability: 'web-streams',
  },
  vmBuiltins: {
    from: '@riftydev/runtime-js/internal/builtins/vm',
    names: ['vm'],
    // Every realm's error stacks read callsite-projection, every boot the engine's name.
    sources:
      /\/runtime-js\/src\/builtins\/vm\/(?!callsite-projection\.ts|engine-name\.ts)|\/(?:quickjs-emscripten-core|@jitl\/quickjs-[^/]+)\//u,
    absent: 'vmAbsent',
    capability: 'vm',
  },
  wasiBuiltins: {
    from: '@riftydev/runtime-js/internal/builtins/wasi',
    names: ['wasi'],
    sources: /\/runtime-wasi\/src\/|\/runtime-js\/src\/builtins\/wasi\.ts/u,
    absent: 'wasiAbsent',
    capability: 'wasi',
  },
  zlibBuiltins: {
    from: '@riftydev/runtime-js/internal/builtins/zlib',
    names: ['zlib'],
    // The engine and its WASM, the group's own file.
    sources: /\/runtime-js\/src\/(?:zlib-engine\/|builtins\/zlib\.ts)/u,
    // io's packed files hold the core beside them: their bytes, not their sources. Node's lib/zlib.js
    // (`evaluateNodeZlib`), the constants table and `createNodeZlib`, each by strings only it has.
    text: [
      /have should not go down/u,
      /BROTLI_MODE_FONT|BROTLI_PARAM_LARGE_WINDOW/u,
      /node-zlib: no internalBinding/u,
    ],
    absent: 'zlibAbsent',
    capability: 'zlib',
  },
  netBuiltins: {
    from: '@riftydev/net/internal/builtins',
    names: ['net', 'http', 'https'],
    sources: /\/net\/src\//u,
    absent: 'netAbsent',
    capability: 'net',
  },
};

/** A group left out is listed as its absence, in the group's place. */
const entrySource = (groups) => {
  const list = Object.keys(GROUPS).map((name) =>
    groups.includes(name) ? name : GROUPS[name].absent,
  );
  const absent = list.filter((name) => !groups.includes(name));
  // Node's fetch needs Node's web streams: without them, its absence.
  const fetch = groups.includes('webStreamsBuiltins') ? 'nodeFetch' : 'fetchAbsent';
  if (fetch === 'fetchAbsent') absent.push(fetch);
  return `import { registerBuiltins${absent.map((name) => `, ${name}`).join('')} } from '@riftydev/io';
import { baseBuiltins } from '@riftydev/runtime-js/internal/builtins/base';
${groups.map((name) => `import { ${name} } from '${GROUPS[name].from}';\n`).join('')}import { startRuntimeWorker } from '@riftydev/runtime-js/internal/runtime-worker';
${fetch === 'nodeFetch' ? "import { nodeFetch } from '@riftydev/runtime-js/internal/worker-realm';\n" : ''}import { opfsStorage } from '@riftydev/vfs/internal/opfs';
registerBuiltins([${['baseBuiltins', ...list].join(', ')}]);
startRuntimeWorker(opfsStorage, ${fetch});
`;
};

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

/** Every emitted script of a build, as one text. */
async function emittedText(outdir) {
  const files = await readdir(outdir, { recursive: true });
  const texts = [];
  for (const file of files)
    if (file.endsWith('.js')) texts.push(await readFile(resolve(outdir, file), 'utf8'));
  return texts.join('\n');
}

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

/** The served files (paths from the consumer's root) whose text matches. */
async function servedHolding(root, paths, pattern) {
  const held = [];
  for (const path of paths)
    if (pattern.test(await readFile(resolve(root, `.${path}`), 'utf8'))) held.push(path);
  return held;
}

/** The kernel's process manager and Worker stdio, each by a string only its module has. */
const KERNEL_PROCESS = {
  'process-manager.ts': /ProcessManager\.routeRemoteListening/u,
  'child-output.ts': /child_process\.output\.reverseWrite/u,
  'worker-stdin-writer.ts': /postMessage\(\{\s*kind:\s*"stdin:eof"\s*\}\)/u,
};

/**
 * No process exists before a Node program runs: the kernel's process manager and Worker stdio come
 * with what runs one, never in the no-COI owner's start set (ADR-0620). Over the packed consumer's
 * toolchain row: not in its start set (`eager`), in its runner. And what that start graph imports of
 * the kernel, its packed `internal/rpc` entry, reaches none of them in kernel's `dist`: a host
 * loading it unbundled fetches them with the program too.
 */
export async function provePackedKernelProcessOutOfStartSet(root, report) {
  const dist = resolve(root, 'node_modules/@riftydev/kernel/dist');
  const reached = new Set();
  const pending = [resolve(dist, 'internal/rpc.js')];
  while (pending.length > 0) {
    const file = pending.pop();
    if (reached.has(file)) continue;
    reached.add(file);
    const text = await readFile(file, 'utf8');
    for (const [, specifier] of text.matchAll(/\b(?:from|import)\s*['"](\.[^'"]+)['"]/gu))
      pending.push(resolve(dirname(file), specifier));
  }
  const row = report.rows.find(({ name }) => name === 'toolchain');
  for (const [module, pattern] of Object.entries(KERNEL_PROCESS)) {
    const held = [];
    for (const file of reached) if (pattern.test(await readFile(file, 'utf8'))) held.push(file);
    assert.deepEqual(
      held.map((file) => relative(dist, file)),
      [],
      `kernel's dist/internal/rpc.js reaches ${module}`,
    );
    assert.deepEqual(
      await servedHolding(root, row.eager, pattern),
      [],
      `the kernel's ${module} is in the no-COI owner's start set`,
    );
    assert(
      (await servedHolding(root, row.runner.eager, pattern)).length > 0,
      `the kernel's ${module} is not fetched with the no-COI owner's program`,
    );
  }
}

/** io's code only a program uses, each module by a string only it has in the served files. */
const PROGRAM_IO = {
  'streams/host.ts': /["']fs\.streams["']/u,
  'streams/node/generated/node-streams.js': /"internal\/streams\/duplexify":\s*function/u,
  'streams/node/generated/node-webstreams.js': /"internal\/webstreams\/util"/u,
};

/**
 * Nothing before a Node program runs uses io past `NO_COI_START_IO`: Node's streams, events, `Buffer`,
 * primordials come with what runs one, never in the no-COI owner's start set (ADR-0620). By the source maps of io's packed `dist`: the files the packed consumer's toolchain start
 * set (`eager`) takes from it, and those its `internal/primitives` entry (what that start graph imports
 * of io) reaches, are built from `NO_COI_START_IO` alone: a host loading `dist` unbundled fetches the
 * rest with the program too. And Node's streams are in one file of the runner (one instance).
 */
export async function provePackedProgramIoOutOfStartSet(root, report) {
  const dist = resolve(root, 'node_modules/@riftydev/io/dist');
  const allowed = new Set(NO_COI_START_IO.map((path) => path.replace(/^packages\/io\//u, '')));
  const pastStart = async (files) => {
    const past = [];
    for (const file of files)
      for (const source of await sourcesOf(file)) {
        const module = /\/@riftydev\/io\/(src\/.+)$/u.exec(source)?.[1];
        if (module === undefined || !allowed.has(module))
          past.push(`${relative(dist, file)}: ${source}`);
      }
    return past;
  };
  const reached = new Set();
  const pending = [resolve(dist, 'internal/primitives.js')];
  while (pending.length > 0) {
    const file = pending.pop();
    if (reached.has(file)) continue;
    reached.add(file);
    const text = await readFile(file, 'utf8');
    for (const [, specifier] of text.matchAll(/\b(?:from|import)\s*['"](\.[^'"]+)['"]/gu))
      pending.push(resolve(dirname(file), specifier));
  }
  assert.deepEqual(
    await pastStart(reached),
    [],
    "io's dist/internal/primitives.js reaches io past NO_COI_START_IO",
  );
  const row = report.rows.find(({ name }) => name === 'toolchain');
  const startIo = Object.entries(row.inputs)
    .filter(([input, bytes]) => bytes > 0 && input.includes('/@riftydev/io/dist/'))
    .map(([input]) => resolve(root, input));
  assert(startIo.length > 0, "io's dist is not in the no-COI owner's start set");
  assert.deepEqual(
    await pastStart(startIo),
    [],
    "io past NO_COI_START_IO is in the no-COI owner's start set",
  );
  for (const [module, pattern] of Object.entries(PROGRAM_IO))
    assert.equal(
      (await servedHolding(root, row.runner.eager, pattern)).length,
      1,
      `io's ${module} is not in exactly one file fetched with the no-COI owner's program`,
    );
  // The table of Node's names is the tests' (ADR-0623): a program's loader has the lacking ones.
  assert.deepEqual(
    await servedHolding(root, row.runner.eager, /AssertionError CallTracker ok fail/u),
    [],
    "io's generated/node-builtin-exports.ts is fetched with the no-COI owner's program",
  );
}

/**
 * The stock no-COI owner composes zlib: its JS (each `text` of the group) is fetched with the zlib
 * group, beside opening, never in the start set ready waits for (ADR-0616, ADR-0620). Over the packed
 * consumer's toolchain row (`measure-bundles.mjs`): its start set (`eager`) and runner. And io's
 * packed zlib entry imports no file of its `dist`: one it shared with the root would be a chunk of
 * its own, one more request at start for a host loading `dist` unbundled.
 */
export async function provePackedZlibOutOfStartSet(root, report) {
  const zlibEntry = await readFile(
    resolve(root, 'node_modules/@riftydev/io/dist/internal/zlib.js'),
    'utf8',
  );
  assert.deepEqual(
    zlibEntry.match(/(?:\bfrom|^import)\s*['"][^'"]+['"]/gmu) ?? [],
    [],
    "io's dist/internal/zlib.js imports a file of io's dist",
  );
  const row = report.rows.find(({ name }) => name === 'toolchain');
  const holding = (paths, pattern) => servedHolding(root, paths, pattern);
  for (const pattern of GROUPS.zlibBuiltins.text) {
    assert.deepEqual(
      await holding(row.eager, pattern),
      [],
      `zlib's JS (${pattern}) is in the no-COI owner's start set`,
    );
    assert(
      (await holding(row.runner.eager, pattern)).length > 0,
      `zlib's JS (${pattern}) is not fetched with the no-COI owner's program`,
    );
  }
}

/**
 * Over the packed packages, with esbuild and Rollup: an entry that leaves a group out, listing its
 * absence, holds none of its code and still runs programs, which see its modules and fail on their
 * use by name; a host that lists none still has every builtin.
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
      const emitted = await emittedText(outdir);
      for (const [group, { sources, text }] of Object.entries(GROUPS)) {
        const held = await heldSources(inputs, sources);
        if (groups.includes(group)) {
          assert(held.length > 0, `${bundler} ${name}: no provenance for ${group}`);
          for (const one of [text ?? []].flat())
            assert.match(emitted, one, `${bundler} ${name}: no code of ${group}`);
        } else {
          assert.deepEqual(held, [], `${bundler} ${name}: ${group} is not listed and is shipped`);
          for (const one of [text ?? []].flat())
            assert.doesNotMatch(emitted, one, `${bundler} ${name}: ${group}'s code is shipped`);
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
  for (const name of [
    'vm',
    'wasi',
    'worker_threads',
    'child_process',
    'zlib',
    'readline',
    'stream/web',
    'fs',
  ])
    assert(unbundled.includes(name), `packed ${host} without ${name}`);
  assert.deepEqual(
    list(resolve(outdir, 'entry.js')),
    unbundled,
    `${bundler} ${host}: lost a registration`,
  );
}

// Per group module: \`composed\`, or what reading its first export throws; a function's read gives
// its stand-in (ADR-0621 §2): its \`prototype\`'s read throws instead (each first export is data or
// a constructor in Node; a composed one's read only reads).
const PROGRAM = `const { builtinModules } = require('module');
const use = (id) => { const m = require(id); try { const v = m[Object.keys(m)[0]]; if (typeof v === 'function') void v.prototype; return 'composed'; } catch (e) { return e.message; } };
const uses = Object.fromEntries(${JSON.stringify(Object.values(GROUPS).flatMap((group) => group.names))}.map((id) => [id, use(id)]));
console.log(JSON.stringify([builtinModules, require('os').EOL, typeof require('fs').readFileSync, uses]));`;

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
      const [names, eol, readFileSync, uses] = JSON.parse(output.trim().split('\n')[0]);
      assert.deepEqual([eol, readFileSync], ['\n', 'function'], `${row.bundler} ${row.name}`);
      lists.set(`${row.bundler} ${row.name}`, names);
      // An absent module keeps its place in Node's list (ADR-0621).
      assert.deepEqual(
        names,
        lists.get(`${row.bundler} full`),
        `${row.bundler} ${row.name}: module.builtinModules`,
      );
      for (const [group, { names: ids, capability }] of Object.entries(GROUPS)) {
        for (const id of ids) {
          const message = row.groups.includes(group)
            ? 'composed'
            : new RegExp(
                `^Not implemented: ${id}\\.\\S+ \\(node:${id} is not in this sandbox: add the '${capability}' capability\\)$`,
                'u',
              );
          if (message === 'composed')
            assert.equal(uses[id], message, `${row.bundler} ${row.name} ${id}`);
          else assert.match(uses[id], message, `${row.bundler} ${row.name} ${id}`);
        }
      }
    }
    await context.close();
  });
}
