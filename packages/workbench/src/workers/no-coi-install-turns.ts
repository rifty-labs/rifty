/**
 * The installs of one no-COI project command: one at a time, and those a package's install script
 * starts inside the install that runs it, which waits for them.
 */
import { inPackageScript, installInItself } from '../glue/install-in-script.ts';

export type NoCoiInstallTurns = ReturnType<typeof createNoCoiInstallTurns>;

export function createNoCoiInstallTurns() {
  interface Queue {
    last: Promise<unknown>;
  }
  const project: Queue = { last: Promise.resolve() };
  /** Of the install whose scripts started last. */
  let inScripts = project;
  const roots = new Set<string>();
  return {
    take<T>(
      { cwd, env }: { readonly cwd: string; readonly env: Readonly<Record<string, string>> },
      work: () => Promise<T>,
    ): Promise<T> {
      const nested = roots.size > 0 && inPackageScript(env);
      if (nested && roots.has(cwd)) return Promise.reject(installInItself(cwd));
      const queue = nested ? inScripts : project;
      const turn = queue.last.then(work);
      queue.last = turn.catch(() => {});
      return turn;
    },
    /** Around the scripts of the install of `root`. */
    async during<T>(root: string, work: () => Promise<T>): Promise<T> {
      const outer = inScripts;
      const queue: Queue = { last: Promise.resolve() };
      inScripts = queue;
      roots.add(root);
      try {
        return await work();
      } finally {
        // Those a script left behind: a tree is not finished while one changes it.
        for (let left: Promise<unknown> | undefined; left !== queue.last; ) {
          left = queue.last;
          await left;
        }
        roots.delete(root);
        inScripts = outer;
      }
    },
    runsScripts: (root: string): boolean => roots.has(root),
  };
}
