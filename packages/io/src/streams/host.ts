/** Root bindings for host-side kernel and net consumers. The isolate selects its own module. */
import { NotImplementedError } from '../errors.ts';
import * as standalone from './index.ts';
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
export let Readable = standalone.Readable;
export let Writable = standalone.Writable;
export let Duplex = standalone.Duplex;
export let Transform = standalone.Transform;
export let PassThrough = standalone.PassThrough;
export let Stream = standalone.Stream;
export let pipeline = standalone.pipeline;
export let pipelinePromise = standalone.pipelinePromise;
export let finished = standalone.finished;
export let compose = standalone.compose;
export let addAbortSignal = standalone.addAbortSignal;
export let getDefaultHighWaterMark = standalone.getDefaultHighWaterMark;
export let setDefaultHighWaterMark = standalone.setDefaultHighWaterMark;
export let isReadable = standalone.isReadable;
export let isWritable = standalone.isWritable;
export let isErrored = standalone.isErrored;
export let isDisturbed = standalone.isDisturbed;

type Namespace = Record<string, unknown>;
type Core = typeof standalone.default &
  Namespace & { promises: Namespace & { pipeline: typeof pipelinePromise } };

type StreamBase = 'Readable' | 'Duplex' | 'Transform';
const subclasses: { ctor: { prototype: object }; base: StreamBase }[] = [];
/** HTTP and gzip classes load before runtime-js installs the process. */
export function streamSubclass(ctor: { prototype: object }, base: StreamBase): void {
  subclasses.push({ ctor, base });
}

export function selectRootStreams(stream: Core): void {
  ({
    Readable,
    Writable,
    Duplex,
    Transform,
    PassThrough,
    Stream,
    pipeline,
    finished,
    compose,
    addAbortSignal,
    getDefaultHighWaterMark,
    setDefaultHighWaterMark,
    isReadable,
    isWritable,
    isErrored,
    isDisturbed,
  } = stream);
  pipelinePromise = stream.promises.pipeline;
  for (const { ctor, base } of subclasses) {
    Object.setPrototypeOf(ctor, stream[base]);
    Object.setPrototypeOf(ctor.prototype, stream[base].prototype);
  }
}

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

export function createHostStreams(
  process: object,
  fs: object,
  filePromises: object,
  invoke?: (run: () => void) => void,
) {
  const bindings = coreBindings();
  const bind = (id: string) => {
    if (id === 'fs') return fs;
    if (id === 'internal/fs/promises') return filePromises;
    if (id === 'internal/process/task_queues' && invoke) {
      const tasks = bindings.bind(id) as { queueMicrotask: typeof queueMicrotask };
      return { queueMicrotask: (run: () => void) => tasks.queueMicrotask(() => invoke(run)) };
    }
    return bindings.bind(id);
  };
  const load = createNodeStreamCore(bindings.internalBinding, bind, process);
  const stream = load('stream') as Core;
  guardWebStreams(stream, bindings);
  return { stream, classes: load('internal/fs/streams') as Namespace };
}
