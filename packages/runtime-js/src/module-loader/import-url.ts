/**
 * An `import` specifier is a URL: its path, percent-decoded, names the file; its query and hash stay
 * in the module's URL only. `require` and entry paths name files as written and never come here.
 */
import { isAbsolute, joinPath, normalizePath } from '@riftydev/vfs/internal';
import {
  URLConstructor,
  fileURLFromResolvedPath,
  fileURLToPathPosix,
  hasEncodedPathSeparator,
} from '../internal/posix-file-url.ts';
import { ModuleLoadError } from './errors.ts';

export interface FileTarget {
  readonly path: string;
  /** Query and hash as the module's URL has them, `''` for none. */
  readonly suffix: string;
  /** It ends with `/`, `.` or `..`: it names a directory only (Node `_findPath`, `finalizeResolution`). */
  readonly directory: boolean;
}

const URL_MARKS = /[?#%]/;
const DIRECTORY_END = /\/$|(?:^|\/)\.\.?$/;

/** A path as `require` and an entry name it. */
export function writtenTarget(dir: string, path: string): FileTarget {
  return {
    path: isAbsolute(path) ? normalizePath(path) : joinPath(dir, path),
    suffix: '',
    directory: DIRECTORY_END.test(path),
  };
}

/** A relative or absolute path of an import, or the target of a package map, against `dir`. */
export function pathTarget(dir: string, path: string, fromFile: string): FileTarget {
  if (URL_MARKS.test(path)) {
    return urlTarget(path, fromFile, fileURLFromResolvedPath(dir === '/' ? dir : `${dir}/`));
  }
  return writtenTarget(dir, path);
}

export function urlTarget(specifier: string, fromFile: string, base?: URL): FileTarget {
  let url: URL;
  try {
    url = new URLConstructor(specifier, base);
  } catch (err) {
    const msg = (err as Error).message ?? String(err);
    throw new ModuleLoadError(
      'UNSUPPORTED_PROTOCOL',
      specifier,
      `Invalid file URL '${specifier}': ${msg}`,
      fromFile,
    );
  }
  if (hasEncodedPathSeparator(url.pathname, true)) {
    const error = new TypeError(
      `Invalid module "${url.pathname}" must not include encoded "/" or "\\" characters imported from ${fromFile}`,
    ) as TypeError & { code: string };
    error.code = 'ERR_INVALID_MODULE_SPECIFIER';
    throw error;
  }
  const path = fileURLToPathPosix(url);
  return {
    path: normalizePath(path),
    suffix: url.search + url.hash,
    directory: DIRECTORY_END.test(path),
  };
}
