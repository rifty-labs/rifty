import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';

const ENV = {
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
};
const enc = new TextEncoder();

/** Two processes: a Shell each over one namespace, as two children of a program. */
async function repo() {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/repo', { recursive: true });
  for (const name of ['a', 'b', 'c']) fs.writeFileSync(`/repo/${name}`, enc.encode(name));
  const git = async (line: string) => {
    const { exitCode, stdout, stderr } = await new Shell({
      cwd: '/repo',
      env: ENV,
      fileSystem: fs,
    }).run(`git ${line}`);
    return { exitCode, stdout, stderr };
  };
  await git('init');
  return { fs, git };
}

// Texts and statuses: git 2.53.0.
const INDEX = /^fatal: Unable to create '\/repo\/\.git\/index\.lock': File exists\.\n/;
const CONFIG = 'error: could not lock config file .git/config: File exists\n';

describe('git writers of one repository [fault: concurrent-same-key]', () => {
  it('no write is lost behind status 0: each took effect or was refused', async () => {
    const { git } = await repo();
    const added = await Promise.all(['a', 'b', 'c'].map((name) => git(`add ${name}`)));
    const staged = (await git('diff --cached --name-only')).stdout;
    const ok = ['a', 'b', 'c'].filter((_, i) => added[i]!.exitCode === 0);
    expect(ok.length).toBeGreaterThan(0);
    expect(staged).toBe(ok.map((name) => `${name}\n`).join(''));
    for (const { exitCode, stderr } of added)
      if (exitCode !== 0) expect([exitCode, stderr]).toEqual([128, expect.stringMatching(INDEX)]);

    const set = await Promise.all(['x', 'y', 'z'].map((key) => git(`config t.${key} 1`)));
    for (const [i, key] of ['x', 'y', 'z'].entries()) {
      const { exitCode, stderr } = set[i]!;
      expect((await git(`config t.${key}`)).stdout, key).toBe(exitCode === 0 ? '1\n' : '');
      if (exitCode !== 0) expect([exitCode, stderr]).toEqual([255, CONFIG]);
    }
  });

  it('a lock left behind refuses writers, not readers, until its file is removed', async () => {
    const { fs, git } = await repo();
    fs.writeFileSync('/repo/.git/index.lock', enc.encode(''));
    fs.writeFileSync('/repo/.git/config.lock', enc.encode(''));
    expect(await git('add a')).toMatchObject({
      exitCode: 128,
      stderr: expect.stringMatching(INDEX),
    });
    expect(await git('config t.x 1')).toMatchObject({ exitCode: 255, stderr: CONFIG });
    expect(await git('remote add o https://example.invalid/r')).toMatchObject({
      exitCode: 128,
      stderr: CONFIG,
    });
    expect((await git('status --porcelain')).exitCode).toBe(0);
    fs.rmSync('/repo/.git/index.lock', {});
    fs.rmSync('/repo/.git/config.lock', {});
    expect((await git('add a')).exitCode).toBe(0);
    expect((await git('config t.x 1')).exitCode).toBe(0);
    // Its own lock goes with it, a refused verb's too.
    expect((await git('commit --frob -m x')).exitCode).toBe(128);
    expect((await git('rm no-such-file')).exitCode).not.toBe(0);
    expect(fs.readdirSync('/repo/.git').filter(({ name }) => name.endsWith('.lock'))).toEqual([]);
  });
});
