import { bindRootStreams, createHostStreams, primordials, registerBuiltin } from '@riftydev/io';
import { fileURLToPathPosix } from '../internal/posix-file-url.ts';
import { openForStreams } from './fs-filehandle.ts';
import fsModule, { FileHandle, kRef, kUnref, promises } from './fs.ts';
import { installInputStream } from './process-stdin-reader.ts';
import { installOutputStreams } from './process-stdio-writer.ts';

import zlibModule from './zlib.ts';

type Namespace = Record<string, unknown>;
type ProcessStreams = ReturnType<typeof createHostStreams>['stream'];
type Class = new (path: unknown, options?: unknown) => object;
interface ProcessCore {
  child: boolean;
  childWebStreams: ReturnType<typeof createHostStreams>['childWebStreams'];
  loadZlib: ReturnType<typeof createHostStreams>['loadZlib'];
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

export function processStreams(process: object, invoke?: (run: () => void) => void): ProcessCore {
  const previous = cores.get(process);
  if (previous?.child) return previous;
  const fs: Namespace =
    previous?.fs ??
    (invoke ? Object.defineProperties({}, Object.getOwnPropertyDescriptors(fsModule)) : fsModule);
  const filePromises = { FileHandle, kRef, kUnref };
  const files = { fs: streamsFs(fs), filePromises, fileURLToPath: fileURLToPathPosix };
  const root = invoke ? undefined : bindRootStreams(process, files);
  if (previous) return previous;
  const { stream, classes, loadZlib, childWebStreams } =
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
  }
  const core = {
    child: !!invoke,
    loadZlib,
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
  registerBuiltin('zlib', () => zlibModule(core.loadZlib));
  if (selected === process) return;
  const { stream, fs, descriptors } = core;
  Object.defineProperties(fs, descriptors);

  registerBuiltin('stream', () => stream);
  registerBuiltin('stream/promises', () => stream.promises);
  selected = process;
}
