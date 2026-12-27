import type { VfsMutationGuard } from '@riftydev/vfs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { ENV } from './_host-git.ts';

const encode = (text: string) => new TextEncoder().encode(text);
async function setup(guard?: VfsMutationGuard) {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/r/d', { recursive: true });
  const shell = new Shell({ fileSystem: fs, env: ENV, cwd: '/r' });
  const initial = await shell.run('git init -q && echo one >a && git add a && git commit -qm base');
  expect(initial.exitCode, initial.stderr).toBe(0);
  fs.mkdirSync('/r/.git/hooks', { recursive: true });
  const hook = (script: string, phase = 'pre-commit') =>
    fs.writeFileSync(`/r/.git/hooks/${phase}`, encode(`#!/bin/sh\n${script}\n`), 0o755);
  fs.writeFileSync('/r/a', encode('two\n'));
  await shell.run('git add a');
  const outer = new Shell({ fileSystem: fs, env: ENV, cwd: '/r/d', mutationGuard: guard });
  return { shell, outer, fs, hook };
}

for (const guarded of [false, true])
  describe(guarded ? 'owner queue' : 'child', () => {
    const repo = async () => {
      let tail: Promise<unknown> = Promise.resolve();
      const queue: VfsMutationGuard = (_, apply) => {
        const next = tail.then(() => apply());
        tail = next.catch(() => {});
        return next;
      };
      return setup(guarded ? queue : undefined);
    };
    it('a hook runs a nested writer; what it staged stays after a refusal', async () => {
      const { shell, outer, hook } = await repo();
      hook('echo fixed >a; git add a && git diff --cached --name-only; exit 3');
      const result = await outer.run('git commit -qm next');
      expect([result.exitCode, result.stderr]).toEqual([1, 'a\n']);
      expect((await shell.run('git status --short; git show :a')).stdout).toBe('M  a\nfixed\n');
    });
    for (const form of ['-a', '-i ../a', '../a', '--amend --only'])
      it(`a second commit ${form} leaves the message a hook has alone`, async () => {
        const { shell, outer, hook } = await repo();
        // Without the variable it is the commit of another terminal.
        hook(
          `unset GIT_INDEX_FILE; cd d; git commit --allow-empty -m '' ${form}; echo "second: $?"`,
          'commit-msg',
        );
        const result = await outer.run('git commit -qm first');
        expect([result.exitCode, result.stderr]).toEqual([
          0,
          'Aborting commit due to empty commit message.\nsecond: 1\n',
        ]);
        expect((await shell.run('git log --format=%s')).stdout).toBe('first\nbase\n');
      });
    it('a new repository in the calling directory stops publication [fault: concurrent-same-key]', async () => {
      const { shell, outer, hook } = await repo();
      hook('git init -q d');
      const result = await outer.run('git commit -qm next');
      expect(result.stderr).toContain('repository root changed');
      expect(result.exitCode).toBe(128);
      expect((await shell.run('git log -1 --format=%s')).stdout).toBe('base\n');
    });
    it('commits without hooks wait for each other, and none refuses the next', async () => {
      const { shell, outer } = await repo();
      const runs = ['x', 'y', 'z'].map((name, i) =>
        (i % 2 ? shell : outer).run(`git commit --allow-empty -qm ${name}`),
      );
      const said = (await Promise.all(runs)).map(({ exitCode, stderr }) => [exitCode, stderr]);
      expect(said).toEqual([
        [0, ''],
        [0, ''],
        [0, ''],
      ]);
      expect((await shell.run('git log --format=%s')).stdout.split('\n').length).toBe(5);
    });
    it('a commit a hook stopped leaves the way free', async () => {
      const { shell, outer, hook } = await repo();
      hook('exit 3');
      expect((await outer.run('git commit -qm next')).exitCode).toBe(1);
      hook('echo inner >a; git commit -nqam inner');
      expect((await outer.run('git commit -qm next')).exitCode).toBe(128);
      expect((await shell.run('git commit --allow-empty -nqam last')).stderr).toBe('');
    });
    it('a hook reads EOF, not the input of the commit', async () => {
      const { outer, hook } = await repo();
      hook('if read line; then echo "got $line"; else echo eof; fi');
      const result = await outer.run('echo typed | git commit -qm next');
      expect([result.exitCode, result.stderr]).toEqual([0, 'eof\n']);
    });
  });

it('a second admission can refuse publication', async () => {
  const paths: string[] = [];
  const { shell, outer, hook } = await setup((intents, apply) => {
    const intent = intents[0]!;
    if ('path' in intent) paths.push(intent.path);
    if (paths.length === 2) throw new Error('writes stopped');
    return apply();
  });
  hook('echo checked');
  const result = await outer.run('git commit -qm next');
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain('writes stopped');
  expect(paths).toEqual(['/r/.git', '/r/.git']);
  expect((await shell.run('git log -1 --format=%s; git status --short')).stdout).toBe(
    'base\nM  a\n',
  );
});

it.each(['pre-commit', 'prepare-commit-msg', 'commit-msg'])(
  'a cancelled %s publishes nothing, and the next commit goes on [fault: torn-state]',
  async (phase) => {
    const { outer, shell, fs, hook } = await setup();
    hook('echo started; sleep 30', phase);
    const cancel = new AbortController();
    const result = await outer.run('git commit -qm next', {
      signal: cancel.signal,
      awaitAbortSettlement: true,
      onChunk(text) {
        if (text.includes('started')) cancel.abort();
      },
    });
    expect(result.exitCode).toBe(130);
    expect((await shell.run('git log -1 --format=%s; git status --short')).stdout).toBe(
      'base\nM  a\n',
    );
    fs.rmSync(`/r/.git/hooks/${phase}`, {});
    const next = await shell.run('git commit -qm next');
    expect([next.exitCode, next.stderr]).toEqual([0, '']);
  },
);

for (const awaitAbortSettlement of [true, false])
  it.each(['pre-commit', 'prepare-commit-msg', 'commit-msg'])(
    `a commit cancelled at the hint about %s publishes nothing, settlement awaited: ${awaitAbortSettlement} [fault: torn-state]`,
    async (phase) => {
      const { outer, shell, fs } = await setup();
      fs.writeFileSync(`/r/.git/hooks/${phase}`, encode('#!/bin/sh\nexit 1\n'), 0o644);
      const cancel = new AbortController();
      const result = await outer.run('git commit -qm next', {
        signal: cancel.signal,
        awaitAbortSettlement,
        onChunk(text) {
          if (text.includes('hint:')) cancel.abort();
        },
      });
      expect([result.exitCode, cancel.signal.aborted]).toEqual([130, true]);
      // It waits for the repository's turn: a late commit would be made by then.
      expect((await shell.run('git branch fence')).exitCode).toBe(0);
      expect((await shell.run('git log --format=%s; git status --short')).stdout).toBe(
        'base\nM  a\n',
      );
      expect((await shell.run('git commit -qm next')).exitCode).toBe(0);
      expect((await shell.run('git log --format=%s; git status --short')).stdout).toBe(
        'next\nbase\n',
      );
    },
  );

it('a hook that moves .git away stops the commit [fault: concurrent-same-key]', async () => {
  const { outer, fs, hook } = await setup();
  hook('mv .git old');
  const result = await outer.run('git commit -qm next');
  expect(result.exitCode).toBe(128);
  expect(fs.existsSync('/r/.git')).toBe(false);
});

it('a link in place of the message file is refused by name', async () => {
  const { outer, shell, fs } = await setup();
  fs.rmSync('/r/.git/COMMIT_EDITMSG', { force: true });
  fs.symlinkSync('/r/a', '/r/.git/COMMIT_EDITMSG');
  const result = await outer.run('git commit -qm next');
  expect([result.exitCode, result.stderr]).toEqual([
    128,
    'Not implemented: git.commit.message-symlink\n',
  ]);
  expect((await shell.run('cat a; git log --format=%s')).stdout).toBe('two\nbase\n');
});
