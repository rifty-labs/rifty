import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { ShellOptions } from '@riftydev/shell';
import type { Vfs } from '@riftydev/vfs';
import { joinPath } from '@riftydev/vfs/internal';
import { npmSettings } from './npm-config.ts';
import { lifecycleEnv, npmCommandEnv } from './npm-lifecycle.ts';
import { npmLog, validateLogLevel } from './npm-log.ts';
import { quoteShellWord } from './npm-script-arguments.ts';
import {
  type NpmProject,
  checkSettings,
  npmProject,
  otherPackages,
  readManifestFile,
} from './npm-scripts.ts';

/** npm exec runs in the caller's directory, or the member's root in a workspace.
 * Package variables and .npmrc come from the local prefix in either case. Packages a setting
 * chooses are npm's own exec's, as those of `-w`: the setting is the answer. */
export const localNpxContext: NonNullable<ShellOptions['npxContext']> = async (
  vfs,
  ctx,
  bin,
  binDir,
  noInstall,
) => {
  let project: NpmProject | undefined;
  const config = await npmSettings(vfs, {
    cwd: ctx.cwd,
    env: ctx.env,
    args: noInstall ? ['exec', '--no-yes'] : ['exec'],
    async findPrefix() {
      project = await npmProject(vfs, ctx.cwd);
      return project.prefix;
    },
  }).catch((error: unknown) => {
    if (!(error instanceof Error && 'code' in error && error.code === 'EWORKSPACESCONFIG'))
      throw error;
    ctx.stderr.write(`Exit prior to config file resolving\ncause\n${error.cause}\n`);
    return 1 as const;
  });
  if (config === 1) return config;
  const member = project?.member;
  const named = config.get('workspace') as readonly string[];
  // `workspaces` alone, or the member's own name: npm starts it there, as without.
  const itself =
    member !== undefined &&
    config.get('workspaces') !== false &&
    !config.get('include-workspace-root') &&
    (!named.length || (await namesOnly(vfs, named, member, ctx.cwd)));
  const chosenBy = itself ? undefined : otherPackages({ config, isMember: member !== undefined });
  if (chosenBy) return chosenBy;
  try {
    validateLogLevel(config);
  } catch {
    // No level at which npm can print the error.
    return 1;
  }
  const given = { ...ctx, config, calledFrom: ctx.cwd };
  checkSettings(given, npmLog(given));
  // The bin runs without a shell: any of sh's kin would start the same program.
  const shell = config.get('script-shell');
  if (shell && !/^(?:\/(?:usr\/)?bin\/)?(?:ba|da)?sh$/.test(String(shell)))
    throw new NotImplementedError('npm.exec.script-shell', String(shell));
  const cwd = member ?? ctx.cwd;
  const env = lifecycleEnv(npmCommandEnv(config.env, 'exec', member !== undefined), {
    event: 'npx',
    command: quoteShellWord(bin, true),
    path: cwd,
    // npm 11.21.3 still starts a local bin with absent or malformed package.json.
    manifest:
      project?.manifest ?? (await readManifestFile(vfs, config.localPrefix).catch(() => ({}))),
    binDir,
  });
  // dash drops environment entries it cannot import as variables, bash passes them on.
  if (!/bash$/.test(String(shell)))
    for (const key of Object.keys(env)) if (!/^[A-Za-z_]\w*$/.test(key)) delete env[key];
  return { cwd, env };
};

/** By its name: npm takes the word for a path from `cwd` too, `<cwd>/<name>` and those in it. */
async function namesOnly(vfs: Vfs, named: readonly string[], member: string, cwd: string) {
  const { name } = await readManifestFile(vfs, member).catch(() => ({ name: undefined }));
  return named.every((word) => word === name) && !(await vfs.exists(joinPath(cwd, String(name))));
}
