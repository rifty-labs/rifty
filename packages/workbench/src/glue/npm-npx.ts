import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { ShellOptions } from '@riftydev/shell';
import type { Vfs } from '@riftydev/vfs';
import { normalizePath } from '@riftydev/vfs/internal';
import { type NpmSettings, npmSettings } from './npm-config.ts';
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
  const cwd = member ?? ctx.cwd;
  const chosenBy = otherPackages({ config, isMember: member !== undefined });
  if (chosenBy) {
    // Where npm finds none, or cannot read them, it is npm that says so.
    const chosen = await chosenPackages(vfs, config, member, ctx.cwd).catch(() => []);
    if (chosen.length !== 1 || chosen[0] !== cwd) return chosenBy;
  }
  if (bin === undefined) return { cwd, env: ctx.env };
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
  const env = lifecycleEnv(npmCommandEnv(config.env, 'exec', !!(member || chosenBy)), {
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

/** The directories npm starts in, once in each; its installer has what finds them. */
async function chosenPackages(
  vfs: Vfs,
  config: NpmSettings,
  member: string | undefined,
  cwd: string,
): Promise<string[]> {
  if (config.get('workspaces') === false) return [];
  const { npmWorkspaces } = await import('@riftydev/npm-client');
  const named = config.get('workspace') as readonly string[];
  const chosen = await npmWorkspaces(vfs, {
    root: config.localPrefix,
    cwd,
    named: named.length === 0 && member ? [member] : named,
    includeRoot: !!config.get('include-workspace-root'),
  });
  // The root by `./` has a slash at its end.
  return [...chosen.values()].map(normalizePath);
}
