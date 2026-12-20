import { RIFTY_ACCOUNT } from '@riftydev/runtime-js/internal';

/**
 * The env the built-in npm gives a script (its `sh -c` line, the direct dev server), from the env `npm` received:
 * that env, HOME set as npm sets it (`env.HOME || os.homedir()`, @npmcli/config
 * set-envs; an empty HOME stays empty). npm's own overlays (`npm_*`, the `.bin` PATH
 * prefix) are not here: backlog `shell/shell-state-environment-profile.md`.
 */
export function npmScriptEnv(env: Readonly<Record<string, string>>): Record<string, string> {
  return { ...env, HOME: env.HOME ?? RIFTY_ACCOUNT.homedir };
}
