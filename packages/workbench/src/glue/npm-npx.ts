import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { ShellOptions } from '@riftydev/shell';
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
  const isMember = !!project?.member;
  // In a member `workspaces` alone is filtered by that member: npm starts it there, as without.
  const alone =
    isMember &&
    config.get('workspaces') === true &&
    (config.get('workspace') as readonly string[]).length === 0 &&
    !config.get('include-workspace-root');
  const chosenBy = alone ? undefined : otherPackages({ config, isMember });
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
  const cwd = project?.member ?? ctx.cwd;
  const env = lifecycleEnv(npmCommandEnv(config.env, 'exec', !!project?.member), {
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
