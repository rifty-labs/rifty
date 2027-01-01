/**
 * `fs.promises.open` and what knows its `FileHandle`: the class is made by the first `open`
 * (`node-members/file-handle.ts`), so before it nothing is one.
 */
import {
  NotImplementedError,
  loadBuiltin,
  markTransferMode,
  normalizeEncoding,
  primordials,
  readLinesInterface,
  unknownEncodingError,
  unpooledConcat,
  unpooledCopy,
  unpooledFromString,
} from '@riftydev/io';
import { invalidArgType } from '../internal/node-received.ts';
import { Buffer } from './buffer.ts';
import { EventEmitter } from './events.ts';
import {
  getOptions,
  isCustomIterable,
  notBytes,
  validateBoolean,
  validatedInteger,
  validatedPath,
} from './fs-arguments.ts';
import {
  fdatasync,
  fsync,
  heldAtCall,
  heldViews,
  readViewsSync,
  viewsOf,
  writeViewsSync,
} from './fs-fd-io.ts';
import {
  closeSync,
  fstatSync,
  ftruncateSync,
  futimesAt,
  openSync,
  readSync,
  writeSync,
} from './fs-fd-sync.ts';
import { fileHandlesOver } from './fs-filehandle-from-file.ts';
import { ioTurn } from './fs-io-turn.ts';
import { fchmodSync } from './fs-modes.ts';
import { checkReadArguments, checkedSliceBounds } from './fs-read-arguments.ts';
import { abortErrorOf } from './fs-signal.ts';
import { utimesArgs } from './fs-times.ts';
import type {
  FileHandle,
  FileHandleBindings,
  FileHandles,
  StreamClasses,
} from './node-members/file-handle.ts';
import { sameRealmCallbacks } from './process-bootstrap-identity.ts';
import { parseFileMode } from './process-umask.ts';
import { bytesOf, isView, jsViewBytes } from './view-bytes.ts';

export const kRef: unique symbol = Symbol('kRef');
export const kUnref: unique symbol = Symbol('kUnref');
export const kRefs: unique symbol = Symbol('kRefs');

const bindings: FileHandleBindings = {
  kRef,
  kUnref,
  kRefs,
  FinalizationRegistry,
  Uint8Array,
  NotImplementedError,
  loadBuiltin,
  markTransferMode,
  normalizeEncoding,
  primordials,
  get readLinesInterface() {
    return readLinesInterface; // a group sets it
  },
  unknownEncodingError,
  unpooledConcat,
  unpooledCopy,
  unpooledFromString,
  invalidArgType,
  Buffer,
  EventEmitter,
  getOptions,
  isCustomIterable,
  notBytes,
  validateBoolean,
  validatedInteger,
  fdatasync,
  fsync,
  heldAtCall,
  heldViews,
  readViewsSync,
  viewsOf,
  writeViewsSync,
  closeSync,
  fstatSync,
  ftruncateSync,
  futimesAt,
  readSync,
  writeSync,
  ioTurn,
  fchmodSync,
  checkReadArguments,
  checkedSliceBounds,
  abortErrorOf,
  utimesArgs,
  parseFileMode,
  bytesOf,
  isView,
  jsViewBytes,
};
export type { FileHandle };
let made: FileHandles | undefined;
/** Asked for again after a file that did not load. */
export function fileHandles(): FileHandles {
  made ??= fileHandlesOver(bindings);
  return made;
}

/** `value instanceof FileHandle`. */
export const isFileHandle = (value: unknown): value is FileHandle =>
  made !== undefined && value instanceof made.FileHandle;

/** Child handles keep their own fs namespace across awaits. Look up its live
 * constructors when creating the stream, as Node does. */
export function openForStreams(streams?: StreamClasses) {
  return async function open(path: unknown, flags?: unknown, mode?: unknown): Promise<FileHandle> {
    const p = validatedPath(path);
    const { FileHandle } = fileHandles(); // before the file: a refusal leaves none open
    const opener = sameRealmCallbacks(); // read at the call: past the await it is lost
    const fd = await ioTurn(() => openSync(p, (flags ?? 'r') as string, mode as number));
    return new FileHandle(fd, streams, opener?.run);
  };
}

export const open = openForStreams();

/** `fs.promises.writeFile` of what is iterated: an item is written as it comes. */
export async function writeItems(
  path: string,
  items: AsyncIterable<unknown>,
  {
    flag,
    mode,
    late,
  }: { flag: string; mode?: number; late(): { signal: unknown; encoding: unknown } },
): Promise<void> {
  const handle = await open(path, flag, mode);
  try {
    // Read once the file is open and checked again by no one: Node's `writeFileHandle` arguments.
    const { signal, encoding } = late();
    await fileHandles().writeFileHandle(handle, items, signal, encoding);
  } finally {
    await handle.close();
  }
}
