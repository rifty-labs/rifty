import { matchesGlob } from '@riftydev/runtime-js/builtins/path';
import type { ShellOptions } from '@riftydev/shell';
import { npmSettings } from './npm-config.ts';
import { lifecycleEnv, npmCommandEnv } from './npm-lifecycle.ts';
import { npmLog, validateLogLevel } from './npm-log.ts';
import { quoteShellWord } from './npm-script-arguments.ts';
import { checkSettings, nearestNpmPrefix, readManifest } from './npm-scripts.ts';

/** npm exec runs in the caller's directory, or the member's root in a workspace.
 * Package variables and .npmrc come from the local prefix in either case. */
export const localNpxContext: NonNullable<ShellOptions['npxContext']> = async (
  vfs,
  ctx,
  bin,
  binDir,
  noInstall,
) => {
  let workspace: string | undefined;
  const config = await npmSettings(vfs, {
    cwd: ctx.cwd,
    env: ctx.env,
    args: noInstall ? ['exec', '--no-yes'] : ['exec'],
    findPrefix: () =>
      nearestNpmPrefix(vfs, ctx.cwd, (root, nearest, patterns) => {
        const relative = nearest.slice(root === '/' ? 1 : root.length + 1);
        let member = false;
        for (const pattern of patterns) {
          if (matchesGlob(relative, pattern.replace(/^!?(?:\.\/|\/)?/, '').replace(/\/$/, '')))
            member = !pattern.startsWith('!');
        }
        if (member) workspace = nearest;
        return member;
      }),
  });
  validateLogLevel(config);
  const given = { ...ctx, config };
  checkSettings(given, npmLog(given));
  const cwd = workspace ?? ctx.cwd;
  const env = lifecycleEnv(npmCommandEnv(config.env, 'exec', !!workspace), {
    event: 'npx',
    command: quoteShellWord(bin, true),
    path: cwd,
    manifest: await readManifest(vfs, config.localPrefix).catch(() => ({})),
    binDir,
  });
  return { cwd, env };
};
