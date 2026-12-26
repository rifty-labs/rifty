import { normalizePath } from '@riftydev/vfs/internal';
import {
  URLConstructor,
  fileURLFromResolvedPath,
  fileURLToPathPosix,
  hasEncodedPathSeparator,
} from '../internal/posix-file-url.ts';
import { ModuleLoadError } from './errors.ts';

/** The file a `file:` URL names; its query and hash are not part of it. */
export const fileUrlToVfsPath = (url: string): string =>
  normalizePath(fileURLToPathPosix(importUrl(url, '/')));

/** A relative or absolute specifier that names another file as a URL than as a path. */
export const isMarkedPath = (text: string): boolean => /^\.{0,2}\/.*[?#%\\]/s.test(text);

/** The URL a `file:` specifier is, or a relative or absolute one in `fromFile`. */
export function importUrl(specifier: string, fromFile: string): URL {
  let url: URL;
  try {
    url = new URLConstructor(
      specifier,
      isMarkedPath(specifier) ? fileURLFromResolvedPath(fromFile) : undefined,
    );
  } catch (err) {
    throw new ModuleLoadError(
      'UNSUPPORTED_PROTOCOL',
      specifier,
      `Invalid file URL '${specifier}': ${(err as Error).message}`,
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
  return url;
}
