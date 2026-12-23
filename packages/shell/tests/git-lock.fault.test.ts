import type { VfsMutationGuard } from '@riftydev/vfs';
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

/** Several processes: a Shell each over one namespace, as the children of a program. */
async function repo() {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/repo', { recursive: true });
  for (const name of ['a', 'b', 'c']) fs.writeFileSync(`/repo/${name}`, enc.encode(name));
  const git = async (line: string, signal?: AbortSignal) => {
    const { exitCode, stdout, stderr } = await new Shell({
      cwd: '/repo',
      env: ENV,
      fileSystem: fs,
    }).run(`git ${line}`, { awaitAbortSettlement: true, ...(signal && { signal }) });
    return { exitCode, stdout, stderr };
  };
  await git('init');
  return { fs, git };
}
const done = { exitCode: 0, stdout: '', stderr: '' };

describe('git writers of one repository [fault: concurrent-same-key]', () => {
  it('started at once, each takes effect', async () => {
    const { git } = await repo();
    expect(await Promise.all(['a', 'b', 'c'].map((name) => git(`add ${name}`)))).toEqual([
      done,
      done,
      done,
    ]);
    expect((await git('diff --cached --name-only')).stdout).toBe('a\nb\nc\n');
    await Promise.all(['x', 'y', 'z'].map((key) => git(`config t.${key} 1`)));
    for (const key of ['x', 'y', 'z']) expect((await git(`config t.${key}`)).stdout).toBe('1\n');
  });

  it('stash, which writes its identity to the config for a while, loses no concurrent config', async () => {
    const { fs, git } = await repo();
    await git('add a');
    await git('commit -m one');
    fs.writeFileSync('/repo/a', enc.encode('changed'));
    const stash = git('stash create');
    const keys = [...'abcdefghijklmnopqrst'];
    for (const key of keys) expect(await git(`config t.${key} 1`)).toEqual(done);
    expect((await stash).stdout).toMatch(/^[0-9a-f]{40}\n$/);
    for (const key of keys) expect((await git(`config t.${key}`)).stdout, key).toBe('1\n');
  });

  it('a killed verb writes nothing more, and the next one runs', async () => {
    const { fs, git } = await repo();
    await git('add a');
    for (let i = 0; i < 60; i++) fs.writeFileSync(`/repo/n${i}`, enc.encode(`${i}`));
    const objects = () => fs.readdirSync('/repo/.git/objects').length;
    for (const line of ['commit -m late', 'add .']) {
      const kill = new AbortController();
      const before = objects();
      const killed = git(line, kill.signal);
      while (objects() === before) await new Promise((resolve) => setImmediate(resolve));
      kill.abort();
      expect((await killed).exitCode, line).toBe(130);
      expect((await git('log --format=%s')).stdout, line).toBe('');
      expect((await git('diff --cached --name-only')).stdout.split('\n').length).toBeLessThan(60);
    }
    expect(await git('add .')).toEqual(done);
  });

  it('a terminal verb leaves the owner queue to the child that writes, and runs after it', async () => {
    const { fs, git } = await repo();
    let last: Promise<unknown> = Promise.resolve();
    let entries = 0;
    const queue: VfsMutationGuard = (_intents, apply) => {
      entries++;
      const turn = last.then(() => apply());
      last = turn.catch(() => {});
      return turn;
    };
    const terminal = new Shell({ cwd: '/repo', env: ENV, fileSystem: fs, mutationGuard: queue });
    let added: ReturnType<Shell['run']> | undefined;
    // The child holds the repository; its next write goes through the owner's queue.
    await navigator.locks.request('rifty:git:/repo', async () => {
      added = terminal.run('git add a');
      while (entries === 0) await new Promise((resolve) => setImmediate(resolve));
      await queue([], async () => fs.writeFileSync('/repo/.git/written', enc.encode('1')));
    });
    expect(await added).toMatchObject(done);
    expect((await git('diff --cached --name-only')).stdout).toBe('a\n');
  });

  it(
    'a writer that does not end is reported, not waited for without end',
    { timeout: 20_000 },
    async () => {
      const { git } = await repo();
      await navigator.locks.request('rifty:git:/repo', async () => {
        expect((await git('status --porcelain')).exitCode).toBe(0);
        expect(await git('add a')).toEqual({
          exitCode: 128,
          stdout: '',
          stderr:
            "fatal: another git process has been writing '/repo/.git' for 5 s; try again when it ends\n",
        });
      });
      expect(await git('add a')).toEqual(done);
    },
  );
});
