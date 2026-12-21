/**
 * `PathLike` → string, Node's coercion (a URL, a Buffer, a NUL refused): a leaf, so the fs error kit
 * (`fs-errors.ts`) reads it without the cwd half of the path kit (`fs-path.ts`, which reaches
 * `process`).
 */
import { bytesToString } from '@riftydev/io';
import { invalidArgType } from '../internal/node-received.ts';
import { URLConstructor, fileURLToPathPosix } from '../internal/posix-file-url.ts';

export type PathLike = string | URL | Uint8Array;

export function pathToString(p: PathLike, name = 'path'): string {
  const raw: unknown = pathText(p);
  const str = raw instanceof Uint8Array ? bytesToString(raw, 'utf8') : raw;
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
        `The argument '${name}' must be a string, Uint8Array, or URL without null bytes. Received ${shown}`,
      ),
      { code: 'ERR_INVALID_ARG_VALUE' },
    );
  }
  return str;
}

function pathText(p: PathLike): string {
  if (typeof p === 'string') return p;
  if (p instanceof URLConstructor) return fileURLToPathPosix(p);
  if (p instanceof Uint8Array) return bytesToString(p, 'utf8'); // a leading BOM is a name char
  throw new TypeError('fs path must be string, Buffer, or URL');
}
