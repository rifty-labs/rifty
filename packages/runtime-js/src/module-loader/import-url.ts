import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import {
  URLConstructor,
  fileURLFromResolvedPath,
  fileURLToPathPosix,
  hasEncodedPathSeparator,
} from '../internal/posix-file-url.ts';
import { ModuleLoadError } from './errors.ts';

/** The file a `file:` URL names; its query and hash are not part of it. */
export function fileUrlToVfsPath(specifier: string, fromFile: string): string {
  return normalizePath(urlTarget(specifier, fromFile).path);
}

/** Text that names another file as a URL than as a path. */
export const isMarked = (text: string): boolean => /[?#%\\]/.test(text);

export interface UrlTarget {
  /** Percent-decoded, its last `/` kept. */
  readonly path: string;
  /** Query and hash as the module's URL has them, `''` for none. */
  readonly suffix: string;
}

/**
 * The path of an `import` or a package map's target is a URL's: in `dir`, or absolute. One without a
 * mark reads the same as a path.
 */
export function pathTarget(text: string, dir: string, fromFile: string): UrlTarget {
  if (isMarked(text)) return urlTarget(text, fromFile, fileURLFromResolvedPath(joinPath(dir, 'x')));
  const path = text[0] === '/' ? text : joinPath(dir, text);
  return { path, suffix: '' };
}

export function urlTarget(specifier: string, fromFile: string, base?: URL): UrlTarget {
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
  if (url.protocol !== 'file:') {
    throw new ModuleLoadError(
      'UNSUPPORTED_PROTOCOL',
      specifier,
      `Protocol in '${specifier}' is not supported in M2.`,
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
  return { path: fileURLToPathPosix(url), suffix: url.search + url.hash };
}

/** A resolved file as the resolver passes it: the `moduleKey` of what an `import` named. */
export function splitKey(key: string): { path: string; suffix?: string } {
  const end = key.indexOf('\0');
  return end === -1 ? { path: key } : { path: key.slice(0, end), suffix: key.slice(end + 1) };
}
