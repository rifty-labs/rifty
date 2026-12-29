/** The directories a package is looked for in. */
import { basename, dirname, joinPath, normalizePath } from '@riftydev/vfs/internal';
import { getProcessCwd } from '../builtins/process.ts';

/** Node 24.16.0 `Module._initPaths`: where `require` looks for a package behind every `node_modules`. */
export function readGlobalPaths(): string[] {
  const { env, execPath } = globalThis.process;
  const paths = [joinPath(execPath, '../../lib/node')];
  if (env.HOME) paths.unshift(`${env.HOME}/.node_modules`, `${env.HOME}/.node_libraries`);
  if (env.NODE_PATH) paths.unshift(...env.NODE_PATH.split(':').filter(Boolean));
  return paths;
}

/** Those directories from the cwd of the moment. */
export const atCwd = (paths: readonly string[]): string[] =>
  paths.map((dir) => (dir.startsWith('/') ? dir : joinPath(getProcessCwd(), dir)));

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
