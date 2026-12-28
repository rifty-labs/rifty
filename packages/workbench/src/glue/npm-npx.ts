import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { matchesGlob } from '@riftydev/runtime-js/builtins/path';
import type { ShellOptions } from '@riftydev/shell';
import { npmSettings } from './npm-config.ts';
import { lifecycleEnv, npmCommandEnv } from './npm-lifecycle.ts';
import { npmLog, validateLogLevel } from './npm-log.ts';
import { quoteShellWord } from './npm-script-arguments.ts';
import { checkSettings, nearestNpmPrefix, readManifestFile } from './npm-scripts.ts';

// A broad inclusion does not undo an exclusion. A later pattern named by the exclusion does.
function includesWorkspace(relative: string, patterns: readonly string[]): boolean {
  let member = false;
  let excluded: string[] = [];
  for (const raw of patterns) {
    const pattern = raw.replace(/^!?(?:\.\/|\/)?/, '').replace(/\/$/, '');
    if (raw.startsWith('!')) excluded.push(pattern);
    else {
      excluded = excluded.filter((negative) => !matchesGlob(pattern, negative));
      if (matchesGlob(relative, pattern)) member = true;
    }
  }
  // As glob ignores: `dir/**` names `dir` itself too.
  return member && !excluded.some((pattern) => matchesGlob(`${relative}/`, pattern));
}

/** npm exec runs in the caller's directory, or the member's root in a workspace.
 * Package variables and .npmrc come from the local prefix in either case. */
export const localNpxContext: NonNullable<ShellOptions['npxContext']> = async (
  vfs,
  ctx,
  bin,
  binDir,
  noInstall,
) => {
  let workspace: { cwd: string; manifest: Readonly<Record<string, unknown>> } | undefined;
  const config = await npmSettings(vfs, {
    cwd: ctx.cwd,
    env: ctx.env,
    args: noInstall ? ['exec', '--no-yes'] : ['exec'],
    findPrefix: () =>
      nearestNpmPrefix(vfs, ctx.cwd, (root, nearest, { patterns, manifest }) => {
        const relative = nearest.slice(root === '/' ? 1 : root.length + 1);
        if (!includesWorkspace(relative, patterns)) return false;
        workspace = { cwd: nearest, manifest };
        return true;
      }),
  }).catch((error: unknown) => {
    if (!(error instanceof Error && 'code' in error && error.code === 'EWORKSPACESCONFIG'))
      throw error;
    ctx.stderr.write(`Exit prior to config file resolving\ncause\n${error.cause}\n`);
    return 1 as const;
  });
  if (config === 1) return config;
  try {
    validateLogLevel(config);
  } catch {
    // No level at which npm can print the error.
    return 1;
  }
  const given = { ...ctx, config };
  checkSettings(given, npmLog(given));
  // The bin runs without a shell: any of sh's kin would start the same program.
  const shell = config.get('script-shell');
  if (shell && !/^(?:\/(?:usr\/)?bin\/)?(?:ba|da)?sh$/.test(String(shell)))
    throw new NotImplementedError('npm.exec.script-shell', String(shell));
  const cwd = workspace?.cwd ?? ctx.cwd;
  const env = lifecycleEnv(npmCommandEnv(config.env, 'exec', !!workspace), {
    event: 'npx',
    command: quoteShellWord(bin, true),
    path: cwd,
    // npm 11.21.3 still starts a local bin with absent or malformed package.json.
    manifest:
      workspace?.manifest ?? (await readManifestFile(vfs, config.localPrefix).catch(() => ({}))),
    binDir,
  });
  // sh corrects a `PWD` that names another directory; the caller's named `ctx.cwd`.
  if (cwd !== ctx.cwd) env.PWD = cwd;
  // npm's sh drops environment entries it cannot import as variables.
  for (const key of Object.keys(env)) if (!/^[A-Za-z_]\w*$/.test(key)) delete env[key];
  return { cwd, env };
};
