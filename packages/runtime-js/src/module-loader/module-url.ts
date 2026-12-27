/** The URLs Node names modules by, with or without hooks. */
import { isAbsolute } from '@riftydev/vfs/internal';
import { isLoaderBuiltin } from '../builtins/module.ts';
import { getProcessCwd } from '../builtins/process.ts';
import { fileURLFromResolvedPath } from '../internal/posix-file-url.ts';
import type { ResolvedModule } from './resolved-module-read.ts';

/** Node `convertCJSFilenameToURL`. */
export function filenameToUrl(filename: string): string {
  const name = filename.startsWith('node:') ? filename.slice(5) : filename;
  if (isLoaderBuiltin(name)) return `node:${name}`;
  return isAbsolute(filename) ? fileURLFromResolvedPath(filename).href : filename;
}

/** Who imports the main, in Node's errors. */
export const mainImporter = (): string => `${getProcessCwd()}/`;

/** The module's own URL. */
export const moduleUrl = ({ id, url, suffix = '' }: ResolvedModule): string =>
  url ?? filenameToUrl(id) + suffix;
