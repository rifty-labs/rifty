import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';
import { GIT_TEST, gitServer } from './git-server.ts';

// Readings: git 2.53.0 on Linux, 2026-12-24, against the same repository.
test.use(GIT_TEST);
test('git push from the terminal to a real git server', async ({ page }) => {
  test.setTimeout(120_000);
  const projects = mkdtempSync(join(tmpdir(), 'rifty-git-push-'));
  const up = join(projects, 'up.git');
  const host = (...args: string[]) =>
    execFileSync('git', ['-C', up, ...args], { encoding: 'utf8' }).trim();
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', up]);
  host('config', 'http.receivepack', 'true');
  const server = gitServer(projects);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'git-push',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  const run = async (line: string) => {
    const { exit, out } = await execLine(page, line);
    return { exit, out: out.replaceAll('\r\n', '\n').replace(/\b[0-9a-f]{7}\b/g, '…') };
  };
  const url = `https://git.test:${port}/up.git`;
  try {
    await writeOwnerFile(page, '/scratch/a', '1\n');
    await run(`git remote add origin ${url}`);
    await run('git add a');
    expect((await run('git commit -m one')).exit).toBe(0);
    await run('git tag v1');
    expect(await run('git push --porcelain -u origin main --tags')).toEqual({
      exit: 0,
      out: `To ${url}\n*\trefs/heads/main:refs/heads/main\t[new branch]\n*\trefs/tags/v1:refs/tags/v1\t[new tag]\nbranch 'main' set up to track 'origin/main'.\nDone\n`,
    });
    expect(host('log', '--format=%s %D', '-1', 'main')).toBe('one HEAD -> main, tag: v1');
    expect(host('show', 'main:a')).toBe('1');
    expect(await run('git push')).toEqual({ exit: 0, out: 'Everything up-to-date\n' });
    // Someone else's commit is not written over.
    const theirs = host(
      '-c',
      'user.name=O',
      '-c',
      'user.email=o@example.invalid',
      'commit-tree',
      '-p',
      'main',
      '-m',
      'theirs',
      'main^{tree}',
    );
    host('update-ref', 'refs/heads/main', theirs);
    await writeOwnerFile(page, '/scratch/a', '2\n');
    await run('git add a');
    expect((await run('git commit -m two')).exit).toBe(0);
    const refused = await run('git push');
    expect(refused.exit).toBe(1);
    expect(refused.out).toContain(' ! [rejected]        main -> main (fetch first)\nerror: failed');
    expect(host('rev-parse', 'main')).toBe(theirs);
  } finally {
    await closeOwner(page);
    server.close();
    rmSync(projects, { recursive: true, force: true });
  }
});
