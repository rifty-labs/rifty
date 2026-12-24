import { RIFTY_ACCOUNT } from '@riftydev/runtime-js/internal';

/**
 * The env the built-in npm gives a script (its `sh -c` line, the direct dev server), from the env `npm` received:
 * that env, HOME set as npm sets it (`env.HOME || os.homedir()`, @npmcli/config
 * set-envs; an empty HOME stays empty), and before a `PATH` that is set and not empty every
 * `node_modules/.bin` from the package's directory `cwd` (absolute) up to `/`. npm's other
 * overlays (`npm_*`) are not here: backlog `shell/shell-state-environment-profile.md`.
 */
export function npmScriptEnv(
  env: Readonly<Record<string, string>>,
  cwd: string,
): Record<string, string> {
  const names = cwd.split('/').filter(Boolean);
  const bins = [...names, ''].map((_, up) =>
    ['', ...names.slice(0, names.length - up), 'node_modules/.bin'].join('/'),
  );
  return {
    ...env,
    HOME: env.HOME ?? RIFTY_ACCOUNT.homedir,
    ...(env.PATH && { PATH: [...bins, env.PATH].join(':') }),
  };
}
