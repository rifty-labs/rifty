/**
 * git's own lock between its processes: `.git/index.lock`, `.git/config.lock`, held for a whole
 * verb that rewrites the file. Two children of a program, or a child and the terminal, read and
 * write it across several filesystem calls; the owner's mutation guard orders single calls only.
 * As in git, a second writer is refused, and a killed one leaves its lock to remove.
 */
import { VfsError, joinPath } from '@riftydev/vfs/internal';
import type { CommandContext } from '../types.ts';
import { commandFileSystem } from './_shared.ts';

export async function withRepoLock(
  file: 'index' | 'config',
  verb: string,
  root: string,
  ctx: CommandContext,
  run: () => Promise<number>,
): Promise<number> {
  const fs = commandFileSystem(ctx);
  const lock = joinPath(root, '.git', `${file}.lock`);
  try {
    // The namespace's one exclusive create of a plain entry (`O_EXCL`), atomic at the owner.
    fs.symlinkSync(file, lock);
  } catch (error) {
    if (!(error instanceof VfsError) || error.code !== 'EEXIST') throw error;
    if (file === 'config') {
      ctx.stderr.write('error: could not lock config file .git/config: File exists\n');
      return verb === 'config' ? 255 : 128;
    }
    ctx.stderr.write(
      `fatal: Unable to create '${lock}': File exists.\n\nAnother git process seems to be running in this repository, or the lock file may be stale:\nremove the file manually to continue.\n`,
    );
    return 128;
  }
  try {
    return await run();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}
