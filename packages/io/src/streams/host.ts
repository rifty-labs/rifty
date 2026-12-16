/** Root bindings for host-side kernel and net consumers. The isolate selects its own module. */
import { readBuiltinUncached } from '../builtin-registry.ts';
import { NotImplementedError } from '../errors.ts';
import { primordials } from '../primordials/node-primordials.ts';
import { isChildPipe, queuePipeTask } from './child-pipe-callback.ts';
import type * as standalone from './index.ts';
import { coreBindings, createNodeStreamCore } from './node/index.ts';
import { zlibConstants } from './node/zlib-constants.ts';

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
export { bindChildPipeCallback, pipeTask } from './child-pipe-callback.ts';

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

// Node exposes these names even when a bundler has renamed the bindings.
// Set them once per core so a guest's subsequent redefinition survives.
function preserveName(ctor: unknown, value: string): void {
  primordials.ObjectDefineProperty(ctor as object, 'name', {
    __proto__: null,
    value,
  } as PropertyDescriptor);
}

export function createHostStreams(
  process: object | undefined,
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
  let zlibBinding: object | undefined;
  const load = createNodeStreamCore(
    (id) => {
      if (id === 'zlib' && zlibBinding) return zlibBinding;
      if (id === 'constants' && zlibBinding) return { zlib: zlibConstants() };
      return bindings.internalBinding(id);
    },
    bind,
    streamProcess(process as HostProcess | undefined),
  );
  const stream = load('stream') as Core;
  preserveName(stream.Stream, 'Stream');
  preserveName(stream.Readable, 'Readable');
  preserveName(stream.Writable, 'Writable');
  preserveName(stream.Duplex, 'Duplex');
  preserveName(stream.Transform, 'Transform');
  preserveName(stream.PassThrough, 'PassThrough');
  preserveName((stream.Readable as unknown as Namespace).ReadableState, 'ReadableState');
  preserveName((stream.Writable as unknown as Namespace).WritableState, 'WritableState');
  guardWebStreams(stream, bindings);
  let classes: Namespace | undefined;
  return {
    stream,
    loadZlib(binding: object) {
      zlibBinding = binding;
      // The SDK reuses the root stream core across commands. Only the process
      // registry may cache its zlib module, never the core's module record.
      try {
        const record = (
          load as unknown as { moduleOf(id: string): { exports: Namespace; loaded: boolean } }
        ).moduleOf('zlib');
        const zlib = record.exports;
        record.loaded = false;
        record.exports = {};
        return zlib;
      } finally {
        zlibBinding = undefined;
      }
    },
    get classes() {
      if (!classes) {
        classes = load('internal/fs/streams') as Namespace;
        preserveName(classes.ReadStream, 'ReadStream');
        preserveName(classes.WriteStream, 'WriteStream');
      }
      return classes;
    },
  };
}
// Builtin registration follows class evaluation. The process can be re-seeded
// by the host. Node reads stdio and nextTick when it actually uses them.
interface HostProcess {
  platform: string;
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
export function rootStreamTick(fn: (...args: unknown[]) => void, ...args: unknown[]) {
  if (activeProcess) return activeProcess.nextTick(fn, ...args);
  enqueueMicrotask(() => fn(...args));
}

function streamProcess(child?: HostProcess) {
  return {
    platform: child?.platform ?? 'linux',
    // pipe() leaves the calling process’s stdio open, including from a root HTTP or zlib stream.
    get stdout() {
      return (child ?? readBuiltinUncached('process') ?? activeProcess)?.stdout;
    },
    get stderr() {
      return (child ?? readBuiltinUncached('process') ?? activeProcess)?.stderr;
    },
    get noDeprecation() {
      return (child ?? activeProcess)?.noDeprecation;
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
      if (child) return child.nextTick(fn, ...args);
      rootStreamTick(fn, ...args);
    },
    emitWarning(...args: unknown[]) {
      const owner = child ?? activeProcess;
      if (!owner) throw new NotImplementedError('process.emitWarning');
      return owner.emitWarning(...args);
    },
  };
}

const rootCore = /* @__PURE__ */ createHostStreams(undefined, () => {
  if (!rootFiles) throw new NotImplementedError('fs.streams');
  return rootFiles;
});
export const Readable = rootCore.stream.Readable;
export const Writable = rootCore.stream.Writable;
export const Duplex = rootCore.stream.Duplex;
export const Transform = rootCore.stream.Transform;
export const PassThrough = rootCore.stream.PassThrough;
export const Stream = rootCore.stream.Stream;
// Only the public ESM helpers have callback-free overloads.
function optionalCallback<T extends (...args: never[]) => unknown>(fn: T, key: string) {
  return new Proxy(fn, {
    apply(target, self, args) {
      const call = typeof args.at(-1) === 'function' ? target : rootCore.stream.promises[key];
      return Reflect.apply(call as T, self, args);
    },
  });
}
export const pipeline = /* @__PURE__ */ optionalCallback(rootCore.stream.pipeline, 'pipeline');
export const finished = /* @__PURE__ */ optionalCallback(rootCore.stream.finished, 'finished');
export const compose = rootCore.stream.compose;
export const addAbortSignal = rootCore.stream.addAbortSignal;
export const getDefaultHighWaterMark = rootCore.stream.getDefaultHighWaterMark;
export const setDefaultHighWaterMark = rootCore.stream.setDefaultHighWaterMark;
export const isReadable = rootCore.stream.isReadable;
export const isWritable = rootCore.stream.isWritable;
export const isErrored = rootCore.stream.isErrored;
export const isDisturbed = rootCore.stream.isDisturbed;
export const pipelinePromise = rootCore.stream.promises.pipeline;
