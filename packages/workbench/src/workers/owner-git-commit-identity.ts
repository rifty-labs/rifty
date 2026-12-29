import {
  type GitIdentity,
  cleanIdent,
  globalConfigPaths,
  type makeGit,
  parseDate,
  vfsToGitFs,
} from '@riftydev/git';

import type { FsSync } from '@riftydev/vfs';
import { guestPrivateRoot } from './guest-layout.ts';

/** The panel has the owner's paths and reads the same home as this project's terminal. */
export function ownerGitFs(fs: FsSync, root: string) {
  return vfsToGitFs(fs, globalConfigPaths(`${guestPrivateRoot(root)}/home`));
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

/** The author of a commit made now. Read at the commit: a bad one refuses it, never the project. */
export async function resolveOwnerGitCommitIdentity(
  git: GitConfigReader,
  env: Readonly<Record<string, string>> = readOwnerGitEnvironment(),
): Promise<GitIdentity> {
  const name = env.GIT_AUTHOR_NAME ?? (await git.getConfig('user.name')) ?? DEFAULT_AUTHOR_NAME;
  const email = env.GIT_AUTHOR_EMAIL ?? (await git.getConfig('user.email')) ?? DEFAULT_AUTHOR_EMAIL;
  const date = env.GIT_AUTHOR_DATE;
  const now = { timestamp: Math.floor(Date.now() / 1_000), timezoneOffset: 0 };
  return { ...cleanIdent({ name, email }), ...(date ? parseDate(date) : now) };
}
