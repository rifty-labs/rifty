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

  it.each(['commit -qam two', 'commit -qm two a', 'commit -q --amend -am two'])(
    '%s loses no `git add` of another process, whenever it starts',
    async (line) => {
      const { fs, git } = await repo();
      await git('add a');
      await git('commit -m one');
      for (let after = 0; after < 40; after += 3) {
        fs.writeFileSync('/repo/a', enc.encode(`a${after}`));
        fs.writeFileSync('/repo/n', enc.encode(`n${after}`));
        const commit = git(line);
        for (let i = 0; i < after; i++) await new Promise((resolve) => setImmediate(resolve));
        expect(await git('add n')).toEqual(done);
        expect(await commit).toEqual(done);
        // Nothing is left for it where `-a` came after the `add`.
        await git('commit -qm n');
        expect((await git('show HEAD:n')).stdout).toBe(`n${after}`);
        expect((await git('show HEAD:a')).stdout).toBe(`a${after}`);
      }
    },
  );

  it.each(['commit -qam two', 'commit -qm two a'])(
    '%s: an edit at any moment is in the commit or in the status',
    async (line) => {
      let calls = Number.POSITIVE_INFINITY;
      for (let at = 0; at < calls; at++) {
        const { fs, git } = await repo();
        await git('add a');
        await git('commit -m one');
        fs.writeFileSync('/repo/a', enc.encode('1'));
        const write = fs.writeFileSync.bind(fs);
        let count = 0;
        for (const verb of ['lstatSync', 'readFileBytesSync', 'writeFileSync'] as const) {
          const real = fs[verb].bind(fs) as (...args: unknown[]) => unknown;
          fs[verb] = ((...args: unknown[]) => {
            const result = real(...args);
            // The same size, so that the time alone tells it.
            if (count++ === at) write('/repo/a', enc.encode('2'));
            return result;
          }) as never;
        }
        expect(await git(line)).toEqual(done);
        calls = count;
        const committed = (await git('show HEAD:a')).stdout;
        const status = (await git('status --porcelain')).stdout;
        expect([committed, status.includes(' M a')], `after call ${at} of ${calls}`).toEqual(
          committed === '2' ? ['2', false] : ['1', true],
        );
      }
    },
  );

  it('stash loses no concurrent config', async () => {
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

  it('stash writes nothing to the config, also not for a while', async () => {
    const { fs, git } = await repo();
    const config = () => new TextDecoder().decode(fs.readFileBytesSync('/repo/.git/config'));
    await git('add a');
    await git('commit -m one');
    fs.writeFileSync('/repo/a', enc.encode('changed'));
    const before = config();
    const write = fs.writeFileSync.bind(fs);
    const written: string[] = [];
    fs.writeFileSync = (path, ...rest) => {
      written.push(path);
      write(path, ...rest);
    };
    expect((await git('stash')).exitCode).toBe(0);
    expect(written).not.toContain('/repo/.git/config');
    expect(config()).toBe(before);
    expect(fs.readFileBytesSync('/repo/a')).toEqual(enc.encode('a'));
  });

  it('a killed verb keeps the repository until it has stopped writing', async () => {
    const { fs, git } = await repo();
    for (let i = 0; i < 60; i++) fs.writeFileSync(`/repo/n${i}`, enc.encode(`${i}`));
    const kill = new AbortController();
    const killed = git('add .', kill.signal);
    while (fs.readdirSync('/repo/.git/objects').length < 6) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    kill.abort();
    expect(await git('config t.key 1')).toEqual(done);
    const index = fs.readFileBytesSync('/repo/.git/index');
    await killed; // its verb too: awaitAbortSettlement
    expect(fs.readFileBytesSync('/repo/.git/index')).toEqual(index);
  });

  it('two names of one `.git` are one repository', async () => {
    const { fs, git } = await repo();
    fs.mkdirSync('/repo/alias', { recursive: true });
    fs.symlinkSync('../.git', '/repo/alias/.git');
    const keys = [...'abcdef'];
    await Promise.all(
      keys.map((key, i) =>
        new Shell({ cwd: i % 2 ? '/repo/alias' : '/repo', env: ENV, fileSystem: fs }).run(
          `git config t.${key} 1`,
        ),
      ),
    );
    for (const key of keys) expect((await git(`config t.${key}`)).stdout, key).toBe('1\n');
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
    await navigator.locks.request('rifty:git::/repo/.git', async () => {
      added = terminal.run('git add a');
      while (entries === 0) await new Promise((resolve) => setImmediate(resolve));
      await queue([], async () => fs.writeFileSync('/repo/.git/written', enc.encode('1')));
    });
    expect(await added).toMatchObject(done);
    expect((await git('diff --cached --name-only')).stdout).toBe('a\n');
  });

  it.each(['a program', 'the terminal'])(
    '%s writes no other repository than the one it waited for',
    async (who) => {
      const { fs, git } = await repo();
      fs.mkdirSync('/repo/sub', { recursive: true });
      fs.writeFileSync('/repo/sub/x', enc.encode('x'));
      const mutationGuard: VfsMutationGuard = (_intents, apply) => Promise.resolve(apply());
      const waiting = new Shell({
        cwd: '/repo/sub',
        env: ENV,
        fileSystem: fs,
        ...(who === 'the terminal' && { mutationGuard }),
      });
      let added: ReturnType<Shell['run']> | undefined;
      await navigator.locks.request('rifty:git::/repo/.git', async () => {
        added = waiting.run('git add x');
        while (!(await navigator.locks.query()).pending?.length)
          await new Promise((resolve) => setImmediate(resolve));
        await new Shell({ cwd: '/repo/sub', env: ENV, fileSystem: fs }).run('git init');
        expect(fs.existsSync('/repo/sub/.git/HEAD')).toBe(true);
      });
      expect(await added).toMatchObject({
        exitCode: 128,
        stderr:
          'fatal: repository root changed while another git process was writing (expected /repo, found /repo/sub)\n',
      });
      expect(fs.existsSync('/repo/sub/.git/index')).toBe(false);
      expect((await git('diff --cached --name-only')).stdout).toBe('');
    },
  );

  it(
    'a writer that does not end is reported, not waited for without end',
    { timeout: 20_000 },
    async () => {
      const { git } = await repo();
      await navigator.locks.request('rifty:git::/repo/.git', async () => {
        expect((await git('status --porcelain')).exitCode).toBe(0);
        expect(await git('add a')).toEqual({
          exitCode: 128,
          stdout: '',
          stderr:
            "fatal: waited 5 s for another git process that writes '/repo/.git'; try again when it ends\n",
        });
      });
      expect(await git('add a')).toEqual(done);
    },
  );
});
