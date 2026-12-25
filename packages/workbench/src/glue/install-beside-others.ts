/** The project's other programs go on while an install downloads (ADR-0309). */
import type { InstallOptions, InstallResult } from '@riftydev/npm-client';
import type { PackageInstallExecution } from '../workers/package-acquisition-types.ts';

/**
 * `install`, let into the tree by the execution when it is about to write. As npm, it fails when what
 * it installs into went meanwhile. It gives the thread up while it writes: storage gets that tree in
 * one piece, up to the packages' scripts, so a closed tab rarely leaves half of it.
 */
export async function installBesideOthers(
  install: (options: InstallOptions) => Promise<InstallResult>,
  options: InstallOptions,
  { holdSaving }: { readonly holdSaving?: () => () => void },
  execution?: Pick<PackageInstallExecution, 'duringInstall'>,
): Promise<InstallResult> {
  const { vfs, cwd, scripts } = options;
  /** Which one is there: another made at the same path is somebody else's. */
  const at = async (path: string) =>
    (await vfs.exists(path)) ? ((await vfs.stat(path)).metadata?.ino ?? 'unnumbered') : null;
  const places: [string, unknown][] = [];
  for (const path of [cwd, `${cwd}/node_modules`]) places.push([path, await at(path)]);
  let save = () => {};
  const work = async (letIn: () => Promise<void>) => {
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
        beforePlacing: async () => {
          await letIn();
          for (const [path, one] of places)
            if (one !== null && one !== (await at(path)))
              throw Object.assign(
                new Error(`ENOENT: ${path} was moved or removed during the install`),
                { code: 'ENOENT' },
              );
          save = holdSaving?.() ?? save;
        },
      });
    } finally {
      save();
    }
  };
  return execution ? execution.duringInstall(work) : work(async () => {});
}
