import type { VfsMutationGuard, VfsMutationIntent } from '@riftydev/vfs';
import { asyncVfs, normalizePath, syncMirror } from '@riftydev/vfs';
import {
  MemoryFsSync,
  installMemoryFs,
  resetSyncMirror,
  setSyncMirror,
} from '@riftydev/vfs/internal';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';

const enc = new TextEncoder();
const dec = new TextDecoder();

type GuardedShellOptions = ConstructorParameters<typeof Shell>[0] & {
  readonly mutationGuard: VfsMutationGuard;
};

function guardedShell(
  mutationGuard: VfsMutationGuard,
  cwd = '/',
  env: Record<string, string> = {},
): Shell {
  return new Shell({ cwd, env, mutationGuard } as GuardedShellOptions);
}

function recordingGuard(batches: VfsMutationIntent[][]): VfsMutationGuard {
  return async (intents, apply) => {
    batches.push([...intents]);
    return await apply();
  };
}

beforeEach(() => resetSyncMirror());
afterEach(() => resetSyncMirror());

describe('Shell VFS mutation guard', () => {
  it('batches every touch operand once with exact package, tree, and unrelated paths', async () => {
    const fs = new MemoryFsSync();
    fs.mkdirSync('/project/node_modules', { recursive: true });
    fs.mkdirSync('/outside', { recursive: true });
    setSyncMirror(fs);
    const batches: VfsMutationIntent[][] = [];
    const shell = guardedShell(recordingGuard(batches));

    expect(
      (
        await shell.run(
          'touch /project/package.json /project/node_modules/pkg.json /outside/readme.md',
        )
      ).exitCode,
    ).toBe(0);
    expect(batches).toEqual([
      [
        { kind: 'write', path: '/project/package.json' },
        { kind: 'write', path: '/project/node_modules/pkg.json' },
        { kind: 'write', path: '/outside/readme.md' },
      ],
    ]);
  });

  it('describes mkdir, rm, cp, and mv as one exact batch per logical command', async () => {
    const fs = new MemoryFsSync();
    fs.mkdirSync('/project/node_modules/pkg', { recursive: true });
    fs.mkdirSync('/sources', { recursive: true });
    fs.mkdirSync('/outside', { recursive: true });
    fs.writeFileSync('/sources/index.js', enc.encode('source'));
    fs.writeFileSync('/project/package.json', enc.encode('{}'));
    fs.writeFileSync('/outside/readme.md', enc.encode('readme'));
    setSyncMirror(fs);
    const batches: VfsMutationIntent[][] = [];
    const shell = guardedShell(recordingGuard(batches));

    expect((await shell.run('mkdir /project/node_modules/new-pkg /outside/new-dir')).exitCode).toBe(
      0,
    );
    expect(batches.splice(0)).toEqual([
      [
        { kind: 'mkdir', path: '/project/node_modules/new-pkg' },
        { kind: 'mkdir', path: '/outside/new-dir' },
      ],
    ]);

    expect(
      (await shell.run('cp /sources/index.js /project/node_modules/pkg/index.js')).exitCode,
    ).toBe(0);
    expect(batches.splice(0)).toEqual([
      [
        {
          kind: 'copy',
          sourcePath: '/sources/index.js',
          targetPath: '/project/node_modules/pkg/index.js',
        },
      ],
    ]);

    expect((await shell.run('mv /project/package.json /outside/package.json')).exitCode).toBe(0);
    expect(batches.splice(0)).toEqual([
      [
        {
          kind: 'rename',
          sourcePath: '/project/package.json',
          targetPath: '/outside/package.json',
        },
      ],
    ]);

    expect((await shell.run('rm -r /project /outside/readme.md')).exitCode).toBe(0);
    expect(batches).toEqual([
      [
        { kind: 'rm', path: '/project' },
        { kind: 'rm', path: '/outside/readme.md' },
      ],
    ]);
  });

  it('reports utimes rather than write when touch updates an existing file', async () => {
    const fs = new MemoryFsSync();
    fs.mkdirSync('/project', { recursive: true });
    fs.writeFileSync('/project/package.json', enc.encode('{}'));
    setSyncMirror(fs);
    const batches: VfsMutationIntent[][] = [];
    const shell = guardedShell(recordingGuard(batches));

    expect((await shell.run('touch /project/package.json')).exitCode).toBe(0);
    expect(batches).toEqual([[{ kind: 'utimes', path: '/project/package.json' }]]);
  });

  it('rejects before apply without mutating any operand', async () => {
    const fs = new MemoryFsSync();
    fs.mkdirSync('/project', { recursive: true });
    fs.writeFileSync('/project/package.json', enc.encode('{}'));
    fs.writeFileSync('/project/keep.txt', enc.encode('keep'));
    setSyncMirror(fs);
    const guard: VfsMutationGuard = async () => {
      throw new Error('durable invalidation failed');
    };
    const shell = guardedShell(guard);

    const result = await shell.run('rm /project/package.json /project/keep.txt');
    expect(result).toMatchObject({ exitCode: 1 });
    expect(result.stderr).toContain('durable invalidation failed');
    expect(dec.decode(fs.readFileBytesSync('/project/package.json'))).toBe('{}');
    expect(dec.decode(fs.readFileBytesSync('/project/keep.txt'))).toBe('keep');
  });

  it('holds redirect truncation and append behind an exact write intent', async () => {
    const fs = new MemoryFsSync();
    fs.mkdirSync('/project', { recursive: true });
    fs.writeFileSync('/project/package.json', enc.encode('old'));
    setSyncMirror(fs);
    const batches: VfsMutationIntent[][] = [];
    let reject = true;
    const guard: VfsMutationGuard = async (intents, apply) => {
      batches.push([...intents]);
      if (reject) throw new Error('stamp revoke failed');
      return await apply();
    };
    const shell = guardedShell(guard);

    const refused = await shell.run('echo next > /project/package.json');
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain('stamp revoke failed');
    expect(dec.decode(fs.readFileBytesSync('/project/package.json'))).toBe('old');
    expect(batches.splice(0)).toEqual([[{ kind: 'write', path: '/project/package.json' }]]);

    reject = false;
    expect((await shell.run('printf +more >> /project/package.json')).exitCode).toBe(0);
    expect(dec.decode(fs.readFileBytesSync('/project/package.json'))).toBe('old+more');
    expect(batches).toEqual([[{ kind: 'write', path: '/project/package.json' }]]);
  });

  it('keeps two redirects to one file in write order behind a guard that answers in its turn', async () => {
    const fs = new MemoryFsSync();
    fs.writeFileSync('/a', enc.encode('A\n'));
    fs.writeFileSync('/b', enc.encode('B\n'));
    fs.writeFileSync('/log', new Uint8Array());
    setSyncMirror(fs);
    const shell = guardedShell((_intents, apply) => apply());
    await shell.run('cat a missing b >> log 2>> log');
    // bash: each write lands in the order the command made it.
    expect(dec.decode(fs.readFileBytesSync('/log'))).toBe(
      'A\ncat: missing: No such file or directory\nB\n',
    );
  });

  it('sends a redirect a guard writes to while another redirect is sent, before the next write', async () => {
    const fs = new MemoryFsSync();
    fs.writeFileSync('/a', enc.encode('A\n'));
    setSyncMirror(fs);
    let audit: { write(chunk: string): void } | null = null;
    // Answers in its turn; sending `f1` makes the auditor print, to its own redirect.
    const guard: VfsMutationGuard = (intents, apply) => {
      const result = apply();
      const [intent] = intents;
      if (intent !== undefined && 'path' in intent && intent.path === '/f1')
        audit?.write('logged\n');
      return result;
    };
    const auditor = guardedShell(guard);
    let stop!: () => void;
    const stopped = new Promise<void>((resolve) => {
      stop = resolve;
    });
    auditor.registerCommand('audit', async (_args, ctx) => {
      audit = ctx.stdout;
      await stopped;
      return 0;
    });
    const auditing = auditor.run('audit > audit.txt');
    while (audit === null) await new Promise((resolve) => setTimeout(resolve, 0));
    const producer = guardedShell(guard);
    expect((await producer.run('cat a missing > f1 2> f2')).exitCode).toBe(1);
    stop();
    expect((await auditing).exitCode).toBe(0);
    expect(dec.decode(fs.readFileBytesSync('/f1'))).toBe('A\n');
    expect(dec.decode(fs.readFileBytesSync('/f2'))).toBe(
      'cat: missing: No such file or directory\n',
    );
    // `> f1` opened, then its line sent: two mutations of it, each logged once.
    expect(dec.decode(fs.readFileBytesSync('/audit.txt'))).toBe('logged\nlogged\n');
  });

  it('snapshots a chunk before another redirect is sent, whatever the guard does to its buffer', async () => {
    const fs = new MemoryFsSync();
    setSyncMirror(fs);
    const buffer = new Uint8Array(1);
    // Answers in its turn; sending `out` reuses the producer's buffer.
    const guard: VfsMutationGuard = (intents, apply) => {
      const result = apply();
      const [intent] = intents;
      if (intent !== undefined && 'path' in intent && intent.path === '/out')
        buffer.set(enc.encode('L'));
      return result;
    };
    const shell = guardedShell(guard);
    shell.registerCommand('two', async (_args, ctx) => {
      buffer.set(enc.encode('A'));
      ctx.stdout.write(buffer);
      buffer.set(enc.encode('B'));
      ctx.stderr.write(buffer);
      return 0;
    });
    expect((await shell.run('two > out 2> err')).exitCode).toBe(0);
    expect(dec.decode(fs.readFileBytesSync('/out'))).toBe('A');
    expect(dec.decode(fs.readFileBytesSync('/err'))).toBe('B');
  });

  it('awaits FIFO guards so concurrent commands cannot overtake a held mutation', async () => {
    const fs = new MemoryFsSync();
    fs.mkdirSync('/project', { recursive: true });
    setSyncMirror(fs);
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const applied: string[] = [];
    let tail = Promise.resolve();
    let sequence = 0;
    const guard: VfsMutationGuard = (intents, apply) => {
      const slot = ++sequence;
      const run = tail.then(async () => {
        if (slot === 1) await firstGate;
        const result = await apply();
        applied.push('path' in intents[0]! ? intents[0]!.path : intents[0]!.targetPath);
        return result;
      });
      tail = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    };
    const shell = guardedShell(guard);

    const first = shell.run('touch /project/first');
    const second = shell.run('touch /project/second');
    await Promise.resolve();
    await Promise.resolve();
    expect(fs.existsSync('/project/first')).toBe(false);
    expect(fs.existsSync('/project/second')).toBe(false);

    releaseFirst();
    await expect(Promise.all([first, second])).resolves.toMatchObject([
      { exitCode: 0 },
      { exitCode: 0 },
    ]);
    expect(applied).toEqual(['/project/first', '/project/second']);
  });

  it('preserves the guard in the Shell clone used by background commands', async () => {
    const fs = new MemoryFsSync();
    fs.mkdirSync('/project', { recursive: true });
    setSyncMirror(fs);
    const batches: VfsMutationIntent[][] = [];
    const shell = guardedShell(recordingGuard(batches));

    expect((await shell.run('touch /project/background &')).exitCode).toBe(0);
    await shell.dispose();
    expect(batches).toEqual([[{ kind: 'write', path: '/project/background' }]]);
  });

  it.each([
    ['../a', '', '/repo/d/a'],
    ['../a', '.', '/repo/d/a'],
    ['../a', 'e', '/repo/d/e/a'],
    ['-f ../a', '../ld', '/repo/ld'],
    ['../a', '../ld/', '/repo/ld/a'],
    ['../ld/f', '../z', null],
    ['-n ../a', '../z', null],
    ['f', '', null],
  ])('a git move writes where its plan says: %s to "%s"', async (from, to, targetPath) => {
    installMemoryFs();
    const fs = syncMirror();
    fs.mkdirSync('/repo/d/e', { recursive: true });
    for (const file of ['/repo/a', '/repo/d/f', '/repo/d/e/g'])
      fs.writeFileSync(file, enc.encode(file));
    fs.symlinkSync('/repo/d/e', '/repo/ld');
    const batches: VfsMutationIntent[][] = [];
    const shell = guardedShell(recordingGuard(batches), '/repo');
    expect((await shell.run('git init; git add .; cd d')).exitCode).toBe(0);
    batches.length = 0;
    const { exitCode } = await shell.run(`git mv ${from} "${to}"`);
    const renames = batches.flat().filter(({ kind }) => kind === 'rename');
    if (targetPath === null) {
      expect(fs.existsSync('/repo/a') && fs.existsSync('/repo/d/f')).toBe(true);
      if (renames.length > 0) expect(exitCode).not.toBe(0);
    } else {
      expect([exitCode, renames]).toEqual([
        0,
        [{ kind: 'rename', sourcePath: '/repo/a', targetPath }],
      ]);
      expect(dec.decode(fs.readFileBytesSync(targetPath))).toBe('/repo/a');
    }
  });

  it('a git move of several plans each of them', async () => {
    installMemoryFs();
    const fs = syncMirror();
    fs.mkdirSync('/repo/d/e', { recursive: true });
    for (const file of ['/repo/a', '/repo/d/e/g']) fs.writeFileSync(file, enc.encode(file));
    const batches: VfsMutationIntent[][] = [];
    const shell = guardedShell(recordingGuard(batches), '/repo');
    expect((await shell.run('git init; git add .; mkdir k')).exitCode).toBe(0);
    batches.length = 0;
    expect((await shell.run('git mv a d k')).exitCode).toBe(0);
    expect(batches.flat().filter(({ kind }) => kind === 'rename')).toEqual([
      { kind: 'rename', sourcePath: '/repo/a', targetPath: '/repo/k/a' },
      { kind: 'rename', sourcePath: '/repo/d', targetPath: '/repo/k/d' },
    ]);
    batches.length = 0;
    expect((await shell.run('git mv k/a k/d nowhere')).exitCode).toBe(128);
    expect(batches.flat().filter(({ kind }) => kind === 'rename')).toEqual([]);
  });

  it('guards git worktree moves once with the semantic rename paths', async () => {
    installMemoryFs();
    const vfs = asyncVfs();
    if (!vfs) throw new Error('no async VFS');
    await vfs.mkdir('/repo', { recursive: true });
    await vfs.writeFile('/repo/package.json', '{}');
    const batches: VfsMutationIntent[][] = [];
    const shell = guardedShell(recordingGuard(batches), '/repo');
    expect((await shell.run('git init')).exitCode).toBe(0);
    expect((await shell.run('git add package.json')).exitCode).toBe(0);
    batches.length = 0;

    expect((await shell.run('git mv package.json package.next.json')).exitCode).toBe(0);
    expect(batches).toEqual([
      [
        { kind: 'write', path: '/repo/.git' },
        {
          kind: 'rename',
          sourcePath: '/repo/package.json',
          targetPath: '/repo/package.next.json',
        },
      ],
    ]);
    expect(await vfs.exists('/repo/package.json')).toBe(false);
    expect(await vfs.exists('/repo/package.next.json')).toBe(true);
  });

  it('guards git restore with the exact mapped replacement path', async () => {
    installMemoryFs();
    const vfs = asyncVfs();
    if (!vfs) throw new Error('no async VFS');
    await vfs.mkdir('/repo/src', { recursive: true });
    await vfs.writeFile('/repo/src/a.ts', 'export const value = 1;\n');
    const setup = new Shell({ cwd: '/repo', env: GIT_ENV });
    expect((await setup.run('git init')).exitCode).toBe(0);
    expect((await setup.run('git add src/a.ts')).exitCode).toBe(0);
    expect((await setup.run('git commit -m initial')).exitCode).toBe(0);

    const batches: VfsMutationIntent[][] = [];
    const reject: VfsMutationGuard = async (intents) => {
      batches.push([...intents]);
      throw new Error('guarded for classification');
    };

    const result = await guardedShell(reject, '/repo', GIT_ENV).run('git restore src/a.ts');

    expect(result.exitCode).toBe(1);
    expect(batches).toEqual([
      [
        { kind: 'write', path: '/repo/.git' },
        { kind: 'replace-contents', path: '/repo' },
        { kind: 'replace', path: '/repo/src/a.ts' },
      ],
    ]);
  });

  it('guards checkout-path from a nested cwd with the exact mapped replacement path', async () => {
    installMemoryFs();
    const vfs = asyncVfs();
    if (!vfs) throw new Error('no async VFS');
    await vfs.mkdir('/repo/src', { recursive: true });
    await vfs.writeFile('/repo/src/a.ts', 'export const value = 1;\n');
    const setup = new Shell({ cwd: '/repo', env: GIT_ENV });
    expect((await setup.run('git init')).exitCode).toBe(0);
    expect((await setup.run('git add src/a.ts')).exitCode).toBe(0);
    expect((await setup.run('git commit -m initial')).exitCode).toBe(0);

    const batches: VfsMutationIntent[][] = [];
    const reject: VfsMutationGuard = async (intents) => {
      batches.push([...intents]);
      throw new Error('guarded for classification');
    };

    const result = await guardedShell(reject, '/repo/src', GIT_ENV).run('git checkout -- a.ts');

    expect(result.exitCode).toBe(1);
    expect(batches).toEqual([
      [
        { kind: 'write', path: '/repo/.git' },
        { kind: 'replace-contents', path: '/repo' },
        { kind: 'replace', path: '/repo/src/a.ts' },
      ],
    ]);
  });

  it.each(['git checkout feature', 'git switch feature', 'git reset --hard'])(
    'guards repo-wide %s with ordinary metadata plus a replacement candidate',
    async (command) => {
      installMemoryFs();
      const vfs = asyncVfs();
      if (!vfs) throw new Error('no async VFS');
      await vfs.mkdir('/repo', { recursive: true });
      await vfs.writeFile('/repo/a.ts', 'main\n');
      const setup = new Shell({ cwd: '/repo', env: GIT_ENV });
      expect((await setup.run('git init')).exitCode).toBe(0);
      expect((await setup.run('git add a.ts')).exitCode).toBe(0);
      expect((await setup.run('git commit -m main')).exitCode).toBe(0);
      expect((await setup.run('git checkout -b feature')).exitCode).toBe(0);
      expect((await setup.run('git checkout main')).exitCode).toBe(0);

      const batches: VfsMutationIntent[][] = [];
      const reject: VfsMutationGuard = async (intents) => {
        batches.push([...intents]);
        throw new Error('guarded for classification');
      };

      expect((await guardedShell(reject, '/repo', GIT_ENV).run(command)).exitCode).toBe(1);
      expect(batches).toEqual([
        [
          { kind: 'write', path: '/repo/.git' },
          { kind: 'replace-contents', path: '/repo' },
        ],
      ]);
    },
  );

  it('aborts when checkout path-vs-ref meaning changes while its mutation plan waits', async () => {
    installMemoryFs();
    const vfs = asyncVfs();
    if (!vfs) throw new Error('no async VFS');
    await vfs.mkdir('/repo', { recursive: true });
    await vfs.writeFile('/repo/feature', 'tracked path\n');
    const setup = new Shell({ cwd: '/repo', env: GIT_ENV });
    expect((await setup.run('git init')).exitCode).toBe(0);
    expect((await setup.run('git add feature')).exitCode).toBe(0);
    expect((await setup.run('git commit -m initial')).exitCode).toBe(0);

    let entered!: () => void;
    const guardEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const parked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const batches: VfsMutationIntent[][] = [];
    const guard: VfsMutationGuard = async (intents, apply) => {
      batches.push([...intents]);
      entered();
      await parked;
      return await apply();
    };
    const pending = guardedShell(guard, '/repo', GIT_ENV).run('git checkout feature');
    await guardEntered;

    expect((await setup.run('git checkout -b feature')).exitCode).toBe(0);
    expect((await setup.run('git checkout main')).exitCode).toBe(0);
    release();

    const result = await pending;
    expect(result.exitCode).toBe(128);
    expect(result.stderr).toContain('mutation plan changed while waiting for mutation guard');
    expect(batches).toEqual([
      [
        { kind: 'write', path: '/repo/.git' },
        { kind: 'replace-contents', path: '/repo' },
        { kind: 'replace', path: '/repo/feature' },
      ],
    ]);
  });

  it('keeps a prepared checkout miss non-mutating if the name becomes a branch before dispatch', async () => {
    installMemoryFs();
    const vfs = asyncVfs();
    if (!vfs) throw new Error('no async VFS');
    await vfs.mkdir('/repo', { recursive: true });
    await vfs.writeFile('/repo/a.ts', 'main\n');
    const setup = new Shell({ cwd: '/repo', env: GIT_ENV });
    expect((await setup.run('git init')).exitCode).toBe(0);
    expect((await setup.run('git add a.ts')).exitCode).toBe(0);
    expect((await setup.run('git commit -m main')).exitCode).toBe(0);
    const mainOid = await vfs.readFile('/repo/.git/refs/heads/main');

    const originalExists = vfs.exists.bind(vfs);
    let rootDiscoveries = 0;
    vfs.exists = async (path) => {
      if (normalizePath(path) === '/repo/.git/HEAD' && ++rootDiscoveries === 2) {
        await vfs.writeFile('/repo/.git/refs/heads/feature', mainOid);
      }
      return await originalExists(path);
    };
    const batches: VfsMutationIntent[][] = [];
    const result = await (async () => {
      try {
        return await guardedShell(recordingGuard(batches), '/repo', GIT_ENV).run(
          'git checkout feature',
        );
      } finally {
        vfs.exists = originalExists;
      }
    })();

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("pathspec 'feature' did not match");
    expect(batches).toEqual([]);
    expect(await vfs.readFileText('/repo/.git/HEAD')).toBe('ref: refs/heads/main\n');
  });

  it('renders corrupt checkout planning state as fatal with and without a mutation guard', async () => {
    installMemoryFs();
    const vfs = asyncVfs();
    if (!vfs) throw new Error('no async VFS');
    await vfs.mkdir('/repo', { recursive: true });
    await vfs.writeFile('/repo/a.ts', 'main\n');
    const setup = new Shell({ cwd: '/repo', env: GIT_ENV });
    expect((await setup.run('git init')).exitCode).toBe(0);
    expect((await setup.run('git add a.ts')).exitCode).toBe(0);
    expect((await setup.run('git commit -m main')).exitCode).toBe(0);
    await vfs.writeFile('/repo/.git/index', new Uint8Array([0xde, 0xad, 0xbe, 0xef]));

    const direct = await setup.run('git checkout missing');
    expect(direct.exitCode).toBe(128);
    expect(direct.stderr).toMatch(/^fatal: /);

    const batches: VfsMutationIntent[][] = [];
    const guarded = await guardedShell(recordingGuard(batches), '/repo', GIT_ENV).run(
      'git checkout missing',
    );
    expect(guarded.exitCode).toBe(128);
    expect(guarded.stderr).toMatch(/^fatal: /);
    expect(batches).toEqual([]);
  });

  it('git init of a directory writes its .git and leaves the project in it alone', async () => {
    installMemoryFs();
    const vfs = asyncVfs();
    if (!vfs) throw new Error('no async VFS');
    await vfs.mkdir('/w/p/src', { recursive: true });
    await vfs.writeFile('/w/p/package.json', '{}');
    const batches: VfsMutationIntent[][] = [];
    const shell = guardedShell(recordingGuard(batches), '/w');
    for (const line of ['git init p', 'git init /w/p', 'cd p/src; git init ..'])
      expect((await shell.run(line)).exitCode, line).toBe(0);
    expect(batches).toEqual(Array(3).fill([{ kind: 'write', path: '/w/p/.git' }]));
    expect((await shell.run('git init new/one')).exitCode).toBe(0);
    expect(await vfs.exists('/w/p/src/new/one/.git/HEAD')).toBe(true);
  });

  it('guards nested-repo metadata writers narrowly while leaving reads unguarded', async () => {
    installMemoryFs();
    const vfs = asyncVfs();
    if (!vfs) throw new Error('no async VFS');
    await vfs.mkdir('/project/node_modules/pkg', { recursive: true });
    await vfs.writeFile('/project/node_modules/pkg/index.js', 'module.exports = 1;\n');
    const batches: VfsMutationIntent[][] = [];
    const shell = guardedShell(recordingGuard(batches), '/project/node_modules/pkg');

    expect((await shell.run('git init')).exitCode).toBe(0);
    expect(batches.splice(0)).toEqual([
      [{ kind: 'write', path: '/project/node_modules/pkg/.git' }],
    ]);

    expect((await shell.run('git add index.js')).exitCode).toBe(0);
    expect(batches.splice(0)).toEqual([
      [{ kind: 'write', path: '/project/node_modules/pkg/.git' }],
    ]);

    expect((await shell.run('git config user.name rifty')).exitCode).toBe(0);
    expect(batches.splice(0)).toEqual([
      [{ kind: 'write', path: '/project/node_modules/pkg/.git/config' }],
    ]);

    expect((await shell.run('git status --porcelain')).exitCode).toBe(0);
    expect((await shell.run('git config user.name')).stdout).toBe('rifty\n');
    expect(batches).toEqual([]);
  });

  it('names physical paths for git config and mv in a repository opened through a link', async () => {
    const fs = new MemoryFsSync();
    fs.mkdirSync('/repo', { recursive: true });
    fs.writeFileSync('/repo/a.txt', enc.encode('a'));
    fs.symlinkSync('/repo', '/alias');
    const plain = new Shell({ cwd: '/repo', fileSystem: fs });
    expect((await plain.run('git init')).exitCode).toBe(0);
    expect((await plain.run('git add a.txt')).exitCode).toBe(0);
    const batches: VfsMutationIntent[][] = [];
    const shell = new Shell({
      cwd: '/alias',
      fileSystem: fs,
      mutationGuard: recordingGuard(batches),
    } as GuardedShellOptions);
    expect((await shell.run('git config user.name rifty')).exitCode).toBe(0);
    expect((await shell.run('git mv a.txt b.txt')).exitCode).toBe(0);
    expect(batches).toEqual([
      [{ kind: 'write', path: '/repo/.git/config' }],
      [
        { kind: 'write', path: '/repo/.git' },
        { kind: 'rename', sourcePath: '/repo/a.txt', targetPath: '/repo/b.txt' },
      ],
    ]);
  });

  it('guards every supported git index/ref writer and excludes read-only porcelain', async () => {
    installMemoryFs();
    const vfs = asyncVfs();
    if (!vfs) throw new Error('no async VFS');
    await vfs.mkdir('/repo', { recursive: true });
    await vfs.writeFile('/repo/package.json', '{}\n');
    const setup = new Shell({ cwd: '/repo', env: GIT_ENV });
    expect((await setup.run('git init')).exitCode).toBe(0);
    expect((await setup.run('git add package.json')).exitCode).toBe(0);
    expect((await setup.run('git commit -m initial')).exitCode).toBe(0);

    const batches: VfsMutationIntent[][] = [];
    const reject: VfsMutationGuard = async (intents) => {
      batches.push([...intents]);
      throw new Error('guarded for classification');
    };
    const shell = guardedShell(reject, '/repo', GIT_ENV);
    const metadata = [[{ kind: 'write', path: '/repo/.git' }]] as VfsMutationIntent[][];
    const config = [[{ kind: 'write', path: '/repo/.git/config' }]] as VfsMutationIntent[][];

    for (const command of [
      'git add package.json',
      'git commit -m next',
      'git tag v1',
      'git branch -u main two',
      'git branch --track new main',
      'git remote add origin https://example.invalid/repo.git',
      'git fetch',
      'git push',
      'git reset --mixed',
      'git restore --staged package.json',
      'git rm --cached package.json',
      'git stash drop',
      'git stash clear',
      'git stash create',
    ]) {
      batches.length = 0;
      expect((await shell.run(command)).exitCode, command).toBe(1);
      expect(batches, command).toEqual(metadata);
    }

    batches.length = 0;
    for (const command of [
      'git config user.email rifty@example.test',
      'git config --local user.name Jo',
      'git config --local --add user.name Bo',
    ]) {
      expect((await shell.run(command)).exitCode, command).toBe(1);
      expect(batches.splice(0), command).toEqual(config);
    }

    batches.length = 0;
    for (const command of [
      'git status --porcelain',
      'git log --oneline',
      'git diff',
      'git show HEAD',
      'git branch',
      'git branch --contains main --format=x',
      'git tag',
      'git remote',
      'git config user.name',
      'git config --local --list',
      'git config --get-all user.name',
      'git stash list',
      'git tag --list',
      'git tag -a missing-message',
      'git tag -d',
    ]) {
      await shell.run(command);
    }
    expect(batches).toEqual([]);
  });

  it('guards the complete supported git worktree-writer set at one command boundary', async () => {
    installMemoryFs();
    const vfs = asyncVfs();
    if (!vfs) throw new Error('no async VFS');
    await vfs.mkdir('/repo', { recursive: true });
    await vfs.writeFile('/repo/package.json', '{}\n');
    const setup = new Shell({ cwd: '/repo', env: GIT_ENV });
    expect((await setup.run('git init')).exitCode).toBe(0);
    expect((await setup.run('git add package.json')).exitCode).toBe(0);
    expect((await setup.run('git commit -m initial')).exitCode).toBe(0);
    expect((await setup.run('git checkout -b feature')).exitCode).toBe(0);
    expect((await setup.run('git checkout main')).exitCode).toBe(0);

    const batches: VfsMutationIntent[][] = [];
    const reject: VfsMutationGuard = async (intents) => {
      batches.push([...intents]);
      throw new Error('guarded for classification');
    };
    const shell = guardedShell(reject, '/repo', GIT_ENV);
    const repoReplacement: VfsMutationIntent[][] = [
      [
        { kind: 'write', path: '/repo/.git' },
        { kind: 'replace-contents', path: '/repo' },
      ],
    ];
    for (const [command, expected] of [
      ['git checkout feature', repoReplacement],
      ['git switch feature', repoReplacement],
      [
        'git restore package.json',
        [
          [
            { kind: 'write', path: '/repo/.git' },
            { kind: 'replace-contents', path: '/repo' },
            { kind: 'replace', path: '/repo/package.json' },
          ],
        ],
      ],
      ['git reset --hard', repoReplacement],
      ['git merge feature', repoReplacement],
      ['git cherry-pick HEAD', repoReplacement],
      ['git revert HEAD', repoReplacement],
      ['git apply change.patch', repoReplacement],
      ['git stash push', repoReplacement],
      ['git stash save work', repoReplacement],
      ['git stash pop', repoReplacement],
      ['git stash apply', repoReplacement],
      [
        'git pull origin main',
        [
          [
            { kind: 'write', path: '/repo/.git' },
            {
              kind: 'replace-contents',
              path: '/repo',
              prepare: [
                '.git/objects',
                '.git/refs',
                '.git/packed-refs',
                '.git/shallow',
                '.git/FETCH_HEAD',
              ],
            },
          ],
        ],
      ],
    ] as const) {
      batches.length = 0;
      expect((await shell.run(command)).exitCode, command).toBe(1);
      expect(batches, command).toEqual(expected);
    }

    batches.length = 0;
    expect((await shell.run('git rm package.json')).exitCode).toBe(1);
    expect(batches).toEqual([
      [
        { kind: 'write', path: '/repo/.git' },
        { kind: 'replace-contents', path: '/repo' },
        { kind: 'rm', path: '/repo/package.json' },
      ],
    ]);
  });

  it('holds a root-changing git checkout behind one guard and rejects before bytes change', async () => {
    installMemoryFs();
    const vfs = asyncVfs();
    if (!vfs) throw new Error('no async VFS');
    await vfs.mkdir('/repo', { recursive: true });
    await vfs.writeFile('/repo/package.json', '{"branch":"main"}\n');
    const setup = new Shell({ cwd: '/repo', env: GIT_ENV });
    expect((await setup.run('git init')).exitCode).toBe(0);
    expect((await setup.run('git add package.json')).exitCode).toBe(0);
    expect((await setup.run('git commit -m main')).exitCode).toBe(0);
    expect((await setup.run('git checkout -b feature')).exitCode).toBe(0);
    await vfs.writeFile('/repo/package.json', '{"branch":"feature"}\n');
    expect((await setup.run('git add package.json')).exitCode).toBe(0);
    expect((await setup.run('git commit -m feature')).exitCode).toBe(0);
    expect((await setup.run('git checkout main')).exitCode).toBe(0);

    const rejected: VfsMutationIntent[][] = [];
    const reject: VfsMutationGuard = async (intents) => {
      rejected.push([...intents]);
      throw new Error('stamp revoke failed');
    };
    const refused = await guardedShell(reject, '/repo', GIT_ENV).run('git checkout feature');
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain('stamp revoke failed');
    expect(dec.decode(await vfs.readFile('/repo/package.json'))).toBe('{"branch":"main"}\n');
    expect(rejected).toEqual([
      [
        { kind: 'write', path: '/repo/.git' },
        { kind: 'replace-contents', path: '/repo' },
      ],
    ]);

    const applied: VfsMutationIntent[][] = [];
    const switched = await guardedShell(recordingGuard(applied), '/repo', GIT_ENV).run(
      'git checkout feature',
    );
    expect(switched.exitCode).toBe(0);
    expect(dec.decode(await vfs.readFile('/repo/package.json'))).toBe('{"branch":"feature"}\n');
    expect(applied).toEqual([
      [
        { kind: 'write', path: '/repo/.git' },
        { kind: 'replace-contents', path: '/repo' },
      ],
    ]);
  });

  it('aborts when a nearer repository becomes governing while a git mutation is parked', async () => {
    installMemoryFs();
    const vfs = asyncVfs();
    if (!vfs) throw new Error('no async VFS');
    await vfs.mkdir('/outer/work', { recursive: true });
    const setup = new Shell({ cwd: '/outer', env: GIT_ENV });
    expect((await setup.run('git init')).exitCode).toBe(0);

    let entered!: () => void;
    const guardEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const parked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const batches: VfsMutationIntent[][] = [];
    const guard: VfsMutationGuard = async (intents, apply) => {
      batches.push([...intents]);
      entered();
      await parked;
      return await apply();
    };
    const pending = guardedShell(guard, '/outer/work').run('git config user.name changed');
    await guardEntered;
    expect((await new Shell({ cwd: '/outer/work' }).run('git init')).exitCode).toBe(0);
    release();

    const result = await pending;
    expect(result.exitCode).toBe(128);
    expect(result.stderr).toContain('repository root changed');
    expect(batches).toEqual([[{ kind: 'write', path: '/outer/.git/config' }]]);
    expect((await new Shell({ cwd: '/outer' }).run('git config user.name')).exitCode).toBe(1);
    expect((await new Shell({ cwd: '/outer/work' }).run('git config user.name')).exitCode).toBe(1);
  });

  it('parks a repo mutation planned without a repo and refuses a newly governing repo', async () => {
    installMemoryFs();
    const vfs = asyncVfs();
    if (!vfs) throw new Error('no async VFS');
    await vfs.mkdir('/workspace', { recursive: true });

    let entered!: () => void;
    const guardEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const parked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const batches: VfsMutationIntent[][] = [];
    const guard: VfsMutationGuard = async (intents, apply) => {
      batches.push([...intents]);
      entered();
      await parked;
      return await apply();
    };
    const pending = guardedShell(guard, '/workspace').run('git config user.name changed');
    const outcome = await Promise.race([
      guardEntered.then(() => 'entered' as const),
      pending.then(() => 'settled' as const),
    ]);
    expect(outcome).toBe('entered');
    if (outcome !== 'entered') return;

    expect((await new Shell({ cwd: '/workspace' }).run('git init')).exitCode).toBe(0);
    release();
    const result = await pending;
    expect(result.exitCode).toBe(128);
    expect(result.stderr).toContain('repository root changed');
    expect(batches).toEqual([[{ kind: 'write', path: '/workspace' }]]);
    expect((await new Shell({ cwd: '/workspace' }).run('git config user.name')).exitCode).toBe(1);
  });

  it('publishes a validated clone destination and rejects before creating it', async () => {
    installMemoryFs();
    const vfs = asyncVfs();
    if (!vfs) throw new Error('no async VFS');
    await vfs.mkdir('/workspace', { recursive: true });
    const batches: VfsMutationIntent[][] = [];
    const reject: VfsMutationGuard = async (intents) => {
      batches.push([...intents]);
      throw new Error('stamp revoke failed');
    };
    const shell = guardedShell(reject, '/workspace');

    expect((await shell.run('git clone https://example.test/repo.git /project')).exitCode).toBe(1);
    expect(batches).toEqual([[{ kind: 'write', path: '/project' }]]);
    expect(await vfs.exists('/project')).toBe(false);

    batches.length = 0;
    expect((await shell.run('git clone ssh://example.test/repo.git /project')).exitCode).toBe(128);
    expect(batches).toEqual([]);

    await vfs.mkdir('/project', { recursive: true });
    await vfs.writeFile('/project/package.json', '{}');
    expect((await shell.run('git clone https://example.test/repo.git /project')).exitCode).toBe(
      128,
    );
    expect(batches).toEqual([]);
    expect(dec.decode(await vfs.readFile('/project/package.json'))).toBe('{}');
  });
});

const GIT_ENV: Record<string, string> = {
  GIT_AUTHOR_NAME: 'rifty',
  GIT_AUTHOR_EMAIL: 'rifty@localhost',
  GIT_AUTHOR_DATE: '1600000000',
  GIT_COMMITTER_NAME: 'rifty',
  GIT_COMMITTER_EMAIL: 'rifty@localhost',
  GIT_COMMITTER_DATE: '1600000000',
};
