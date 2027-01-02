/** The directories a package is looked for in. */
import { basename, dirname, joinPath, normalizePath } from '@riftydev/vfs/internal';
import { resolve } from '../builtins/path.ts';
import { getProcessCwd } from '../builtins/process.ts';

/** Node 24.16.0 `Module._initPaths`: where `require` looks for a package behind every `node_modules`. */
export function readGlobalPaths(): string[] {
  // A host's own page runs the loader without a `process`.
  const { env, execPath } = (globalThis.process as Partial<NodeJS.Process> | undefined) ?? {};
  const paths = execPath ? [resolve(execPath, '../../lib/node')] : [];
  const { HOME, NODE_PATH } = env ?? {};
  if (HOME) paths.unshift(resolve(HOME, '.node_modules'), resolve(HOME, '.node_libraries'));
  if (NODE_PATH) paths.unshift(...NODE_PATH.split(':').filter(Boolean));
  return paths;
}

/** One global search directory resolved against the cwd of the moment if relative. */
export const resolveGlobalDir = (dir: string): string =>
  dir.charCodeAt(0) === 47 ? dir : joinPath(getProcessCwd(), dir);

/** Those directories from the cwd of the moment. */
export const atCwd = (paths: readonly string[]): string[] => paths.map(resolveGlobalDir);

export function nodeModulesPaths(fromDir: string): readonly string[] {
  const paths: string[] = [];
  let dir = normalizePath(fromDir);
  while (true) {
    if (basename(dir) !== 'node_modules') paths.push(joinPath(dir, 'node_modules'));
    if (dir === '/') return paths;
    const parent = dirname(dir);
    if (parent === dir) return paths;
    dir = parent;
  }
}
