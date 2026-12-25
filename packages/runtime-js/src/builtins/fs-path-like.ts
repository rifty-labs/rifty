/**
 * `PathLike` → string, Node's coercion (a URL, a Buffer, a NUL refused): a leaf, so the fs error kit
 * (`fs-errors.ts`) reads it without the cwd half of the path kit (`fs-path.ts`, which reaches
 * `process`).
 */
import { bytesToString } from '@riftydev/io';
import { invalidArgType } from '../internal/node-received.ts';
import { URLConstructor, fileURLToPathPosix } from '../internal/posix-file-url.ts';

const reflectApply = Reflect.apply;
const taTag = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype) as object,
  Symbol.toStringTag,
)?.get as (this: unknown) => string | undefined;

function isUint8Array(value: unknown): value is Uint8Array {
  if (typeof value !== 'object' || value === null) return false;
  try {
    return reflectApply(taTag, value, []) === 'Uint8Array';
  } catch {
    return false;
  }
}

export type PathLike = string | URL | Uint8Array;

export function pathToString(p: PathLike, name = 'path'): string {
  const raw: unknown = pathText(p);
  const str = typeof raw === 'string' ? raw : isUint8Array(raw) ? bytesToString(raw, 'utf8') : raw;
  if (typeof str !== 'string') {
    throw invalidArgType(
      `"${name}" argument`,
      'of type string or an instance of Buffer or URL',
      str,
    );
  }
  // Node's `nullCheck`: a NUL never reaches the filesystem (ERR_INVALID_ARG_VALUE).
  if (str.includes('\0')) {
    const shown = `'${str.replaceAll('\\', '\\\\').replaceAll("'", "\\'").replaceAll('\0', '\\x00')}'`;
    throw Object.assign(
      new TypeError(
        `The ${name.includes('.') ? 'property' : 'argument'} '${name}' must be a string, Uint8Array, or URL without null bytes. Received ${shown}`,
      ),
      { code: 'ERR_INVALID_ARG_VALUE' },
    );
  }
  return str;
}

function pathText(p: PathLike): string {
  if (typeof p === 'string') return p;
  if (p instanceof URLConstructor) return fileURLToPathPosix(p);
  if (isUint8Array(p)) return bytesToString(p, 'utf8'); // a leading BOM is a name char
  throw new TypeError('fs path must be string, Buffer, or URL');
}
