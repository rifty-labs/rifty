/**
 * `@riftydev/io` — shared primitives layer.
 *
 * Per ADR-0012, this package owns the Node-compatible primitives consumed by
 * `@riftydev/runtime-js`, `@riftydev/kernel`, and `@riftydev/net`:
 *   - `NotImplementedError` for loud, structured "not yet" stubs.
 *   - `EventEmitter`: Node v24.16.0's `lib/events.js`, generated (`events/`).
 *   - `Buffer` factory + per-instance method patching.
 *   - Stream primitives: `Readable`, `Writable`, `Duplex`, `Transform`,
 *     `PassThrough`, plus `pipeline` and `finished` helpers.
 *   - `node:` builtin registry (`registerBuiltin` / `loadBuiltin` /
 *     `isBuiltinSpecifier` / `listBuiltins`) — see ADR-0035.
 *   - Preview-protocol addressing primitives (`PREVIEW_PREFIX_RE`,
 *     `PREVIEW_LOCAL_HOST`, `synthesizePreviewUrl`, `parsePreviewPath`) —
 *     see ADR-0036.
 *   - `ProcessExit` and its numeric shell status (`shellCommandExitCode`).
 *
 * Higher layers re-export these through their Node-shape adapters (e.g.
 * `runtime-js/src/builtins/{events,buffer,stream}.ts`).
 */

// Every non-stream export: `./internal/primitives`, which the no-COI owner's start graph imports.
export * from './primitives.ts';
export {
  Readable,
  Writable,
  Duplex,
  Transform,
  PassThrough,
  Stream,
  pipeline,
  pipelinePromise,
  finished,
  compose,
  addAbortSignal,
  getDefaultHighWaterMark,
  setDefaultHighWaterMark,
  isReadable,
  isWritable,
  isErrored,
  isDisturbed,
  bindChildPipeCallback,
  pipeTask,
  rootStreamTick,
  type ReadableOptions,
  type ReadableFromWebOptions,
  type AsyncHelperOptions,
  type WritableOptions,
  type WritableFromWebOptions,
  type WriteChunk,
  type DuplexOptions,
  type DuplexFromWebOptions,
  type TransformOptions,
  createHostStreams,
  bindRootStreams,
  browserWebStreams,
} from './streams/host.ts';
// Node's lib/zlib.js on a core (`createNodeZlib`): `@riftydev/io/internal/zlib`, which only what
// composes zlib imports (ADR-0616); a value re-exported here would load beside the stream core.
export type { NodeZlibCore } from './streams/zlib.ts';
