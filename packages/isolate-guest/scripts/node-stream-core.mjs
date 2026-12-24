/**
 * The guest build's stream core selection (ADR-0575 §7): Node's generated core in place of io's
 * hand-written streams and runtime-js's hand-written fs streams (§3, unit 9-i), in this bundle alone.
 * One realm, one core. Eight modules, and the readers of `node-crypto.wasm` (ADR-0630) and
 * `node-glob.js` (ADR-0640), by exact path; a path the build did not reach or an anchor it did not
 * find exactly once fails the build.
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
const AMARO = `${ROOT}packages/runtime-js/src/typescript/amaro.ts`;
const NODE_CRYPTO = `${ROOT}packages/runtime-js/src/node-crypto/load.ts`;
const GLOB = `${ROOT}packages/runtime-js/src/builtins/node-glob/from-file.ts`;
const GLOB_TEXT = `${ROOT}packages/runtime-js/src/builtins/node-glob/generated/node-glob.js`;
const FS = `${ROOT}packages/runtime-js/src/builtins/fs.ts`;
const FS_FD = `${ROOT}packages/runtime-js/src/builtins/fs-fd.ts`;
const FS_FD_SYNC = `${ROOT}packages/runtime-js/src/builtins/fs-fd-sync.ts`;
const FS_STREAMS = `${ROOT}packages/runtime-js/src/builtins/fs-streams.ts`;
const GUEST_FS_STREAMS = `${ROOT}packages/isolate-guest/src/guest/node-fs-streams.ts`;
const OPEN_FILE = `${ROOT}packages/isolate-guest/src/guest/open-file.ts`;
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

/** Where `fs-fd-sync.ts` makes a descriptor's record. */
const OPENED = '  fdTable.set(fd, {\n    path: real,\n';
/** `fs-fd.ts`'s one point every operation on a descriptor's file passes, and its answer for a lost file. */
const ON_FILE = "    if (record.replaced) throw new VfsError('ENOENT', record.path);\n";

/** The record knows its file, not only its path (`open-file.ts`). */
export const withOpenedFile = (text) =>
  `${cut(text, OPENED, FS_FD_SYNC).join('  fdTable.set(fd, {\n    ino: inodeOf(real),\n    path: real,\n')}import { inodeOf } from '${OPEN_FILE}';\n`;
/** A descriptor whose file is not at its path any more has lost it, as one a `cp` replaced. */
export const withLostFile = (text) =>
  `${cut(text, ON_FILE, FS_FD).join(`    if (lostItsFile(record)) record.replaced = true;\n${ON_FILE}`)}import { lostItsFile } from '${OPEN_FILE}';\n`;

const LOADS = {
  [FS_FD_SYNC]: (text) => ({ contents: withOpenedFile(text), loader: 'ts' }),
  [FS_FD]: (text) => ({ contents: withLostFile(text), loader: 'ts' }),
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
  // No file or network to read `node-crypto.wasm` from: keys and signatures are absent here.
  [NODE_CRYPTO]: () => ({
    contents: 'export const nodeCryptoAvailable = false;\nexport const nodeCrypto = undefined;\n',
    loader: 'ts',
  }),
  // Nor `amaro.wasm`: TypeScript is refused by name (ADR-0643).
  [AMARO]: () => ({
    contents: `import { NotImplementedError } from '@riftydev/io';
      export const typeScriptAvailable = false;
      export const amaro = () => {
        throw new NotImplementedError('module-loader.typescript', 'this host has no file to read the type stripper from');
      };\n`,
    loader: 'ts',
  }),
  // The file is a script over `host` and `module` (`loadScript`): here the bundle holds it.
  [GLOB]: () => ({
    contents: `export function nodeGlobOver(host) {\nconst module = {};\n${readFileSync(GLOB_TEXT, 'utf8')}\nreturn module.exports;\n}\n`,
    loader: 'js',
  }),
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
