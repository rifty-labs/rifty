import {
  createHostStreams,
  installAbortSignalPatch,
  primordials,
  registerBuiltin,
  selectRootStreams,
} from '@riftydev/io';
import fsModule, { FileHandle, kRef, kUnref } from './fs.ts';
import { installInputStream } from './process-stdin-reader.ts';
import { installOutputStreams } from './process-stdio-writer.ts';

type Namespace = Record<string, unknown>;
type ProcessStreams = ReturnType<typeof createHostStreams>['stream'];
type Class = new (path: unknown, options?: unknown) => object;
interface ProcessCore {
  stream: ProcessStreams;
  fs: Namespace;
  descriptors: PropertyDescriptorMap;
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
  if (previous) return previous;
  installAbortSignalPatch();
  const fs: Namespace = invoke
    ? Object.defineProperties({}, Object.getOwnPropertyDescriptors(fsModule))
    : fsModule;
  const { stream, classes } = createHostStreams(
    process,
    streamsFs(fs),
    { FileHandle, kRef, kUnref },
    invoke,
  );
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
  if (invoke) Object.defineProperties(fs, descriptors);
  const core = { stream, fs, descriptors, Duplex: stream.Duplex, Writable: stream.Writable };
  cores.set(process, core);
  installOutputStreams(process, stream.Duplex);
  installInputStream(process, stream.Duplex);
  return core;
}

let selected: object | undefined;
export function installRootStreams(process: object) {
  if (selected === process) return;
  const { stream, fs, descriptors } = processStreams(process);
  Object.defineProperties(fs, descriptors);
  selectRootStreams(stream);
  registerBuiltin('stream', () => stream);
  registerBuiltin('stream/promises', () => stream.promises);
  selected = process;
}
