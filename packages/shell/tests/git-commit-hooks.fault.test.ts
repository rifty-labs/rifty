import type { VfsMutationGuard } from '@riftydev/vfs';
import { MemoryFsSync, VfsError } from '@riftydev/vfs/internal';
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
  const outer = new Shell({ fileSystem: fs, env: ENV, cwd: '/r/d', mutationGuard: guard });
  const pending = () =>
    fs.readdirSync('/r/.git').filter(({ name }) => name.startsWith('next-index-'));
  return { shell, outer, fs, hook, pending };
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
    for (const args of ['-a', '../a']) {
      it(`commit ${args} refuses to overwrite a concurrent add [fault: concurrent-same-key]`, async () => {
        const { shell, outer, hook, pending } = await repo();
        hook('echo fixed >a; git add a; unset GIT_INDEX_FILE; echo other >b; git add b');
        const result = await outer.run(`git commit -qm next ${args}`);
        expect(result.exitCode, result.stderr).toBe(128);
        expect(result.stderr).toContain('index changed');
        expect((await shell.run('git log -1 --format=%s; git status --short')).stdout).toBe(
          'base\n M a\nA  b\n',
        );
        expect(pending()).toEqual([]);
      });
      it(`commit ${args} runs a nested writer and cleans up on refusal`, async () => {
        const { shell, outer, hook, pending } = await repo();
        hook('echo fixed >a; git add a && git diff --cached --name-only; exit 3');
        const result = await outer.run(`git commit -qm next ${args}`);
        expect([result.exitCode, result.stderr]).toEqual([1, 'a\n']);
        expect((await shell.run('git status --short')).stdout).toBe(' M a\n');
        expect(pending()).toEqual([]);
      });
    }
    it('a new repository in the calling directory stops publication [fault: concurrent-same-key]', async () => {
      const { shell, outer, hook, pending } = await repo();
      hook('git init -q d');
      const result = await outer.run('git commit -qam next');
      expect(result.stderr).toContain('repository root changed');
      expect(result.exitCode).toBe(128);
      expect((await shell.run('git log -1 --format=%s')).stdout).toBe('base\n');
      expect(pending()).toEqual([]);
    });
    it('an inner commit -a leaves no scratch index [fault: concurrent-same-key]', async () => {
      const { shell, outer, hook, pending } = await repo();
      hook('echo inner >a; git commit -nqam inner');
      const result = await outer.run('git commit -qam next');
      expect(result.stderr).toContain("cannot lock ref 'HEAD'");
      expect(result.exitCode).toBe(128);
      expect((await shell.run('git log --format=%s')).stdout).toBe('inner\nbase\n');
      expect(pending()).toEqual([]);
    });
    for (const args of ['-a', '../a'])
      it(`another commit cannot replace the message a hook has: ${args} [fault: concurrent-same-key]`, async () => {
        const { shell, outer, fs, hook } = await repo();
        await shell.run('git add a');
        // Without the variable it is the commit of another terminal.
        hook(
          'if grep -q second "$1"; then exit 1; fi; unset GIT_INDEX_FILE; git commit -m second -a; echo "second: $?"',
          'commit-msg',
        );
        const result = await outer.run(`git commit -qm first ${args}`);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stderr).toMatch(/^fatal: another git commit .*\nsecond: 128\n$/);
        expect((await shell.run('git log --format=%s')).stdout).toBe('first\nbase\n');
        fs.rmSync('/r/.git/hooks/commit-msg', {});
        const next = await shell.run('git commit --allow-empty -qm third');
        expect(next.exitCode, next.stderr).toBe(0);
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
      expect((await outer.run('git commit -qam next')).exitCode).toBe(1);
      hook('echo inner >a; git commit -nqam inner');
      expect((await outer.run('git commit -qam next')).exitCode).toBe(128);
      expect((await shell.run('git commit --allow-empty -nqam last')).stderr).toBe('');
    });
    it('a failed cleanup does not hide what went wrong [fault: storage]', async () => {
      const { shell, outer, fs, hook } = await repo();
      hook('echo checked');
      const [rm, rename] = [fs.rmSync.bind(fs), fs.renameSync.bind(fs)];
      fs.rmSync = (path, options = {}) => {
        if (path.includes('next-index-')) throw new VfsError('EIO', path);
        rm(path, options);
      };
      fs.renameSync = (from, to) => {
        if (from.endsWith('/index.rifty')) throw new VfsError('EIO', from);
        rename(from, to);
      };
      const result = await outer.run('git commit -qam next');
      expect(result.exitCode).not.toBe(0);
      const oid = (await shell.run('git rev-parse HEAD')).stdout.trim();
      expect(result.stderr).toContain(`the commit ${oid} is made`);
      expect(result.stderr).toContain('next-index-');
    });
    it('a hook reads EOF, not the input of the commit', async () => {
      const { outer, hook } = await repo();
      hook('if read line; then echo "got $line"; else echo eof; fi');
      const result = await outer.run('echo typed | git commit -qam next');
      expect([result.exitCode, result.stderr]).toEqual([0, 'eof\n']);
    });
  });

it('a second admission can refuse publication and cleanup still goes through the guard', async () => {
  const paths: string[] = [];
  const { shell, outer, hook, pending } = await setup((intents, apply) => {
    const intent = intents[0]!;
    if ('path' in intent) paths.push(intent.path);
    if (paths.length === 2) throw new Error('writes stopped');
    return apply();
  });
  hook('echo checked');
  const result = await outer.run('git commit -qam next');
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain('writes stopped');
  expect(paths).toEqual(['/r/.git', '/r/.git', expect.stringContaining('/r/.git/next-index-')]);
  expect((await shell.run('git log -1 --format=%s; git status --short')).stdout).toBe(
    'base\n M a\n',
  );
  expect(pending()).toEqual([]);
});

it('an index link named like a hook index is not a writable alternate index', async () => {
  const { shell, fs } = await setup();
  const name = `/r/.git/next-index-${crypto.randomUUID()}.lock`;
  fs.symlinkSync('/r/.git/index', name);
  const result = await shell.run(`GIT_INDEX_FILE=${name} git add a`);
  expect(result.exitCode).toBe(128);
  expect(result.stderr).toContain('git.GIT_INDEX_FILE');
  expect((await shell.run('git status --short')).stdout).toBe(' M a\n');
});

it('cancelled pre-commit leaves no scratch index [fault: torn-state]', async () => {
  const { outer, shell, hook, pending } = await setup();
  hook('echo started; sleep 30');
  const cancel = new AbortController();
  const result = await outer.run('git commit -qam next', {
    signal: cancel.signal,
    awaitAbortSettlement: true,
    onChunk(text) {
      if (text.includes('started')) cancel.abort();
    },
  });
  expect(result.exitCode).toBe(130);
  expect(pending()).toEqual([]);
  expect((await shell.run('git log -1 --format=%s; git status --short')).stdout).toBe(
    'base\n M a\n',
  );
  const next = await shell.run('git commit -nqam next');
  expect([next.exitCode, next.stderr]).toEqual([0, '']);
});

it('a hook that moves .git away stops the commit [fault: concurrent-same-key]', async () => {
  const { outer, fs, hook } = await setup();
  hook('mv .git old');
  const result = await outer.run('git commit -qam next');
  expect(result.exitCode).toBe(128);
  expect(fs.existsSync('/r/.git')).toBe(false);
});

it('a link in place of the message file is refused by name', async () => {
  const { outer, shell, fs } = await setup();
  fs.rmSync('/r/.git/COMMIT_EDITMSG', { force: true });
  fs.symlinkSync('/r/a', '/r/.git/COMMIT_EDITMSG');
  const result = await outer.run('git commit -qam next');
  expect([result.exitCode, result.stderr]).toEqual([
    128,
    'Not implemented: git.commit.message-symlink\n',
  ]);
  expect((await shell.run('cat a; git log --format=%s')).stdout).toBe('two\nbase\n');
});
