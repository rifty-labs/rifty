import {
  type GitIdentity,
  cleanIdent,
  globalConfigPaths,
  type makeGit,
  parseDate,
  vfsToGitFs,
} from '@riftydev/git';

import type { FsSync } from '@riftydev/vfs';
import { GUEST_HOME, guestPrivateRoot } from './guest-layout.ts';

/** The panel has the owner's paths and reads the same home as this project's terminal. */
export function ownerGitFs(fs: FsSync, root: string) {
  const git = vfsToGitFs(fs, globalConfigPaths(GUEST_HOME));
  const home = `${guestPrivateRoot(root)}/home`;
  // Errors name the file as the user knows it.
  const owned = (path: string) =>
    path.startsWith(`${GUEST_HOME}/`) ? home + path.slice(GUEST_HOME.length) : path;
  const { readFile } = git.promises;
  return {
    ...git,
    promises: {
      ...git.promises,
      readFile: ((path, options) => readFile(owned(path), options)) as typeof readFile,
    },
  };
}

type GitConfigReader = Pick<ReturnType<typeof makeGit>, 'getConfig'>;

const DEFAULT_AUTHOR_NAME = 'rifty';
const DEFAULT_AUTHOR_EMAIL = 'rifty@localhost';

export function readOwnerGitEnvironment(): Record<string, string> {
  if (typeof globalThis.process?.env !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(globalThis.process.env)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** Who makes a commit now, by the rules of the terminal's git. Read at the commit: a bad one refuses it, never the project. */
export async function resolveOwnerGitCommitIdentity(
  git: GitConfigReader,
  env: Readonly<Record<string, string>> = readOwnerGitEnvironment(),
  who: 'author' | 'committer' = 'author',
): Promise<GitIdentity> {
  const variable = `GIT_${who.toUpperCase()}`;
  const config = async (key: 'name' | 'email') =>
    (await git.getConfig(`${who}.${key}`)) ?? (await git.getConfig(`user.${key}`));
  const name = env[`${variable}_NAME`] ?? (await config('name')) ?? DEFAULT_AUTHOR_NAME;
  const email = env[`${variable}_EMAIL`] ?? (await config('email')) ?? DEFAULT_AUTHOR_EMAIL;
  const date = env[`${variable}_DATE`];
  const now = { timestamp: Math.floor(Date.now() / 1_000), timezoneOffset: 0 };
  return { ...cleanIdent({ name, email }), ...(date ? parseDate(date) : now) };
}
