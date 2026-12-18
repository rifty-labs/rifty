/** Where a POSIX machine keeps the programs this shell runs as its own commands. */
const PROGRAM_DIRS = new Set(['/bin', '/usr/bin']);

/** Whether `dir` holds program `name`: `node` also in its install dir `/usr/local/bin`, alone there. */
export function isProgramDir(dir: string, name: string): boolean {
  return PROGRAM_DIRS.has(dir) || (dir === '/usr/local/bin' && name === 'node');
}

/** `/usr/bin/cat` → `cat`: the program name an absolute path in a program dir names. */
export function programDirName(path: string): string | undefined {
  const slash = path.lastIndexOf('/');
  const name = path.slice(slash + 1);
  return isProgramDir(path.slice(0, slash) || '/', name) ? name : undefined;
}
