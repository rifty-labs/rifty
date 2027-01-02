/** The URLs Node names modules by, with or without hooks. */
import { isAbsolute, normalizePath } from '@riftydev/vfs/internal';
import { isLoaderBuiltin } from '../builtins/module.ts';
import { getProcessCwd } from '../builtins/process.ts';
import { fileURLFromResolvedPath } from '../internal/posix-file-url.ts';
import type { ResolvedModule } from './resolved-module-read.ts';

// 1 for the 79 ASCII chars unchanged by encodeURI + encodePath + WHATWG file:// URL
// (verified 0..127 against Node's url.pathToFileURL).
const SAFE_FILE_PATH_CHAR = new Uint8Array(128);
for (const ch of "!$&'()*+,-./0123456789:;=@ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz") {
  SAFE_FILE_PATH_CHAR[ch.charCodeAt(0)] = 1;
}

const functionCall = Function.prototype.call;
const charCodeAt = functionCall.bind(String.prototype.charCodeAt) as (
  s: string,
  at: number,
) => number;
const strStartsWith = functionCall.bind(String.prototype.startsWith) as (
  s: string,
  prefix: string,
) => boolean;
const strSlice = functionCall.bind(String.prototype.slice) as (s: string, start: number) => string;

/** True iff `file://${p}` equals Node's `pathToFileURL(p).href` with no percent-encoding or normalization. */
function isCanonicalFilePath(p: string): boolean {
  const n = p.length;
  if (n === 0 || charCodeAt(p, 0) !== 0x2f /* / */) return false;
  let prev = 0x2f;
  for (let i = 1; i < n; i++) {
    const c = charCodeAt(p, i);
    if (c >= 128 || SAFE_FILE_PATH_CHAR[c] === 0) return false;
    if (c === 0x2f /* / */) {
      if (prev === 0x2f) return false;
    } else if (c === 0x2e /* . */ && prev === 0x2f) {
      const next = i + 1 < n ? charCodeAt(p, i + 1) : 0x2f;
      if (next === 0x2f) return false;
      if (next === 0x2e) {
        const after = i + 2 < n ? charCodeAt(p, i + 2) : 0x2f;
        if (after === 0x2f) return false;
      }
    }
    prev = c;
  }
  return true;
}

/** Node `convertCJSFilenameToURL`. */
export function filenameToUrl(filename: string): string {
  if (isAbsolute(filename)) {
    if (isCanonicalFilePath(filename)) return `file://${filename}`;
    let resolved = normalizePath(filename);
    if (
      charCodeAt(filename, filename.length - 1) === 0x2f &&
      charCodeAt(resolved, resolved.length - 1) !== 0x2f
    ) {
      resolved += '/';
    }
    return fileURLFromResolvedPath(resolved).href;
  }
  const name = strStartsWith(filename, 'node:') ? strSlice(filename, 5) : filename;
  return isLoaderBuiltin(name) ? `node:${name}` : filename;
}

/** Who imports the main, in Node's errors. */
export const mainImporter = (): string => `${getProcessCwd()}/`;

/** The module's own URL. */
export const moduleUrl = ({ id, url, suffix = '' }: ResolvedModule): string =>
  url ?? filenameToUrl(id) + suffix;
