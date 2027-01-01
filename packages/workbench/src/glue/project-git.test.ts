/** A project whose `.git/config` includes a file of HOME: `/home/rifty` of its terminal. */
import { Shell } from '@riftydev/shell';
import { createMemoryFs } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { createPlaygroundScmAdapter } from '../workbench/internal/playground-scm.ts';
import { resolveOwnerGitCommitIdentity } from '../workers/owner-git-commit-identity.ts';
import {
  amendStarterGeneratedBaseline,
  ensureStarterInitialCommit,
} from './git-initial-baseline.ts';
import { projectGit } from './project-git.ts';

const ROOT = '/w/1/project';
const ID = { name: 'rifty', email: 'rifty@localhost', timestamp: 1, timezoneOffset: 0 };
async function project(included: string, seeded = false) {
  const { vfs, fsSync } = createMemoryFs();
  await vfs.mkdir(ROOT, { recursive: true });
  await vfs.mkdir('/w/1/guest/home', { recursive: true });
  await vfs.writeFile('/w/1/guest/home/id', included);
  const git = projectGit(fsSync, ROOT);
  await git.init();
  if (seeded) await git.commit({ message: 'seed', author: ID, committer: ID });
  const config = new TextDecoder().decode(await vfs.readFile(`${ROOT}/.git/config`));
  await vfs.writeFile(`${ROOT}/.git/config`, `${config}[include]\n\tpath = ~/id\n`);
  await vfs.writeFile(`${ROOT}/run.sh`, 'echo\n');
  fsSync.chmodSync(`${ROOT}/run.sh`, 0o755);
  return { vfs, fsSync };
}

it('the first commit of a starter, and its lock, by the settings of the included file', async () => {
  const { vfs, fsSync } = await project('[core]\n\tfilemode = false\n');
  const oid = (await ensureStarterInitialCommit(fsSync, ROOT)) as string;
  expect(oid).toMatch(/^[0-9a-f]{40}$/);
  const shell = new Shell({ cwd: ROOT, fileSystem: fsSync, env: { HOME: '/w/1/guest/home' } });
  expect((await shell.run('git ls-files -s')).stdout).toMatch(/^100644 .*\trun\.sh\n$/);
  const lock = new TextEncoder().encode('{}\n');
  await vfs.writeFile(`${ROOT}/package-lock.json`, lock);
  expect(await amendStarterGeneratedBaseline(fsSync, ROOT, oid, lock)).toBe(true);
});

it('the Source Control panel opens, and commits with the name of the included file', async () => {
  const { vfs, fsSync } = await project('[user]\n\tname = Inc\n\temail = inc@example.com\n', true);
  const git = projectGit(fsSync, ROOT);
  const scm = await createPlaygroundScmAdapter({
    projectRoot: ROOT,
    vfs,
    git,
    commitIdentity: () => resolveOwnerGitCommitIdentity(git, {}),
  });
  await git.add('run.sh');
  await scm.commit('one');
  expect((await git.log())[0]?.author).toMatchObject({ name: 'Inc', email: 'inc@example.com' });
});
