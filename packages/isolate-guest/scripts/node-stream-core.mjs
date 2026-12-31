/**
 * The guest build's stream core selection (ADR-0575 §7): Node's generated core in place of io's
 * hand-written streams and runtime-js's hand-written fs streams (§3, unit 9-i), in this bundle alone.
 * One realm, one core. Nine modules, and the readers of `node-crypto.wasm` (ADR-0630),
 * `http-parser.wasm` (ADR-0705), `node-glob.js`, `node-members.js`, `node-assert.js` and `node-comparisons.js`
 * (ADR-0640), `node-domain.js` (ADR-0672), `node-sockets.js`, `vm-engine.js` (ADR-0654), `module-hooks.js` (ADR-0652), `parcel-watcher.js` (ADR-0730), `node-source-map.js`
 * (ADR-0670), `fs-cp.js`, `node-options.js` (ADR-0640) and `watch-mode.js` (refused: no processes), by exact path; a path the
 * build did not reach or an anchor it did not find exactly once fails the build.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const IO_INDEX = `${ROOT}packages/io/src/index.ts`;
const IO_STREAMS = `${ROOT}packages/io/src/streams/host.ts`;
const CORE = `${ROOT}packages/io/src/streams/node/generated/node-streams.js`;
const CORE_ZLIB = `${ROOT}packages/io/src/streams/node/generated/node-zlib.js`;
const STREAM = `${ROOT}packages/runtime-js/src/builtins/process-streams.ts`;
const ZLIB = `${ROOT}packages/runtime-js/src/builtins/zlib.ts`;
const WEB_STREAMS = `${ROOT}packages/runtime-js/src/builtins/groups/web-streams.ts`;
const NODE_TEST = `${ROOT}packages/runtime-js/src/builtins/groups/node-test.ts`;
const AMARO = `${ROOT}packages/runtime-js/src/typescript/amaro.ts`;
const SOURCE_MAP = `${ROOT}packages/runtime-js/src/source-maps/from-file.ts`;
const SOURCE_MAP_TEXT = `${ROOT}packages/runtime-js/src/source-maps/generated/node-source-map.js`;
const NODE_CRYPTO = `${ROOT}packages/runtime-js/src/node-crypto/load.ts`;
const OPENSSL = `${ROOT}packages/runtime-js/src/node-crypto/generated/openssl-version.ts`;
const HTTP_PARSER = `${ROOT}packages/runtime-js/src/node-http-parser/load.ts`;
const ASSERT = `${ROOT}packages/runtime-js/src/builtins/node-assert/from-file.ts`;
const ASSERT_TEXT = `${ROOT}packages/runtime-js/src/builtins/node-assert/generated/node-assert.js`;
const COMPARISONS = `${ROOT}packages/runtime-js/src/builtins/deep-equal/from-file.ts`;
const COMPARISONS_TEXT = `${ROOT}packages/runtime-js/src/builtins/deep-equal/generated/node-comparisons.js`;
const DOMAIN = `${ROOT}packages/runtime-js/src/builtins/node-domain/from-file.ts`;
const DOMAIN_TEXT = `${ROOT}packages/runtime-js/src/builtins/node-domain/generated/node-domain.js`;
const MEMBERS = `${ROOT}packages/runtime-js/src/builtins/node-members/from-file.ts`;
const MEMBERS_TEXT = `${ROOT}packages/runtime-js/src/builtins/node-members/generated/node-members.js`;
const SOCKETS = `${ROOT}packages/runtime-js/src/builtins/node-sockets/from-file.ts`;
const SOCKETS_TEXT = `${ROOT}packages/runtime-js/src/builtins/node-sockets/generated/node-sockets.js`;
const GLOB = `${ROOT}packages/runtime-js/src/builtins/node-glob/from-file.ts`;
const GLOB_TEXT = `${ROOT}packages/runtime-js/src/builtins/node-glob/generated/node-glob.js`;
const VM_ENGINE = `${ROOT}packages/runtime-js/src/builtins/vm/engine-from-file.ts`;
const VM_ENGINE_TEXT = `${ROOT}packages/runtime-js/src/builtins/vm/generated/vm-engine.js`;
const MODULE_HOOKS = `${ROOT}packages/runtime-js/src/module-loader/hooked-loading-from-file.ts`;
const MODULE_HOOKS_TEXT = `${ROOT}packages/runtime-js/src/module-loader/generated/module-hooks.js`;
const BETTER_SQLITE3 = `${ROOT}packages/runtime-js/src/builtins/better-sqlite3/index.ts`;
const PARCEL_WATCHER = `${ROOT}packages/runtime-js/src/builtins/parcel-watcher/from-file.ts`;
const PARCEL_WATCHER_TEXT = `${ROOT}packages/runtime-js/src/builtins/parcel-watcher/generated/parcel-watcher.js`;
const FILE_HANDLE = `${ROOT}packages/runtime-js/src/builtins/fs-filehandle-from-file.ts`;
const FS_CP = `${ROOT}packages/runtime-js/src/builtins/fs-cp/from-file.ts`;
const FS_CP_TEXT = `${ROOT}packages/runtime-js/src/builtins/fs-cp/generated/fs-cp.js`;
const NODE_OPTIONS = `${ROOT}packages/runtime-js/src/internal/node-options/from-file.ts`;
const NODE_OPTIONS_TEXT = `${ROOT}packages/runtime-js/src/internal/node-options/generated/node-options.js`;
const WATCH_MODE = `${ROOT}packages/runtime-js/src/builtins/watch-mode/from-file.ts`;
const FS = `${ROOT}packages/runtime-js/src/builtins/fs.ts`;
const FS_STREAMS = `${ROOT}packages/runtime-js/src/builtins/fs-streams.ts`;
const GUEST_FS_STREAMS = `${ROOT}packages/isolate-guest/src/guest/node-fs-streams.ts`;
const GUEST_STREAMS = `${ROOT}packages/isolate-guest/src/guest/node-streams.ts`;

const MARK = '__RIFTY_NODE_STREAM_CORE__';
/** The generated core's one import: io's primordials, which the inserted text takes as its parameter. */
const IMPORT =
  "import { primordials as setPrimordials } from '../../../primordials/node-primordials.ts';\n";
/** `text` cut at the only match of `anchor`. */
function cut(text, anchor, where) {
  const parts = text.split(anchor);
  if (parts.length !== 2)
    throw new Error(`guest bundle: ${anchor} found ${parts.length - 1} times in ${where}`);
  return parts;
}

/** The files `heldScript` puts in: esbuild lists none of them as its input. */
export const HELD_FILES = [];
/** The file is a script over `host` and `module` (`loadScript`): here the bundle holds it. */
const heldScript = (name, file) => {
  HELD_FILES.push(file);
  return () => ({
    contents: `export function ${name}(host) {\nconst module = {};\n${readFileSync(file, 'utf8')}\nreturn module.exports;\n}\n`,
    loader: 'js',
  });
};

const LOADS = {
  // The isolate's single process creates its core after setUp installed its globals.
  [STREAM]: () => ({
    contents: `
      import { Stream, registerBuiltin, NotImplementedError } from '@riftydev/io';
      export function installRootStreams() { registerBuiltin('stream', () => Stream); }
      export function processStreams() { throw new NotImplementedError('isolate-host.child_process.ChildProcess'); }
    `,
    loader: 'ts',
  }),
  // Its `class Gzip extends Transform` evaluates at load. The guest's `zlib` is Node's lib/zlib.js
  // on the core (`node-streams.ts` `loadZlib`), and this module's importers register it.
  [ZLIB]: () => ({ contents: 'export default undefined;\n', loader: 'ts' }),
  // No browser here to install Node's web streams over: `stream/web` is the realm's globals, the
  // isolate's ceilings (`installCeilingGlobals`).
  [WEB_STREAMS]: () => ({
    contents: `import streamWebModule from '../stream-web.ts';
      export const webStreamsBuiltins = { builtins: { 'stream/web': () => streamWebModule } };\n`,
    loader: 'ts',
  }),
  // No file or network to read `node-crypto.wasm` from: keys and signatures are absent here.
  [NODE_CRYPTO]: () => ({
    contents: 'export const nodeCryptoAvailable = false;\nexport const nodeCrypto = undefined;\n',
    loader: 'ts',
  }),
  [OPENSSL]: () => ({ contents: 'export const OPENSSL_VERSION = undefined;\n', loader: 'ts' }),
  // Nor `http-parser.wasm`: a request over a program's own socket is refused by name.
  [HTTP_PARSER]: () => ({
    contents: `import { NotImplementedError } from '@riftydev/io';
      export const loadHttpParser = () => {
        throw new NotImplementedError('http.HTTPParser', 'this host has no http-parser.wasm');
      };\n`,
    loader: 'ts',
  }),
  // Nor `better-sqlite3.wasm` (ADR-0743).
  [BETTER_SQLITE3]: () => ({
    contents: `import { NotImplementedError } from '@riftydev/io';
      export const betterSqlite3Binding = () => {
        throw new NotImplementedError('better-sqlite3', 'this host has no better-sqlite3.wasm');
      };\n`,
    loader: 'ts',
  }),
  // Nor `node-test.js`: `node:test` is absent here (ADR-0700).
  [NODE_TEST]: () => ({
    contents: 'export const nodeTestBuiltins = { builtins: {} };\n',
    loader: 'ts',
  }),
  // Nor `amaro.wasm`: TypeScript is refused by name (ADR-0680).
  [AMARO]: () => ({
    contents: `import { NotImplementedError } from '@riftydev/io';
      export const typeScriptAvailable = false;
      export const amaro = () => {
        throw new NotImplementedError('module-loader.typescript', 'this host has no file to read the type stripper from');
      };\n`,
    loader: 'ts',
  }),
  // Nor a process to watch, or to tell of its modules: `--watch` is refused before this.
  [WATCH_MODE]: () => ({
    contents: `import { NotImplementedError } from '@riftydev/io';
      export const watchModeFromFile = () => {
        throw new NotImplementedError('node.option.--watch', 'this host starts no process');
      };\n`,
    loader: 'ts',
  }),
  // Its `structuredClone` knows the class from the start: in the bundle, not behind `node-members.js`.
  [FILE_HANDLE]: () => ({
    contents:
      "export { createFileHandles as fileHandlesOver } from './node-members/file-handle.ts';\n",
    loader: 'ts',
  }),
  [ASSERT]: heldScript('nodeAssertOver', ASSERT_TEXT),
  [COMPARISONS]: heldScript('nodeComparisonsOver', COMPARISONS_TEXT),
  [DOMAIN]: heldScript('nodeDomainOver', DOMAIN_TEXT),
  [MEMBERS]: heldScript('nodeMembersOver', MEMBERS_TEXT),
  [SOCKETS]: heldScript('nodeSocketsOver', SOCKETS_TEXT),
  [GLOB]: heldScript('nodeGlobOver', GLOB_TEXT),
  [VM_ENGINE]: heldScript('vmEngineOver', VM_ENGINE_TEXT),
  [MODULE_HOOKS]: heldScript('hookedLoadingOver', MODULE_HOOKS_TEXT),
  [PARCEL_WATCHER]: heldScript('parcelWatcherOver', PARCEL_WATCHER_TEXT),
  [FS_CP]: heldScript('copyPathsOver', FS_CP_TEXT),
  [NODE_OPTIONS]: heldScript('nodeOptionsOver', NODE_OPTIONS_TEXT),
  [SOURCE_MAP]: heldScript('nodeSourceMapOver', SOURCE_MAP_TEXT),
  // `withStreamCore` puts the text in: printed by esbuild, 40 of Node's functions are renamed.
  [CORE]: () => ({
    contents: `${IMPORT}const core = ${MARK}(setPrimordials);\nexport default core.createNodeStreamCore;\nexport const evaluateNodeZlib = core.evaluateNodeZlib;\n`,
    loader: 'js',
  }),
  // lib/zlib.js's own file: its text goes in with the core's, in one expression.
  [CORE_ZLIB]: () => ({
    contents: "export { evaluateNodeZlib } from './node-streams.js';\n",
    loader: 'js',
  }),
};

export const nodeStreamCore = {
  name: 'node-stream-core',
  setup(build) {
    const reached = new Set();
    build.onStart(() => reached.clear());
    build.onResolve({ filter: /^\.\/streams\/host\.ts$/ }, ({ importer }) => {
      if (importer !== IO_INDEX) return undefined;
      reached.add(IO_STREAMS);
      return { path: GUEST_STREAMS };
    });
    build.onResolve({ filter: /^\.\/fs-streams\.ts$/ }, ({ importer }) => {
      if (importer !== FS) return undefined;
      reached.add(FS_STREAMS);
      return { path: GUEST_FS_STREAMS };
    });
    build.onLoad({ filter: /\.[jt]s$/ }, ({ path }) => {
      const load = LOADS[path];
      if (load === undefined) return undefined;
      reached.add(path);
      return load(readFileSync(path, 'utf8'));
    });
    build.onEnd(({ errors }) => {
      const missed = [IO_STREAMS, FS_STREAMS, ...Object.keys(LOADS)].filter(
        (path) => !reached.has(path),
      );
      if (errors.length === 0 && missed.length > 0)
        throw new Error(`guest bundle: stream core selection did not meet ${missed}`);
    });
  },
};

/**
 * The two generated modules (strict, as an ES module is) as one expression of the core's import: their
 * two functions, the core's factory and Node's lib/zlib.js over a core (which imports nothing).
 */
export function coreExpression(text, zlibText) {
  const own = cut(text, IMPORT, CORE).join('');
  const [head, core] = cut(own, /^export default (?=function createNodeStreamCore\()/m, CORE);
  const [zlibHead, zlib] = cut(zlibText, /^export (?=function evaluateNodeZlib\()/m, CORE_ZLIB);
  return `((setPrimordials) => {\n'use strict';\n${head.replace(/^export (?=const )/gm, '')}${core}${zlibHead}${zlib}return { createNodeStreamCore, evaluateNodeZlib };\n})`;
}

/** The bundle with the generated files' text, as generated, in place of the mark. */
export const withStreamCore = (bundle) =>
  cut(bundle, MARK, 'the bundle').join(
    coreExpression(readFileSync(CORE, 'utf8'), readFileSync(CORE_ZLIB, 'utf8')),
  );
