/**
 * The sandbox as an embedder's bundler emits it: the built packages (`pnpm build:libs`, the `dist/`
 * a tarball carries, entered through `publishConfig.exports`) → page, worker and service worker.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { SourceMap } from 'node:module';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';

const PACKAGE_DIRS = {
  '@riftydev/sdk': 'packages/rifty',
  '@riftydev/shadow-registry': 'tools/shadow-registry',
};

/** `@riftydev/x/sub` → the built file the published package serves for it. */
export function publishedPackages(root) {
  return {
    name: 'published-packages',
    setup(setup) {
      setup.onResolve({ filter: /^@riftydev\// }, ({ path }) => {
        const [scope, name, ...sub] = path.split('/');
        const dir = resolve(root, PACKAGE_DIRS[`${scope}/${name}`] ?? `packages/${name}`);
        const manifest = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8'));
        const entry = manifest.publishConfig.exports[['.', ...sub].join('/')];
        if (entry === undefined) throw new Error(`${path} is not a published entry`);
        const file = resolve(dir, entry.import ?? entry);
        if (!existsSync(file)) throw new Error(`${path} is not built: run pnpm build:libs first`);
        // esbuild reads `sideEffects` itself only for paths it resolved: without it nothing is shaken.
        const { sideEffects = true } = manifest;
        const kept = `./${relative(dir, file).replaceAll('\\', '/')}`;
        return {
          path: file,
          sideEffects: Array.isArray(sideEffects) ? sideEffects.includes(kept) : sideEffects,
        };
      });
    },
  };
}

/** Where a byte comes from, read off its source path; nothing to maintain when a file is added. */
export function sourceGroup(source) {
  if (source === null) return '(bundler)';
  const path = source.replaceAll('\\', '/');
  const dependency = /.*\/?node_modules\/((?:@[^/]+\/)?[^/]+)\//u.exec(path);
  if (dependency !== null) return `npm:${dependency[1]}`;
  const own = /(?:^|\/)(?:packages|tools)\/([^/]+)\/(?:src\/)?(.+)$/u.exec(path);
  if (own === null) return '(other)';
  const [, name, inner] = own;
  const builtin = /^builtins\/([^/]+?)(?:\.[cm]?[jt]s)?(?:\/|$)/u.exec(inner);
  if (name === 'runtime-js' && builtin !== null) return `builtin:${builtin[1]}`;
  const directory = inner.includes('/') ? `/${inner.split('/')[0]}` : '';
  return `${name}${directory}`;
}

/** Bytes of `text` per source group; every byte lands in exactly one group. */
export function attributeBytes(text, map, groupOf = sourceGroup) {
  const decoded = new SourceMap(map);
  const groups = {};
  const bySource = new Map();
  const add = (source, bytes) => {
    if (!bySource.has(source)) bySource.set(source, groupOf(source));
    const group = bySource.get(source);
    groups[group] = (groups[group] ?? 0) + bytes;
  };
  for (const [line, content] of text.split('\n').entries()) {
    for (let column = 0; column < content.length; column++) {
      const entry = decoded.findEntry(line, column);
      // A map answers with the nearest entry before: one from an earlier line maps nothing here.
      const mapped = entry.generatedLine === line ? (entry.originalSource ?? null) : null;
      const code = content.codePointAt(column);
      if (code > 0xffff) column++;
      add(mapped, code < 0x80 ? 1 : Buffer.byteLength(String.fromCodePoint(code)));
    }
    if (line > 0) add(null, 1);
  }
  return groups;
}

/** This checkout's embedder: the same page on both sides of a pair. */
const CONSUMER = fileURLToPath(new URL('../no-coi-build/consumer', import.meta.url));

const BUNDLES = [
  { entry: 'page.ts', outdir: 'page', format: 'esm' },
  { entry: 'worker.ts', outdir: 'worker', format: 'esm' },
  { entry: 'sw.ts', outdir: '', format: 'iife' },
];

/**
 * What runs a program in the no-COI owner and its child's module: fetched beside opening, never
 * awaited by ready (ADR-0620). The files only these dynamic entries reach, not the owner's start.
 */
const RUNNER = /no-coi-owner-program|no-coi-child-entry/u;
const OWNER = /no-coi-toolchain-owner/u;

export function runnerOutputs({ outputs }) {
  const statics = (path) =>
    outputs[path].imports.filter(({ kind }) => kind !== 'dynamic-import').map(({ path }) => path);
  const closure = (roots) => {
    const seen = new Set();
    const todo = [...roots];
    while (todo.length > 0) {
      const path = todo.pop();
      if (seen.has(path)) continue;
      seen.add(path);
      todo.push(...statics(path));
    }
    return seen;
  };
  const entries = (pattern) =>
    Object.keys(outputs).filter((path) => pattern.test(outputs[path].entryPoint ?? ''));
  const start = closure([
    ...Object.keys(outputs).filter((path) =>
      outputs[path].entryPoint?.endsWith('consumer/worker.ts'),
    ),
    ...entries(OWNER),
  ]);
  return new Set([...closure(entries(RUNNER))].filter((path) => !start.has(path)));
}

const JS = 'text/javascript';
/** The scripts among the files of a first use. */
const SCRIPTS = [
  'node-assert.js',
  'node-comparisons.js',
  'node-domain.js',
  'node-glob.js',
  'node-members.js',
  'node-sockets.js',
  'node-test.js',
  'node-websocket.js',
  'vm-engine.js',
  'module-hooks.js',
  'parcel-watcher.js',
  'node-source-map.js',
  'fs-cp.js',
  'watch-mode.js',
  'node-options.js',
];

/**
 * The files a program's first use reads (ADR-0640), placed as `packages/rifty/README.md` tells a host
 * whose bundler does not emit them (esbuild): every `.wasm` of `@riftydev/runtime-js/dist` and the
 * `SCRIPTS`, beside the Worker's files. Not minified: `body` is the file.
 */
export function runtimeFiles(root) {
  const dist = resolve(root, 'packages/runtime-js/dist');
  if (!existsSync(dist)) throw new Error(`${dist} is not built: run pnpm build:libs first`);
  const worker = BUNDLES.find(({ entry }) => entry === 'worker.ts').outdir;
  return new Map(
    readdirSync(dist)
      .filter((name) => name.endsWith('.wasm') || SCRIPTS.includes(name))
      .map((name) => {
        const body = readFileSync(resolve(dist, name));
        return [
          `/${worker}/${name}`,
          {
            type: name.endsWith('.wasm') ? 'application/wasm' : JS,
            body,
            gzip: gzipSync(body),
            etag: `"${createHash('sha256').update(body).digest('hex')}"`,
            runner: false,
            groups: () => ({ [`file:${name}`]: body.length }),
          },
        ];
      }),
  );
}

/**
 * URL path → `{ type, body, gzip, etag, runner, groups() }` for every emitted file and every runtime
 * file; `root`: whose packages.
 */
export async function bundleSandbox(root) {
  const files = new Map();
  for (const { entry, outdir, format } of BUNDLES) {
    const result = await build({
      absWorkingDir: root,
      entryPoints: [resolve(CONSUMER, entry)],
      outdir: resolve('/', outdir),
      bundle: true,
      splitting: format === 'esm',
      minify: true,
      sourcemap: 'external',
      sourcesContent: false,
      format,
      platform: 'browser',
      target: 'es2022',
      logLevel: 'error', // the packages' own `sideEffects` notices
      plugins: [publishedPackages(root)],
      write: false,
      metafile: true,
    });
    const runner = runnerOutputs(result.metafile);
    const emitted = new Map(result.outputFiles.map((file) => [file.path, file]));
    for (const [path, file] of emitted) {
      if (path.endsWith('.map')) continue;
      const map = emitted.get(`${path}.map`);
      files.set(path, {
        type: JS,
        body: Buffer.from(file.contents),
        gzip: gzipSync(file.contents),
        etag: `"${createHash('sha256').update(file.contents).digest('hex')}"`,
        runner: runner.has(relative(root, path)),
        groups: () => {
          const parsed = JSON.parse(map.text);
          const sources = parsed.sources.map((source) =>
            relative(root, resolve('/', outdir, source)),
          );
          return attributeBytes(file.text, { ...parsed, sources });
        },
      });
    }
  }
  for (const [path, file] of runtimeFiles(root)) files.set(path, file);
  return files;
}
