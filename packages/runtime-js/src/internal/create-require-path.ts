import { isAbsolute } from '@riftydev/vfs/internal';
import { fileURLToPathPosix } from './posix-file-url.ts';
import { hasURLScheme } from './url-scheme.ts';

/** Validate and normalize node:module createRequire's base path. */
export function createRequirePath(value: string | URL): string {
  const path = basePath(value);
  // A directory: Node resolves from a file in it.
  if (path !== undefined) return path.endsWith('/') ? `${path}noop.js` : path;
  const error = new TypeError(
    'The argument filename must be a file URL object, file URL string, or absolute path string',
  ) as TypeError & { code: string };
  error.code = 'ERR_INVALID_ARG_VALUE';
  throw error;
}

function basePath(value: string | URL): string | undefined {
  try {
    if (typeof value !== 'string') return fileURLToPathPosix(value);
    if (hasURLScheme(value, 'file')) return fileURLToPathPosix(value);
    return isAbsolute(value) ? value : undefined;
  } catch {
    // Node presents every invalid createRequire base through one public code.
    return undefined;
  }
}
