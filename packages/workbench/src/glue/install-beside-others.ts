/** The project's other programs go on while an install runs (ADR-0309). */
import type { InstallOptions, InstallResult } from '@riftydev/npm-client';
import type { PackageInstallExecution } from '../workers/package-acquisition-types.ts';

/**
 * `install` gives the thread up while it writes: storage gets the tree in one piece, up to the
 * packages' scripts, so a closed tab rarely leaves half of it. From its lock on the install is alone:
 * whose change the lock is, is settled after it.
 */
export async function installBesideOthers(
  install: (options: InstallOptions) => Promise<InstallResult>,
  options: InstallOptions,
  { holdSaving }: { readonly holdSaving?: () => () => void },
  execution?: Pick<PackageInstallExecution, 'duringInstall'>,
): Promise<InstallResult> {
  const { scripts, beforeLink } = options;
  let save = () => {};
  const work = async (placed?: () => Promise<void>) => {
    try {
      return await install({
        ...options,
        ...(scripts && {
          scripts: {
            ...scripts,
            during: (plan, run) => {
              save();
              return scripts.during ? scripts.during(plan, run) : run();
            },
          },
        }),
        beforeLink: () => {
          save = holdSaving?.() ?? save;
          beforeLink?.();
        },
        ...(placed && { beforeLock: placed }),
      });
    } finally {
      save();
    }
  };
  return execution ? execution.duringInstall(work) : work();
}
