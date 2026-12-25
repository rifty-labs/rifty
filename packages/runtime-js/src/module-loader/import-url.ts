import { normalizePath } from '@riftydev/vfs/internal';
import {
  URLConstructor,
  fileURLToPathPosix,
  hasEncodedPathSeparator,
} from '../internal/posix-file-url.ts';
import { ModuleLoadError } from './errors.ts';

/** The file a `file:` URL names; its query and hash are not part of it. */
export function fileUrlToVfsPath(specifier: string, fromFile: string): string {
  let url: URL;
  try {
    url = new URLConstructor(specifier);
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
  const pathname = fileURLToPathPosix(url);
  return normalizePath(pathname.startsWith('/') ? pathname : `/${pathname}`);
}
