import { bindRootStreams, createHostStreams, primordials, registerBuiltin } from '@riftydev/io';
import { groupHooks } from '../internal/group-hooks.ts';
import { fileURLToPathPosix } from '../internal/posix-file-url.ts';
import { isFileHandle, kRef, kUnref, openForStreams } from './fs-filehandle.ts';
import fsModule, { promises } from './fs.ts';
import { wrapFunction } from './host-async-hold.ts';
import type { InProcess } from './node-members/file-handle.ts';
import { installInputStream } from './process-stdin-reader.ts';
import { installOutputStreams } from './process-stdio-writer.ts';

type Namespace = Record<string, unknown>;
type ProcessStreams = ReturnType<typeof createHostStreams>['stream'];
type Class = new (path: unknown, options?: unknown) => object;
interface ProcessCore {
  child: boolean;
  childWebStreams: ReturnType<typeof createHostStreams>['childWebStreams'];
  zlibCore: ReturnType<typeof createHostStreams>['zlibCore'];
  stream: ProcessStreams;
  fs: Namespace;
  descriptors: PropertyDescriptorMap;
  Readable: ProcessStreams['Readable'];
  Duplex: ProcessStreams['Duplex'];
  Writable: ProcessStreams['Writable'];
}
const cores = new primordials.SafeWeakMap<object, ProcessCore>();

/** The live fs receiver must survive a detached method read by internal/fs/streams. */
function streamsFs(fs: Namespace) {
  return new Proxy(
    {},
    {
      get(_, key: string) {
        const member = fs[key];
        return typeof member === 'function'
          ? (...args: unknown[]) => Reflect.apply(member, fs, args)
          : member;
      },
    },
  );
}

/**
 * A same-realm child's fs functions run as its process whenever called: past an await the realm's
 * active process is another's, and a request asked there joins that one's pool (B04).
 */
function bindToProcess(namespaces: Namespace[], run: InProcess): void {
  const bound = new Map<unknown, unknown>(); // `fs` and `fs.promises` share some functions
  for (const namespace of namespaces)
    for (const key of Reflect.ownKeys(namespace)) {
      const descriptor = Object.getOwnPropertyDescriptor(namespace, key);
      const value = descriptor?.value;
      if (typeof value !== 'function') continue;
      if (!bound.has(value))
        bound.set(
          value,
          wrapFunction(value, {
            apply: (target, self, args) => run(() => Reflect.apply(target, self, args)),
          }),
        );
      Object.defineProperty(namespace, key, { ...descriptor, value: bound.get(value) });
    }
}

export function processStreams(
  process: object,
  invoke?: (run: () => void) => void,
  run?: InProcess,
): ProcessCore {
  const previous = cores.get(process);
  if (previous?.child) return previous;
  const fs: Namespace =
    previous?.fs ??
    (invoke ? Object.defineProperties({}, Object.getOwnPropertyDescriptors(fsModule)) : fsModule);
  // Node's streams ask `fd instanceof FileHandle` only.
  const filePromises = { FileHandle: { [Symbol.hasInstance]: isFileHandle }, kRef, kUnref };
  const files = { fs: streamsFs(fs), filePromises, fileURLToPath: fileURLToPathPosix };
  const root = invoke ? undefined : bindRootStreams(process, files);
  if (previous) return previous;
  const { stream, classes, zlibCore, childWebStreams } =
    root ?? createHostStreams(process, () => files, invoke);
  let ReadStream = classes.ReadStream as Class;
  let WriteStream = classes.WriteStream as Class;
  let FileReadStream = ReadStream;
  let FileWriteStream = WriteStream;
  const accessors = {
    get ReadStream() {
      return ReadStream;
    },
    set ReadStream(value) {
      ReadStream = value;
    },
    get WriteStream() {
      return WriteStream;
    },
    set WriteStream(value) {
      WriteStream = value;
    },
    get FileReadStream() {
      return FileReadStream;
    },
    set FileReadStream(value) {
      FileReadStream = value;
    },
    get FileWriteStream() {
      return FileWriteStream;
    },
    set FileWriteStream(value) {
      FileWriteStream = value;
    },
    createReadStream(path: unknown, options?: unknown) {
      return new ReadStream(path, options);
    },
    createWriteStream(path: unknown, options?: unknown) {
      return new WriteStream(path, options);
    },
  };
  const descriptors = Object.getOwnPropertyDescriptors(accessors);
  if (invoke) {
    Object.defineProperties(fs, descriptors);
    const childPromises = Object.defineProperties(
      {},
      {
        ...Object.getOwnPropertyDescriptors(promises),
        open: {
          value: openForStreams(fs as { ReadStream: Class; WriteStream: Class }),
          enumerable: true,
          writable: true,
          configurable: true,
        },
      },
    );
    Object.defineProperty(fs, 'promises', { get: () => childPromises });
    if (run) bindToProcess([fs, childPromises], run);
  }
  const core = {
    child: !!invoke,
    zlibCore,
    childWebStreams,
    stream,
    fs,
    descriptors,
    Readable: stream.Readable,
    Duplex: stream.Duplex,
    Writable: stream.Writable,
  };
  cores.set(process, core);
  installOutputStreams(process, stream.Duplex);
  installInputStream(process, stream.Duplex);
  return core;
}

let selected: object | undefined;
export function installRootStreams(process: object) {
  const core = processStreams(process);
  // A new process, a new `zlib`: only where the realm carries the group (`groups/zlib.ts`).
  const zlib = groupHooks.zlib;
  if (zlib !== undefined) registerBuiltin('zlib', () => zlib(core.zlibCore));
  if (selected === process) return;
  const { stream, fs, descriptors } = core;
  Object.defineProperties(fs, descriptors);

  registerBuiltin('stream', () => stream);
  registerBuiltin('stream/promises', () => stream.promises);
  selected = process;
}
