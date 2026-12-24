import type { FsStat, FsSync } from '@riftydev/vfs';
import { VfsError } from '@riftydev/vfs/internal';

/** Where a POSIX machine keeps the programs this shell runs as its own commands. */
const PROGRAM_DIRS = new Set(['/bin', '/usr/bin']);
/** Directories of this machine that hold its programs, whether or not the file system has them. */
const MACHINE_DIRS = new Set(['/bin', '/usr', '/usr/bin', '/usr/local', '/usr/local/bin']);

/** Node's install puts these in `/usr/local/bin`. */
const NODE_INSTALL = new Set(['node', 'npm', 'npx']);

/** Whether `dir` holds program `name`: Node's own also in their install dir, alone there. */
export function isProgramDir(dir: string, name: string): boolean {
  return PROGRAM_DIRS.has(dir) || (dir === '/usr/local/bin' && NODE_INSTALL.has(name));
}

/** `/usr/bin/cat` → `cat`: the program name an absolute path in a program dir names. */
export function programDirName(path: string): string | undefined {
  const slash = path.lastIndexOf('/');
  const name = path.slice(slash + 1);
  return isProgramDir(path.slice(0, slash) || '/', name) ? name : undefined;
}

/**
 * execvp's candidates for `name`, each spelled as the program will see it: `name` itself when it
 * has a `/`, else `entry/name` per `PATH` entry (an empty entry: `name`). Open each with `reach`.
 */
export function spellings(name: string, path: string): readonly string[] {
  if (name.includes('/')) return [name];
  if (name === '') return [];
  return path.split(':').map((entry) => (entry === '' ? name : `${entry}/${name}`));
}

export type Reached =
  | { readonly kind: 'file' | 'dir' | 'other'; readonly path: string; readonly stat?: FsStat }
  /** `path`: an absent last component in a directory (a program dir's program may be it). */
  | {
      readonly kind: 'missing';
      readonly code: 'ENOENT' | 'ENOTDIR' | 'ELOOP';
      readonly path?: string;
    };

/**
 * What `open`/`execve` reach for `spelled` from `cwd`, one component at a time as the kernel
 * walks it: a link followed where it stands (`..` after it is its target's parent), a missing or
 * non-directory component the kernel's error, a trailing `/` a directory only. No lexical step.
 */
export function reach(fs: FsSync, cwd: string, spelled: string): Reached {
  if (spelled === '') return { kind: 'missing', code: 'ENOENT' };
  // The parts still to walk, the next one last.
  const rest = (spelled.startsWith('/') ? spelled : `${cwd}/${spelled}`).split('/').reverse();
  const dir: string[] = [];
  for (let links = 0; rest.length > 0; ) {
    const part = rest.pop()!;
    if (part === '' || part === '.') continue;
    if (part === '..') {
      dir.pop();
      continue;
    }
    const path = `/${[...dir, part].join('/')}`;
    const stat = lstat(fs, path);
    if (stat?.isSymbolicLink) {
      if (++links > 40) return { kind: 'missing', code: 'ELOOP' };
      const target = fs.readlinkSync(path);
      if (target.startsWith('/')) dir.length = 0;
      for (const next of target.split('/').reverse()) rest.push(next);
    } else if (stat?.isDirectory || (!stat && MACHINE_DIRS.has(path))) dir.push(part);
    else if (rest.length > 0) return { kind: 'missing', code: stat ? 'ENOTDIR' : 'ENOENT' };
    else if (!stat) return { kind: 'missing', code: 'ENOENT', path };
    else return { kind: stat.isFile ? 'file' : 'other', path, stat };
  }
  return { kind: 'dir', path: `/${dir.join('/')}` };
}

/** A process's cwd as getcwd reads it: the directory `cwd` reaches (none: as given, its start says so). */
export function physicalCwd(fs: FsSync, cwd: string): string {
  const dir = reach(fs, cwd, '.');
  return dir.kind === 'dir' ? dir.path : cwd;
}

export function lstat(fs: FsSync, path: string): FsStat | undefined {
  try {
    return fs.lstatSync(path);
  } catch (error) {
    if (error instanceof VfsError) return undefined;
    throw error;
  }
}
