import type { VfsMutationGuard } from '@riftydev/vfs';
import { MemoryFsSync, VfsError } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { ENV, Repo, native, root } from './_host-git.ts';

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

it("a hook's stash pop keeps the entry when its own index is not saved [fault: io-error]", async () => {
  const { shell, outer, hook, fs } = await setup();
  await shell.run('git stash');
  fs.writeFileSync('/r/b', encode('new\n'));
  await shell.run('git add b');
  const synced: string[] = [];
  const syncFile = async (path: string) => {
    synced.push(path);
    if (/next-index-/.test(path)) throw new VfsError('EIO', path, 'EIO: i/o error');
  };
  Object.assign(fs, { syncFile });
  hook('git stash pop -q; echo "pop $?"; git stash list');
  const result = await outer.run('git commit -qam next');
  expect(synced.some((path) => /next-index-/.test(path))).toBe(true);
  expect(result.stderr).toContain('EIO');
  expect(result.stderr).toMatch(/pop [1-9]\d*\nstash@\{0\}: /);
});

it('guard refusal after pre-commit releases the temporary index [fault: torn-state]', async () => {
  let calls = 0;
  const { shell, outer, hook, fs } = await setup((_, apply) => {
    if (++calls === 2) throw new Error('writes stopped');
    return apply();
  });
  hook('echo checked');
  const before = fs.readFileBytesSync('/r/.git/index');
  const result = await outer.run('git commit -qam rejected');
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain('writes stopped');
  expect(fs.readFileBytesSync('/r/.git/index')).toEqual(before);
  expect(fs.readdirSync('/r/.git').some(({ name }) => name.startsWith('next-index-'))).toBe(false);
  expect((await shell.run('git commit -qam next')).exitCode).toBe(0);
  expect((await shell.run('git log --format=%s')).stdout).toBe('next\nbase\n');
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

function barrier() {
  let open!: () => void;
  const reached = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { reached, open };
}

for (const guarded of [false, true]) {
  for (const args of ['-a', '-i ../a', '../a', '-o ../a', '--amend --only'])
    it(`a plain commit beside commit ${args} is refused before pre-commit, guarded=${guarded} [fault: concurrent-same-key]`, async () => {
      const { shell, outer, fs, hook } = await setup(guarded ? (_, apply) => apply() : undefined);
      const ready = barrier();
      const resume = barrier();
      outer.registerCommand('checkpoint', async () => {
        ready.open();
        await resume.reached;
        return 0;
      });
      hook('echo pre >>.git/ran; echo formatted >a; git add a');
      hook('checkpoint', 'commit-msg');
      const first = outer.run(`git commit -qm first ${args}`);
      try {
        await Promise.race([
          ready.reached,
          first.then((r) => {
            throw new Error(`missed hook: ${r.stderr}`);
          }),
        ]);
        const before = fs.readFileBytesSync('/r/.git/index');
        const second = await shell.run('git commit -qm second');
        expect(second.exitCode, second.stderr).toBe(128);
        expect(second.stderr).toContain("Unable to create '/r/.git/index.lock'");
        expect(
          (await shell.run('git show :a; git diff --cached --name-only; git log --format=%s'))
            .stdout,
        ).toBe('two\na\nbase\n');
        const stash = await shell.run('git stash');
        expect(stash.exitCode, stash.stderr).toBe(1);
        expect(stash.stderr).toContain("error: Unable to create '/r/.git/index.lock'");
        expect(fs.existsSync('/r/.git/refs/stash')).toBe(false);
        expect(fs.readFileBytesSync('/r/.git/index')).toEqual(before);
        expect((await shell.run('cat a; cat .git/COMMIT_EDITMSG')).stdout).toBe(
          'formatted\nfirst\n',
        );
      } finally {
        resume.open();
        await first;
      }
      expect((await first).exitCode).toBe(0);
      const left = await shell.run('git log --format=%s; git show HEAD:a; cat .git/ran');
      expect(left.stdout).toBe(
        `${args.includes('amend') ? 'first\n' : 'first\nbase\n'}formatted\npre\n`,
      );
    });
}

it('an index publication failure leaves a recoverable index and names the commit [fault: torn-state]', async () => {
  // Force git's index rename to fail after the ref moves.
  const host = new Repo(`${root}/publish`)
    .mkdir('.')
    .git('init', '-q', '-b', 'main')
    .write('a', 'one\n')
    .git('add', 'a')
    .git('commit', '-qm', 'base')
    .write('a', 'two\n')
    .write('.git/hooks/commit-msg', '#!/bin/sh\nmv .git/index .git/before; mkdir .git/index\n')
    .chmod('.git/hooks/commit-msg', 0o755);
  const live = native(host.dir, ['commit', '-qam', 'made']);
  expect(live.code).toBe(128);
  expect(native(host.dir, ['log', '-1', '--format=%s']).out).toBe('made\n');
  const { shell, outer, hook, fs } = await setup();
  hook('echo fixed >a; git add a');
  hook('echo later >a; git add a', 'commit-msg');
  const rename = fs.renameSync.bind(fs);
  fs.renameSync = (from, to) => {
    if (to === '/r/.git/index') throw new Error('disk full');
    return rename(from, to);
  };
  const result = await outer.run('git commit -qam made');
  expect(result.exitCode, result.stderr).toBe(128);
  expect(result.stderr).toContain(live.err);
  expect(result.stderr).toContain('"git restore --staged ." from the repository root');
  const path = result.stderr.match(/\.git\/index\.rifty-[a-f0-9-]+/)?.[0];
  expect(path).toBeDefined();
  expect((await shell.run('git log -1 --format=%s; git show HEAD:a; git show :a')).stdout).toBe(
    'made\nfixed\ntwo\n',
  );
  fs.renameSync = rename;
  expect((await shell.run('git restore --staged .')).exitCode).toBe(0);
  expect((await shell.run('git show :a')).stdout).toBe('fixed\n');
  expect((await shell.run(`mv ${path} .git/index`)).exitCode).toBe(0);
  expect((await shell.run('git show :a')).stdout).toBe('later\n');
});

it('owner writes respect a hook on a public mount [fault: concurrent-same-key]', async () => {
  const { freeRepositoryTurn, queuedRepositoryTurn } = await import('../src/child-commands.ts');
  const { outer, fs, hook } = await setup();
  const repository = { fileSystem: fs, root: '/r' };
  const owner = async () => {
    fs.writeFileSync('/r/owner', encode('called'));
    return true;
  };
  const attempts: string[] = [];
  hook('ask-owner');
  outer.registerCommand('ask-owner', async () => {
    attempts.push(String(await freeRepositoryTurn(repository, owner, false)));
    await queuedRepositoryTurn(repository, async (admit) => admit(owner)).catch((error) =>
      attempts.push(error.message),
    );
    return 0;
  });
  expect((await outer.run('git commit -qam first')).exitCode).toBe(0);
  expect(attempts).toEqual(['false', expect.stringContaining('/r/.git/index.lock')]);
  expect(fs.existsSync('/r/owner')).toBe(false);
  expect(await queuedRepositoryTurn(repository, async (admit) => admit(owner))).toBe(true);
});

for (const phase of ['pre-commit', 'prepare-commit-msg', 'commit-msg']) {
  it(`Ctrl+C at ${phase} discards the temporary index [fault: torn-state]`, async () => {
    const { outer, fs, hook, shell } = await setup();
    const before = fs.readFileBytesSync('/r/.git/index');
    hook('echo staged >a; git add a; echo started; sleep 30', phase);
    const stop = new AbortController();
    const result = await outer.run('git commit -qam stopped', {
      signal: stop.signal,
      awaitAbortSettlement: true,
      onChunk(text) {
        if (text.includes('started')) stop.abort();
      },
    });
    expect(result.exitCode).toBe(130);
    expect(fs.readFileBytesSync('/r/.git/index')).toEqual(before);
    expect(fs.readdirSync('/r/.git').some(({ name }) => name.startsWith('next-index-'))).toBe(
      false,
    );
    fs.rmSync(`/r/.git/hooks/${phase}`, {});
    const next = await shell.run('git commit -qam after');
    expect(next.exitCode, next.stderr).toBe(0);
    expect((await shell.run('git log --format=%s')).stdout).toBe('after\nbase\n');
  });
}

const temporary = (fs: MemoryFsSync, gitdir = '/r/.git') =>
  fs.readdirSync(gitdir).filter(({ name }) => name.startsWith('next-index-')).length;

for (const guarded of [false, true])
  it(`a cancelled commit frees the index while its hook goes on, guarded=${guarded} [fault: torn-state]`, async () => {
    const { shell, outer, fs, hook } = await setup(guarded ? (_, apply) => apply() : undefined);
    const ready = barrier();
    const resume = barrier();
    outer.registerCommand('deaf', async () => {
      ready.open();
      await resume.reached;
      return 0;
    });
    hook('deaf');
    fs.writeFileSync('/r/a', encode('three\n'));
    const stop = new AbortController();
    const cancelled = outer.run('git commit -qam cancelled', {
      signal: stop.signal,
      awaitAbortSettlement: true,
    });
    try {
      await ready.reached;
      expect((await shell.run('git add a')).exitCode).toBe(128);
      stop.abort();
      const add = await shell.run('git add a');
      expect([add.exitCode, add.stderr]).toEqual([0, '']);
    } finally {
      resume.open();
    }
    expect((await cancelled).exitCode).toBe(130);
    expect((await shell.run('git show :a; git log --format=%s')).stdout).toBe('three\nbase\n');
    expect(temporary(fs)).toBe(0);
  });

it('a temporary index that cannot be removed changes no result [fault: torn-state]', async () => {
  const { shell, outer, fs, hook } = await setup();
  const rm = fs.rmSync.bind(fs);
  fs.rmSync = (path, options) => {
    if (path.includes('/next-index-')) throw new Error('disk failed');
    return rm(path, options);
  };
  hook('echo refused; exit 3');
  const refused = await outer.run('git commit -qam next');
  expect([refused.exitCode, refused.stderr]).toEqual([1, 'refused\n']);
  hook('true');
  hook('echo after', 'post-commit');
  const made = await outer.run('git commit -qam next');
  expect([made.exitCode, made.stderr]).toEqual([0, 'after\n']);
  expect(temporary(fs)).toBe(2);
  expect((await shell.run('git log --format=%s; git status --short')).stdout).toBe('next\nbase\n');
});

it('a plain commit goes on when a commit -a began during its hook [fault: concurrent-same-key]', async () => {
  const { shell, outer, fs, hook } = await setup();
  const [plain, all, resume] = [barrier(), barrier(), barrier()];
  outer.registerCommand('checkpoint', async () => {
    plain.open();
    await all.reached;
    return 0;
  });
  shell.registerCommand('checkpoint', async () => {
    all.open();
    await resume.reached;
    return 0;
  });
  hook('checkpoint');
  const first = outer.run('git commit -qm first');
  await plain.reached;
  fs.writeFileSync('/r/a', encode('three\n'));
  const second = shell.run('git commit -qam second');
  expect(await first).toMatchObject({ exitCode: 0, stderr: '' });
  resume.open();
  const { exitCode, stderr } = await second;
  expect([exitCode, stderr]).toEqual([128, expect.stringContaining("cannot lock ref 'HEAD'")]);
  expect(temporary(fs)).toBe(0);
});

it('a link in place of the message file stops commit -a only where a hook reads it', async () => {
  const { outer, shell, fs, hook } = await setup();
  fs.rmSync('/r/.git/COMMIT_EDITMSG', { force: true });
  fs.symlinkSync('/r/other', '/r/.git/COMMIT_EDITMSG');
  const made = await outer.run('git commit -qam next');
  expect([made.exitCode, made.stderr]).toEqual([0, '']);
  hook('true', 'commit-msg');
  const refused = await outer.run('git commit -qam again --allow-empty');
  expect([refused.exitCode, refused.stderr]).toEqual([
    128,
    'Not implemented: git.commit.message-symlink\n',
  ]);
  expect((await shell.run('git log --format=%s; ls')).stdout).toBe('next\nbase\na\nd\n');
});

for (const guarded of [false, true])
  for (const at of ['/refs/heads/', '/index.rifty-'])
    it(`an add after a cancel at ${at} waits for the commit being written, guarded=${guarded} [fault: concurrent-same-key]`, async () => {
      const { shell, outer, fs, hook } = await setup(guarded ? (_, apply) => apply() : undefined);
      hook('true');
      fs.writeFileSync('/r/a', encode('three\n'));
      fs.writeFileSync('/r/n', encode('new\n'));
      const stop = new AbortController();
      let add: ReturnType<Shell['run']> | undefined;
      const write = fs.writeFileSync.bind(fs);
      fs.writeFileSync = (path, ...rest) => {
        if (!add && path.includes(at)) {
          stop.abort();
          add = shell.run('git add n');
        }
        return write(path, ...rest);
      };
      const cancelled = await outer.run('git commit -qam cancelled', {
        signal: stop.signal,
        awaitAbortSettlement: true,
      });
      expect([cancelled.exitCode, (await add)?.exitCode]).toEqual([130, 0]);
      expect(
        (await shell.run('git show HEAD:a; git show :a; git show :n; git status --short')).stdout,
      ).toBe('three\nthree\nnew\nA  n\n');
      expect(temporary(fs)).toBe(0);
    });

it('commit -a goes on when a hook leaves a link in place of .git', async () => {
  const { shell, outer, fs, hook } = await setup();
  outer.registerCommand('relink', async () => {
    fs.renameSync('/r/.git', '/r/store');
    fs.symlinkSync('store', '/r/.git');
    return 0;
  });
  hook('relink');
  const made = await outer.run('git commit -qam next');
  expect([made.exitCode, made.stderr]).toEqual([0, '']);
  expect((await shell.run('git log --format=%s')).stdout).toBe('next\nbase\n');
  expect(temporary(fs, '/r/store')).toBe(0);
});
