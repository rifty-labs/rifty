/** Root bindings for host-side kernel and net consumers. The isolate selects its own module. */
import { NotImplementedError } from '../errors.ts';
import * as standalone from './index.ts';
import { coreBindings, createNodeStreamCore } from './node/index.ts';

export type {
  ReadableOptions, ReadableFromWebOptions, AsyncHelperOptions, WritableOptions,
  WritableFromWebOptions, WriteChunk, DuplexOptions, DuplexFromWebOptions, TransformOptions,
} from './index.ts';
export { bindChildPipeCallback } from './child-pipe-callback.ts';

export type Readable = standalone.Readable;
export type Writable = standalone.Writable;
export type Duplex = standalone.Duplex;
export type Transform = standalone.Transform;
export type PassThrough = standalone.PassThrough;
export type Stream = standalone.Stream;
export let { Readable, Writable, Duplex, Transform, PassThrough, Stream, pipeline, pipelinePromise,
  finished, compose, addAbortSignal, getDefaultHighWaterMark, setDefaultHighWaterMark,
  isReadable, isWritable, isErrored, isDisturbed } = standalone;

type Namespace = Record<string, unknown>;
type Core = typeof standalone.default & Namespace & { promises: Namespace & { pipeline: typeof pipelinePromise } };

const subclasses: { ctor: Function; base: 'Readable' | 'Transform' }[] = [];
/** HTTP and gzip classes load before runtime-js installs the process. */
export function streamSubclass(ctor: Function, base: 'Readable' | 'Transform'): void {
  subclasses.push({ ctor, base });
}

export function selectRootStreams(stream: Core): void {
  ({ Readable, Writable, Duplex, Transform, PassThrough, Stream, pipeline,
    finished, compose, addAbortSignal, getDefaultHighWaterMark, setDefaultHighWaterMark,
    isReadable, isWritable, isErrored, isDisturbed } = stream);
  pipelinePromise = stream.promises.pipeline;
  for (const {ctor, base} of subclasses) {
    Object.setPrototypeOf(ctor, stream[base]);
    Object.setPrototypeOf(ctor.prototype, stream[base].prototype);
  }
}

/** Host web streams have no Node-internal closed promise. Keep the public refusal. */
function guardWebStreams(core: Core): void {
  const isWeb = (value: unknown) => value instanceof ReadableStream ||
    value instanceof WritableStream || value instanceof TransformStream;
  for (const api of [core, core.promises]) {
    for (const name of ['finished','pipeline'] as const) {
      const fn = api[name] as (...args: unknown[]) => unknown;
      (api as Namespace)[name] = new Proxy(fn, {
        apply(target, receiver, args) {
          const stages = name === 'finished' ? [args[0]] : Array.isArray(args[0]) && args.length <= (api === core ? 2 : 1) ? args[0] : args;
          if (stages.some(isWeb)) {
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

export function createHostStreams(process: object, fs: object, filePromises: object, invoke?: (run: () => void) => void) {
  const bindings = coreBindings();
  const bind = (id: string) => {
    if (id === 'fs') return fs;
    if (id === 'internal/fs/promises') return filePromises;
    if (id === 'internal/process/task_queues' && invoke) {
      const tasks = bindings.bind(id) as {queueMicrotask: typeof queueMicrotask};
      return {queueMicrotask: (run: () => void) => tasks.queueMicrotask(() => invoke(run))};
    }
    return bindings.bind(id);
  };
  const load = createNodeStreamCore(bindings.internalBinding, bind, process);
  const stream = load('stream') as Core;
  guardWebStreams(stream);
  return { stream, classes: load('internal/fs/streams') as Namespace };
}
