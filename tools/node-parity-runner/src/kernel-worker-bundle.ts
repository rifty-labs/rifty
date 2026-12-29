/**
 * The kernel Worker's entry and the case Worker's, each as one ESM file built from source once per
 * runner process.
 *
 * The case Worker (`run-in-rifty-worker.ts`, one per seeded case): under `--import tsx` every case
 * loaded the ~480 source files again, 1.4 s at load 80 and up to 5 s on a CI VM; the bundle, 0.4 s.
 *
 * The kernel Worker (#665):
 * A kernel Worker can be ended at any moment, mid-load included: by its own `terminate()` (a guest
 * that ends a Worker before 'online') or by the end of the case Worker that owns it (a guest that
 * exits beside unref'd Workers). Node 24.14.0–24.18.x aborts the whole process when a thread is
 * ended while its ESM loader parses CommonJS (`cjs_lexer::Parse`, `ToLocalChecked Empty
 * MaybeLocal`; nodejs/node#63323, fixed in 24.19.0). Under `--import tsx` that parse happens at
 * every boot (tsx's preload imports esbuild's CommonJS). The bundle runs without tsx, every
 * dependency inlined: no CommonJS is imported from ESM in the thread, and its first statement
 * refuses one should a change bring one back. Claimed Node ≥ 24.19.0 removes the reason
 * (`docs/backlog/toolchain-build/parity-native-cjs-lexer-crash.md`).
 *
 * Same transform as tsx 4.22 gives each file (target, keepNames, minifyWhitespace, inline source
 * maps). Node's own use of them is the launch's flag (`run-stdout.ts`): switched on in here it comes
 * too late for the bundle's map and only maps the guest's modules, which is rifty's to do or not.
 * tsconfig: tsx reads the cwd's, the bundle each file's nearest (same transform options today: all
 * extend `tsconfig.base.json`). Bundling adds what `LOCATION_BOUND` restores and
 * `checkBundleInputs` refuses, and runs node_modules JS through that transform too, and our
 * generated `.js` (tsx leaves both as is: `Function#toString` of such code differs; `NAME_HELPER`).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import hostProcess from 'node:process';
import { pathToFileURL } from 'node:url';
import { type BuildOptions, type Metafile, type Plugin, build } from 'esbuild';
import { BUNDLE_ENTRIES, REPO as repo } from './bundle-entries.ts';

type BundleName = keyof typeof BUNDLE_ENTRIES;

/** The message a bundled Worker throws instead of importing CommonJS from ESM. */
export const CJS_FROM_ESM_REFUSED = 'parity worker bundle: CommonJS imported from ESM';

/**
 * First statement of the bundle (before any inlined module body runs). `require` serves the
 * builtins inlined CommonJS asks for (`__require('node:fs')`); the hook refuses the parse #665 is.
 */
const BUNDLE_BANNER = [
  "import { createRequire as __riftyCreateRequire, registerHooks as __riftyRegisterHooks } from 'node:module';",
  'const require = __riftyCreateRequire(import.meta.url);',
  '__riftyRegisterHooks({ load(url, context, nextLoad) {',
  '  const loaded = nextLoad(url, context);',
  "  if (String(loaded.format).startsWith('commonjs') && context.conditions.includes('import'))",
  `    throw new Error(${JSON.stringify(CJS_FROM_ESM_REFUSED)} + ' (' + url + '): a Worker can be ended mid-load, and Node 24.14-24.18 then aborts in cjs_lexer::Parse (#665)');`,
  '  return loaded;',
  '} });',
].join('\n');

/**
 * Inlined files that read where they are. Inlined, `import.meta.url` would name the bundle and a
 * CommonJS file would lose `__dirname`/`__filename`: each is given back its own location, as
 * unbundled. Keyed by repo-relative path, or `pkg:<package>/<path>` for a dependency.
 */
const LOCATION_BOUND: Readonly<Record<string, string>> = {
  // emscripten glue: `new URL('emscripten-module.wasm', import.meta.url)` — the wasm beside it.
  'pkg:@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.mjs': 'import.meta.url',
  // `createRequire(import.meta.url).resolve('@riftydev/net/sql.wasm')` from packages/net (Node branch).
  'packages/net/src/sqlite/engine.ts': 'import.meta.url',
  // `new URL('./node-crypto.wasm', import.meta.url)` — the wasm beside it.
  'packages/runtime-js/src/node-crypto/generated/asset-url.ts': 'import.meta.url',
  'packages/runtime-js/src/node-http-parser/generated/asset-url.ts': 'import.meta.url',
  'packages/runtime-js/src/zlib-engine/generated/asset-url.ts': 'import.meta.url',
  'packages/runtime-js/src/typescript/generated/asset-url.ts': 'import.meta.url',
  'packages/runtime-js/src/builtins/node-assert/generated/asset-url.ts': 'import.meta.url',
  'packages/runtime-js/src/builtins/deep-equal/generated/asset-url.ts': 'import.meta.url',
  'packages/runtime-js/src/builtins/node-domain/generated/asset-url.ts': 'import.meta.url',
  'packages/runtime-js/src/builtins/node-members/generated/asset-url.ts': 'import.meta.url',
  'packages/runtime-js/src/builtins/node-sockets/generated/asset-url.ts': 'import.meta.url',
  'packages/runtime-js/src/builtins/fetch/generated/asset-url.ts': 'import.meta.url',
  'packages/runtime-js/src/builtins/node-glob/generated/asset-url.ts': 'import.meta.url',
  'packages/runtime-js/src/builtins/parcel-watcher/generated/asset-url.ts': 'import.meta.url',
  'packages/runtime-js/src/builtins/node-test/generated/asset-url.ts': 'import.meta.url',
  'packages/runtime-js/src/builtins/vm/generated/asset-url.ts': 'import.meta.url',
  'packages/runtime-js/src/module-loader/generated/asset-url.ts': 'import.meta.url',
  'packages/runtime-js/src/builtins/fs-cp/generated/asset-url.ts': 'import.meta.url',
  'packages/runtime-js/src/builtins/watch-mode/generated/asset-url.ts': 'import.meta.url',
  'packages/runtime-js/src/internal/node-options/generated/asset-url.ts': 'import.meta.url',
  'packages/runtime-js/src/source-maps/generated/asset-url.ts': 'import.meta.url',
  // CommonJS glue: `typeof __filename`, `__dirname + '/'` locate sql-wasm.wasm.
  'pkg:sql.js/dist/sql-wasm.js': '__dirname/__filename',
  'tools/node-parity-runner/src/bundle-entries.ts': 'import.meta.url',
  // `createRequire(import.meta.url).resolve('@riftydev/net/sql.wasm')` from the runner's package.
  'tools/node-parity-runner/src/run-in-rifty.ts': 'import.meta.url',
};

/** Inlined files whose location tokens are not location reads (same text bundled or not). */
const LOCATION_INERT: Readonly<Record<string, string>> = {
  'packages/runtime-js/src/internal/asset-file.ts': 'import.meta.url: in a comment',
  'packages/runtime-js/src/internal/node-startup-options.ts': 'import.meta.resolve: in a comment',
  'packages/runtime-js/src/ipc/node-runtime.ts': 'import.meta.resolve: in a comment',
  'packages/runtime-js/src/node-cli-info/generated/option-info.js':
    'import.meta.resolve: in the help text of an option',
  'packages/runtime-js/src/module-loader/import-meta-resolve-parent.ts':
    'import.meta.resolve: in a comment and a string',
  // ADR-0631: the transform code's identity in the store key, not a location; bundled it names the
  // bundle, which is that code.
  'packages/runtime-js/src/module-loader/esm-transform-store.ts': 'import.meta.url: code identity',
  'tools/node-parity-runner/src/kernel-worker-bundle.ts': 'import.meta.url: in strings',
  'packages/runtime-js/src/module-loader/typescript-twin.ts':
    'import.meta.url: in the text of a guest module',
};

/** Listed files only one of the bundles has; every other listed file is in both. */
const ONLY_IN: Readonly<Record<string, BundleName>> = {
  'packages/runtime-js/src/ipc/node-runtime.ts': 'kernel',
  'packages/runtime-js/src/node-cli-info/generated/option-info.js': 'kernel',
  'packages/runtime-js/src/module-loader/esm-transform-store.ts': 'kernel',
  'tools/node-parity-runner/src/bundle-entries.ts': 'case',
  'tools/node-parity-runner/src/kernel-worker-bundle.ts': 'case',
  'tools/node-parity-runner/src/run-in-rifty.ts': 'case',
};

/** Non-builtin externals a bundle may load at runtime, each with why it is no CJS-from-ESM. */
const ALLOWED_EXTERNALS: Readonly<Record<string, string>> = {
  // `ts-esm-transform.ts`: esbuild finds its native binary from its own file (`hostEsbuild`).
  'pkg:esbuild/lib/main.js': 'required, not imported',
};

/** The namespace of `hostEsbuild`'s one generated module. */
const HOST_ESBUILD = 'host-esbuild';

const LOCATION_TOKEN =
  /\bimport\.meta\.(?:url|resolve|dirname|filename)\b|\b__dirname\b|\b__filename\b/;
const IMPORT_META_TOKEN = /\bimport\.meta\.(?:url|resolve|dirname|filename)\b/;

function inputKey(path: string): string {
  const pkg = /(?:^|\/)node_modules\/\.pnpm\/[^/]+\/node_modules\/((?:@[^/]+\/)?[^/]+\/.*)$/.exec(
    path,
  );
  return pkg ? `pkg:${pkg[1]}` : path;
}

/**
 * Refuses a bundle whose inputs could load or locate differently from the source: an external that
 * is neither a builtin nor in `ALLOWED_EXTERNALS`, an `import()`/`require()` esbuild could not read
 * (`unresolved`), a location token in a file on neither location list. Returns the reasons.
 */
export function checkBundleInputs(
  metafile: Metafile,
  readSource: (path: string) => string,
  unresolved: readonly string[],
  bundle: BundleName = 'kernel',
): string[] {
  const problems = unresolved.map((site) => `not a string literal, so not inlined: ${site}`);
  const keys = new Set(Object.keys(metafile.inputs).map(inputKey));
  for (const listed of [...Object.keys(LOCATION_BOUND), ...Object.keys(LOCATION_INERT)]) {
    if (!keys.has(listed) && (ONLY_IN[listed] ?? bundle) === bundle)
      problems.push(`location list names a file the bundle no longer has: ${listed}`);
  }
  for (const [path, input] of Object.entries(metafile.inputs)) {
    for (const edge of input.imports) {
      if (!edge.external || edge.path === '<runtime>') continue;
      if (isBuiltin(edge.path)) continue;
      if (edge.kind === 'require-call' && ALLOWED_EXTERNALS[inputKey(edge.path)] !== undefined)
        continue;
      problems.push(`external ${edge.kind} '${edge.path}' from ${path}: not a builtin`);
    }
    if (path.startsWith('<') || path.startsWith(`${HOST_ESBUILD}:`)) continue;
    const key = inputKey(path);
    if (LOCATION_BOUND[key] !== undefined || LOCATION_INERT[key] !== undefined) continue;
    const source = readSource(path);
    // An ESM file's `__dirname`/`__filename` are free names bundled or not; CommonJS has them.
    const token = input.format === 'cjs' ? LOCATION_TOKEN : IMPORT_META_TOKEN;
    if (token.test(source)) problems.push(`location token, on neither list: ${key}`);
  }
  return problems;
}

const locationBound: Plugin = {
  name: 'rifty-location-bound',
  setup(b) {
    b.onLoad({ filter: /\.(?:[cm]?[jt]s)$/ }, (args) => {
      const key = inputKey(relative(repo, args.path));
      const bound = LOCATION_BOUND[key];
      if (bound === undefined) return undefined;
      const source = readFileSync(args.path, 'utf8');
      const loader = /\.[cm]?ts$/.test(args.path) ? 'ts' : 'js';
      if (bound === 'import.meta.url') {
        const count = source.split('import.meta.url').length - 1;
        if (count === 0) throw new Error(`${key}: no import.meta.url left to bind`);
        const contents = source.replaceAll(
          'import.meta.url',
          JSON.stringify(pathToFileURL(args.path).href),
        );
        return { contents, loader };
      }
      const own = `var __filename = ${JSON.stringify(args.path)}, __dirname = ${JSON.stringify(dirname(args.path))};\n`;
      return { contents: own + source, loader };
    });
  },
};

/** `import 'esbuild'` as the banner's `require` of its own file: no CommonJS imported from ESM. */
const hostEsbuild: Plugin = {
  name: 'rifty-host-esbuild',
  setup(b) {
    b.onResolve({ filter: /^esbuild$/ }, () => ({ path: 'esbuild', namespace: HOST_ESBUILD }));
    b.onLoad({ filter: /.*/, namespace: HOST_ESBUILD }, () => ({
      contents: `module.exports = require(${JSON.stringify(createRequire(BUNDLE_ENTRIES.case).resolve('esbuild'))});`,
      loader: 'js',
    }));
    b.onResolve({ filter: /.*/, namespace: HOST_ESBUILD }, ({ path }) => ({
      path,
      external: true,
    }));
  },
};

/** tsx 4.22's per-file transform (`node_modules/tsx/dist/index-*.mjs`), as bundle options. */
const TSX_TRANSFORM: Readonly<BuildOptions> = {
  target: `node${process.versions.node}`,
  keepNames: true,
  minifyWhitespace: true,
  sourcemap: 'inline',
  sourcesContent: false,
};

/** Every build option of a Worker bundle but its entry and output dir. */
export const KERNEL_BUNDLE_OPTIONS: Readonly<BuildOptions> = {
  ...TSX_TRANSFORM,
  absWorkingDir: repo,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  // Node 24's resolution, not esbuild's default (`module` condition and main field).
  conditions: ['module-sync', 'node-addons'],
  mainFields: ['main'],
  // Node reads neither `sideEffects` (ours name `dist/`, the bundle takes `src/`) nor PURE
  // comments: every module and call the source evaluates, the bundle evaluates.
  ignoreAnnotations: true,
  banner: { js: BUNDLE_BANNER },
  plugins: [locationBound, hostEsbuild],
  logLevel: 'silent',
  logOverride: { 'unsupported-dynamic-import': 'warning', 'unsupported-require-call': 'warning' },
};

/**
 * esbuild's `keepNames` helper: it runs at each function's creation, in plain JS too, so a guest's
 * `Object.prototype.get` must not reach its descriptor (`zlib/intrinsics`).
 */
const NAME_HELPER = '__defProp(target,"name",{value,configurable:true})';
const NAME_HELPER_OWN = '__defProp(target,"name",{__proto__:null,value,configurable:true})';

/**
 * The inline map without `names`: Node puts the name found there in place of a frame's own, and
 * code reads the frame (`agent-base` looks for net's `node:https:request`).
 */
function withoutMapNames(code: string): string {
  const mark = 'sourceMappingURL=data:application/json;base64,';
  const at = code.lastIndexOf(mark) + mark.length;
  const map = JSON.parse(Buffer.from(code.slice(at), 'base64').toString('utf8')) as object;
  const bare = JSON.stringify({ ...map, names: [] });
  return `${code.slice(0, at)}${Buffer.from(bare).toString('base64')}\n`;
}

export async function buildWorkerBundle(
  name: BundleName,
  outdir: string,
  entry: string = BUNDLE_ENTRIES[name],
): Promise<URL> {
  const result = await build({
    ...KERNEL_BUNDLE_OPTIONS,
    entryPoints: { [name]: entry },
    outdir,
    metafile: true,
    write: false,
  });
  const unresolved = result.warnings
    .filter((w) => w.id === 'unsupported-dynamic-import' || w.id === 'unsupported-require-call')
    .map((w) => `${w.location?.file}:${w.location?.line}`);
  const problems = checkBundleInputs(
    result.metafile,
    (path) => readFileSync(join(repo, path), 'utf8'),
    unresolved,
    name,
  );
  if (problems.length > 0) {
    throw new Error(`${name} worker bundle refused:\n  ${problems.join('\n  ')}`);
  }
  const code = result.outputFiles[0]?.text.split(NAME_HELPER) ?? [];
  if (code.length !== 2) throw new Error(`${name} worker bundle: esbuild's name helper not found`);
  const file = join(outdir, `${name}.mjs`);
  mkdirSync(outdir, { recursive: true });
  writeFileSync(file, withoutMapNames(code.join(NAME_HELPER_OWN)));
  return pathToFileURL(file);
}

/**
 * The kernel Worker's env: the host's minus `NODE_OPTIONS`, every other variable unchanged. With
 * `execArgv: []` no preload reaches a kernel thread by any channel: a thread runs `NODE_OPTIONS`'
 * preloads and loaders (quoted or not, loader threads included) whatever its execArgv (#665).
 */
export function kernelWorkerEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...hostProcess.env };
  Reflect.deleteProperty(env, 'NODE_OPTIONS');
  return env;
}

const bundles = new Map<BundleName, Promise<URL>>();

/** This process's bundle of a Worker: built on first use into its own temp dir, removed at exit. */
export function workerBundle(name: BundleName): Promise<URL> {
  let bundle = bundles.get(name);
  if (bundle === undefined) {
    const outdir = mkdtempSync(join(tmpdir(), `rifty-parity-${name}-`));
    const remove = (): void => rmSync(outdir, { recursive: true, force: true });
    process.once('exit', remove);
    // How vitest ends a test file's process: no 'exit' event, 17 MB left behind.
    process.once('SIGTERM', () => {
      remove();
      process.kill(process.pid, 'SIGTERM');
    });
    bundle = buildWorkerBundle(name, outdir);
    bundles.set(name, bundle);
  }
  return bundle;
}
