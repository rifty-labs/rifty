/**
 * One git writes a repository at a time. A verb reads the index or the config and writes it back
 * over many filesystem calls, and two children of a program, or a child and the terminal, do it at
 * once; the owner's mutation guard orders single calls only. git's own answer is `.git/index.lock`,
 * a file: here a realm ends without a chance to remove it, and the owner would publish it as a
 * change of the project. A Web Lock spans the realms of a page and goes with its realm.
 *
 * The next verb waits, as if it had been started later, where git refuses it at once. The name is the
 * origin's, so two tabs with a repository at one path take turns too, needlessly but harmlessly.
 */
import type { CommandContext } from '../types.ts';

/** Past Chromium's 2 s for a terminated Worker, whose lock is held until it is gone. */
const WAIT_MS = 5000;

const lockName = (root: string): string => `rifty:git:${root}`;

/**
 * For a verb inside the owner's mutation queue: null when another git writes. Waiting there would
 * hold up the very writes the other one needs to end.
 */
export async function ifRepoFree(root: string, run: () => Promise<number>): Promise<number | null> {
  return await navigator.locks.request(lockName(root), { ifAvailable: true }, async (lock) =>
    lock === null ? null : run(),
  );
}

export async function withRepoLock(
  root: string,
  ctx: CommandContext,
  run: () => Promise<number>,
): Promise<number> {
  const late = AbortSignal.timeout(WAIT_MS);
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, late]) : late;
  let started = false;
  try {
    return await navigator.locks.request(lockName(root), { signal }, () => {
      started = true;
      return run();
    });
  } catch (error) {
    if (started || !late.aborted || ctx.signal?.aborted) throw error;
    ctx.stderr.write(
      `fatal: another git process has been writing '${root}/.git' for ${WAIT_MS / 1000} s; try again when it ends\n`,
    );
    return 128;
  }
}
