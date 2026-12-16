/** Root bindings for host-side kernel and net consumers. The isolate selects its own module. */
import { NotImplementedError } from '../errors.ts';
import { isChildPipe, queuePipeTask } from './child-pipe-callback.ts';
import type * as standalone from './index.ts';
import { coreBindings, createNodeStreamCore } from './node/index.ts';

export type {
  ReadableOptions,
  ReadableFromWebOptions,
  AsyncHelperOptions,
  WritableOptions,
  WritableFromWebOptions,
  WriteChunk,
  DuplexOptions,
  DuplexFromWebOptions,
  TransformOptions,
} from './index.ts';
export { bindChildPipeCallback } from './child-pipe-callback.ts';

export type Readable = standalone.Readable;
export type Writable = standalone.Writable;
export type Duplex = standalone.Duplex;
export type Transform = standalone.Transform;
export type PassThrough = standalone.PassThrough;
export type Stream = standalone.Stream;
type Namespace = Record<string, unknown>;
type Core = typeof standalone.default &
  Namespace & { promises: Namespace & { pipeline: typeof standalone.pipelinePromise } };

/** Host web streams have no Node-internal closed promise. Keep the public refusal. */
function guardWebStreams(core: Core, bindings: ReturnType<typeof coreBindings>): void {
  const { isReadableStream } = bindings.bind('internal/webstreams/readablestream') as {
    isReadableStream(value: unknown): boolean;
  };
  const { isWritableStream } = bindings.bind('internal/webstreams/writablestream') as {
    isWritableStream(value: unknown): boolean;
  };
  const { CompressionStream, DecompressionStream, TransformStream } = globalThis;
  const isWeb = (value: unknown) => isReadableStream(value) || isWritableStream(value);
  const compression = (value: unknown) =>
    (typeof CompressionStream === 'function' && value instanceof CompressionStream) ||
    (typeof DecompressionStream === 'function' && value instanceof DecompressionStream);
  // Chromium's compression transforms wait for a pull before accepting the
  // first write. Fill the adapter's own readable buffer, without consuming it.
  core.Duplex.fromWeb = new Proxy(core.Duplex.fromWeb, {
    apply(target, receiver, args) {
      const result = Reflect.apply(target, receiver, args);
      if (compression(args[0])) result.read(0);
      return result;
    },
  });
  for (const api of [core, core.promises]) {
    for (const name of ['finished', 'pipeline'] as const) {
      const fn = api[name] as (...args: unknown[]) => unknown;
      (api as Namespace)[name] = new Proxy(fn, {
        apply(target, receiver, args) {
          const webStage = (stage: unknown) =>
            isWeb(stage) || stage instanceof TransformStream || compression(stage);
          // pipeline([stages], callback) and promises.pipeline([stages], options)
          // unwrap a stage array. An iterable followed by a sink stays a source.
          const array =
            Array.isArray(args[0]) &&
            (args.length === 1 || (args.length === 2 && (api === core || !webStage(args[1]))));
          const refused =
            name === 'finished' ? isWeb(args[0]) : (array ? args[0] : args).some(webStage);
          if (refused) {
            const error = new NotImplementedError(`stream.${name}.webStream`);
            if (api === core) throw error;
            return Promise.reject(error);
          }
          return Reflect.apply(target, receiver, args);
        },
      });
    }
  }
}

interface Files {
  fs: object;
  filePromises: object;
  fileURLToPath(url: URL | string): string;
}

export function createHostStreams(
  process: object,
  files: () => Files,
  invoke?: (run: () => void) => void,
) {
  const bindings = coreBindings();
  const bind = (id: string) => {
    if (id === 'url') return { fileURLToPath: files().fileURLToPath };
    if (id === 'fs') return files().fs;
    if (id === 'internal/fs/promises') return files().filePromises;
    if (id === 'internal/process/task_queues' && invoke) {
      const tasks = bindings.bind(id) as { queueMicrotask: typeof queueMicrotask };
      return { queueMicrotask: (run: () => void) => tasks.queueMicrotask(() => invoke(run)) };
    }
    return bindings.bind(id);
  };
  const load = createNodeStreamCore(bindings.internalBinding, bind, process);
  const stream = load('stream') as Core;
  guardWebStreams(stream, bindings);
  return {
    stream,
    get classes() {
      return load('internal/fs/streams') as Namespace;
    },
  };
}
// Builtin registration follows class evaluation. The process can be re-seeded
// by the host. Node reads stdio and nextTick when it actually uses them.
interface HostProcess {
  stdout: unknown;
  stderr: unknown;
  noDeprecation?: boolean;
  nextTick(fn: (...args: unknown[]) => void, ...args: unknown[]): void;
  emitWarning(...args: unknown[]): void;
}
let activeProcess: HostProcess | undefined;
let rootFiles: Files | undefined;
export function bindRootStreams(process: object, files: Files) {
  activeProcess = process as HostProcess;
  rootFiles = files;
  return rootCore;
}

// A synchronous child can finish before its parent's first resume. If a
// data listener throws, resume_ unwinds with the tail still in the buffer.
// Deliver that tail on another parent turn, including the pending EOF.
function parentTick(pipe: Readable, run: () => void) {
  queuePipeTask(pipe, enqueueMicrotask, () => {
    const before = pipe.readableLength;
    try {
      run();
    } catch (error) {
      if (pipe.readableLength < before && pipe._readableState.flowing && !pipe.destroyed) {
        parentTick(pipe, () => {
          while (pipe._readableState.flowing && pipe.read() !== null) {}
        });
      }
      throw error;
    }
  });
}

const enqueueMicrotask = globalThis.queueMicrotask;
const rootCore = /* @__PURE__ */ createHostStreams(
  {
    platform: 'linux',
    get stdout() {
      return activeProcess?.stdout;
    },
    get stderr() {
      return activeProcess?.stderr;
    },
    get noDeprecation() {
      return activeProcess?.noDeprecation;
    },
    nextTick(fn: (...args: unknown[]) => void, ...args: unknown[]) {
      // The generated readable schedules its work with (stream, state)
      // or (state, stream). The transport owns the callback's lifetime.
      const pipe = isChildPipe(args[0] as object)
        ? args[0]
        : isChildPipe(args[1] as object)
          ? args[1]
          : null;
      if (pipe) return parentTick(pipe as Readable, () => fn(...args));
      if (activeProcess) return activeProcess.nextTick(fn, ...args);
      enqueueMicrotask(() => fn(...args));
    },
    emitWarning(...args: unknown[]) {
      if (!activeProcess) throw new NotImplementedError('process.emitWarning');
      return activeProcess.emitWarning(...args);
    },
  },
  () => {
    if (!rootFiles) throw new NotImplementedError('fs.streams');
    return rootFiles;
  },
);
export const Readable = rootCore.stream.Readable;
export const Writable = rootCore.stream.Writable;
export const Duplex = rootCore.stream.Duplex;
export const Transform = rootCore.stream.Transform;
export const PassThrough = rootCore.stream.PassThrough;
export const Stream = rootCore.stream.Stream;
export const pipeline = rootCore.stream.pipeline;
export const finished = rootCore.stream.finished;
export const compose = rootCore.stream.compose;
export const addAbortSignal = rootCore.stream.addAbortSignal;
export const getDefaultHighWaterMark = rootCore.stream.getDefaultHighWaterMark;
export const setDefaultHighWaterMark = rootCore.stream.setDefaultHighWaterMark;
export const isReadable = rootCore.stream.isReadable;
export const isWritable = rootCore.stream.isWritable;
export const isErrored = rootCore.stream.isErrored;
export const isDisturbed = rootCore.stream.isDisturbed;
export const pipelinePromise = rootCore.stream.promises.pipeline;
