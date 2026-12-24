import { expect, it } from 'vitest';
import { resolveOwnerGitCommitIdentity } from './owner-git-commit-identity.ts';

const git = { getConfig: async (key: string) => (key === 'user.name' ? 'U' : undefined) };

it('a commit from the panel has the date of the environment, with its zone', async () => {
  const at = (date: string) => resolveOwnerGitCommitIdentity(git, { GIT_AUTHOR_DATE: date });
  expect(await at('1600000000 +0200')).toEqual({
    name: 'U',
    email: 'rifty@localhost',
    timestamp: 1_600_000_000,
    timezoneOffset: -120,
  });
  await expect(at('soon')).rejects.toThrow('invalid date format: soon');
});
