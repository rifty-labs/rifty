import { MemoryVfs } from '@riftydev/vfs';
import { createMemoryFs } from '@riftydev/vfs/internal';
import { describe, expect, it, vi } from 'vitest';
import { type ResolvedPackage, link, linkInstallTree } from './linker.ts';

const enc = new TextEncoder();

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

function pkg(
  name: string,
  files: Record<string, string>,
  installPath?: string,
  bin?: ResolvedPackage['bin'],
): ResolvedPackage {
  const fileBytes: Record<string, Uint8Array> = {};
  for (const [p, body] of Object.entries(files)) fileBytes[p] = enc.encode(body);
  return { name, version: '1.0.0', files: fileBytes, dependencies: {}, installPath, bin };
}

describe('linker — dir dedup + parallel writes (#7, perf-audit 2026-06-05)', () => {
  it('pre-creates distinct dirs once, not per-file (O(K) not O(M*D))', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });

    // A package whose files span several distinct parent dirs, with MANY files
    // sharing each dir — the regression-to-per-file-mkdir guard is that mkdir
    // count tracks distinct dirs, not file count.
    const libFiles: Record<string, string> = { 'package.json': '{}' };
    for (let i = 0; i < 10; i++) libFiles[`lib/m${i}.js`] = `// ${i}`;
    for (let i = 0; i < 10; i++) libFiles[`lib/sub/s${i}.js`] = `// sub ${i}`;
    libFiles['bin/cli.js'] = '#!/usr/bin/env node';

    const packages = [
      pkg('alpha', libFiles, 'node_modules/alpha'),
      // second package at a nested install path — adds its own distinct dirs
      pkg(
        'beta',
        { 'package.json': '{}', 'dist/index.js': 'x' },
        'node_modules/alpha/node_modules/beta',
      ),
    ];

    const spy = vi.spyOn(vfs, 'mkdir');
    await link(vfs, '/proj', packages);

    // 23 files in alpha across 4 distinct dirs (root, lib, lib/sub, bin);
    // beta across 2 distinct dirs (its root, dist). mkdir calls = the initial
    // node_modules mkdir (1) + the distinct dirs (4 + 2). It must NOT scale with
    // the ~25 total files.
    const dirMkdirCalls = spy.mock.calls.length;
    expect(dirMkdirCalls).toBe(1 + 4 + 2);
    // Hard upper-bound guard against any regression to per-file mkdir.
    const totalFiles = Object.keys(libFiles).length + 2;
    expect(dirMkdirCalls).toBeLessThan(totalFiles);

    spy.mockRestore();
  });

  it('lands every file with correct bytes across multiple nested dirs', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });

    const packages = [
      pkg(
        'm',
        {
          'package.json': '{"name":"m"}',
          'lib/a.js': 'AAA',
          'lib/sub/b.js': 'BBB',
          'bin/run': 'RUN',
        },
        'node_modules/m',
      ),
    ];

    await link(vfs, '/proj', packages);

    expect(await vfs.readFileText('/proj/node_modules/m/package.json')).toBe('{"name":"m"}');
    expect(await vfs.readFileText('/proj/node_modules/m/lib/a.js')).toBe('AAA');
    expect(await vfs.readFileText('/proj/node_modules/m/lib/sub/b.js')).toBe('BBB');
    expect(await vfs.readFileText('/proj/node_modules/m/bin/run')).toBe('RUN');
  });

  it('[fault: observable-order] settles every sibling write before surfacing the first error', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const secondStarted = deferred<void>();
    const releaseSecond = deferred<void>();
    const firstFailure = new Error('first write failed');
    const writeFile = vfs.writeFile.bind(vfs);
    vi.spyOn(vfs, 'writeFile').mockImplementation(async (path, data) => {
      if (path.endsWith('/a.js')) throw firstFailure;
      if (path.endsWith('/b.js')) {
        secondStarted.resolve();
        await releaseSecond.promise;
      }
      await writeFile(path, data);
    });

    let settled = false;
    const linking = link(vfs, '/proj', [
      pkg('writes', { 'a.js': 'A', 'b.js': 'B' }, 'node_modules/writes'),
    ]).finally(() => {
      settled = true;
    });
    void linking.catch(() => {});
    await secondStarted.promise;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(settled).toBe(false);

    releaseSecond.resolve();
    await expect(linking).rejects.toBe(firstFailure);
    expect(await vfs.readFileText('/proj/node_modules/writes/b.js')).toBe('B');
  });

  it('[fault: torn-state] gives an observed abort priority after sibling writes settle', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const secondStarted = deferred<void>();
    const releaseSecond = deferred<void>();
    const writeFailure = new Error('write failed during cancellation');
    const writeFile = vfs.writeFile.bind(vfs);
    vi.spyOn(vfs, 'writeFile').mockImplementation(async (path, data) => {
      if (path.endsWith('/a.js')) throw writeFailure;
      if (path.endsWith('/b.js')) {
        secondStarted.resolve();
        await releaseSecond.promise;
      }
      await writeFile(path, data);
    });
    const controller = new AbortController();
    const abortReason = new Error('cancel link');
    const checkpoint = (): void => {
      if (controller.signal.aborted) throw controller.signal.reason;
    };

    const linking = linkInstallTree(
      vfs,
      '/proj',
      [pkg('writes', { 'a.js': 'A', 'b.js': 'B' }, 'node_modules/writes')],
      checkpoint,
    );
    await secondStarted.promise;
    controller.abort(abortReason);
    releaseSecond.resolve();

    await expect(linking).rejects.toBe(abortReason);
  });
});

describe('linker — node_modules/.bin links', () => {
  it('leaves modes as npm does: package file modes carried, each linked bin 0o755', async () => {
    const { vfs, fsSync } = createMemoryFs();
    await vfs.mkdir('/proj', { recursive: true });
    const cli = pkg(
      'cli',
      { 'package.json': '{}', 'bin/cli.js': '#!/usr/bin/env node\n', 'run.sh': '', 'lib.js': '' },
      'node_modules/cli',
      { cli: 'bin/cli.js' },
    );
    await link(vfs, '/proj', [{ ...cli, modes: { 'run.sh': 0o744 } }]);

    const mode = (path: string) =>
      (fsSync.statSync(`/proj/node_modules/${path}`).mode ?? 0) & 0o777;
    // npm 11 / Node 24.16.0: bin-links chmods the target 0o755; untouched files stay 0o644.
    expect(mode('cli/bin/cli.js')).toBe(0o755);
    expect(fsSync.lstatSync('/proj/node_modules/.bin/cli').isSymbolicLink).toBe(true);
    expect(await vfs.readlink('/proj/node_modules/.bin/cli')).toBe('../cli/bin/cli.js');
    expect(mode('cli/run.sh')).toBe(0o744);
    expect(mode('cli/lib.js')).toBe(0o644);
    expect(mode('cli/package.json')).toBe(0o644);
  });

  // npm 11.21.3 / Node 24.16.0 leaves these bytes; a package's other files keep theirs.
  it('takes the CR off the #! line of a linked bin', async () => {
    const { vfs, fsSync } = createMemoryFs();
    await vfs.mkdir('/proj', { recursive: true });
    const crlf = '#!/usr/bin/env node\r\nrun("é");\r\n';
    const files = { 'cli.js': crlf, 'lib.js': crlf, 'plain.js': 'a\r\n' };
    await link(vfs, '/proj', [pkg('w', files, undefined, { w: 'cli.js', plain: 'plain.js' })]);
    const text = (name: string) => vfs.readFileText(`/proj/node_modules/w/${name}`);
    expect(await text('cli.js')).toBe('#!/usr/bin/env node\nrun("é");\r\n');
    expect(await text('lib.js')).toBe(crlf);
    expect(await text('plain.js')).toBe('a\r\n');
    expect((fsSync.statSync('/proj/node_modules/w/cli.js').mode ?? 0) & 0o777).toBe(0o755);
  });

  it('writes relative links so the real bin keeps relative resolution', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });

    await link(vfs, '/proj', [
      pkg(
        'vite',
        {
          'package.json': '{"name":"vite"}',
          'bin/vite.js': '#!/usr/bin/env node\nconsole.log("vite");\n',
        },
        'node_modules/vite',
        'bin/vite.js',
      ),
      pkg(
        'typescript',
        {
          'package.json': '{"name":"typescript"}',
          'bin/tsc': '#!/usr/bin/env node\nconsole.log("tsc");\n',
          'bin/tsserver': '#!/usr/bin/env node\nconsole.log("tsserver");\n',
        },
        'node_modules/typescript',
        { tsc: 'bin/tsc', tsserver: './bin/tsserver' },
      ),
      pkg(
        'nested-cli',
        {
          'package.json': '{"name":"nested-cli"}',
          'bin/nested': '#!/usr/bin/env node\nconsole.log("nested");\n',
        },
        'node_modules/vite/node_modules/nested-cli',
        { nested: 'bin/nested' },
      ),
    ]);

    expect(await vfs.readlink('/proj/node_modules/.bin/vite')).toBe('../vite/bin/vite.js');
    expect(await vfs.readlink('/proj/node_modules/.bin/tsc')).toBe('../typescript/bin/tsc');
    expect(await vfs.readlink('/proj/node_modules/.bin/tsserver')).toBe(
      '../typescript/bin/tsserver',
    );
    expect(await vfs.readlink('/proj/node_modules/vite/node_modules/.bin/nested')).toBe(
      '../nested-cli/bin/nested',
    );
  });

  it('a command whose file the tarball lacks is no command, as for npm', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });

    await link(vfs, '/proj', [
      pkg('liar', { 'package.json': '{"name":"liar"}' }, 'node_modules/liar', 'bin/ghost.js'),
    ]);
    expect(await vfs.readdir('/proj/node_modules/.bin')).toEqual([]);
  });

  // npm 11.21.3: `bin: { d: 'sub' }` over a directory installs, `.bin/d -> ../w/sub`.
  it('links a command whose target is a directory, as npm does', async () => {
    const { vfs } = createMemoryFs();
    await vfs.mkdir('/proj', { recursive: true });
    const files = { 'sub/x.js': '', 'cli.js': '' };
    await link(vfs, '/proj', [pkg('w', files, undefined, { d: 'sub', w: 'cli.js' })]);
    expect(await vfs.readlink('/proj/node_modules/.bin/d')).toBe('../w/sub');
    expect(await vfs.readlink('/proj/node_modules/.bin/w')).toBe('../w/cli.js');
  });

  it('[fault: torn-state] does not link a bin after cancellation while its target is made executable', async () => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/proj', { recursive: true });
    const chmodStarted = deferred<void>();
    const releaseChmod = deferred<void>();
    const chmod = vfs.chmod.bind(vfs);
    vi.spyOn(vfs, 'chmod').mockImplementation(async (path, mode) => {
      if (path.endsWith('/bin/cli.js')) {
        chmodStarted.resolve();
        await releaseChmod.promise;
      }
      return chmod(path, mode);
    });
    const controller = new AbortController();
    const abortReason = new Error('cancel bin link');
    const linking = linkInstallTree(
      vfs,
      '/proj',
      [
        pkg(
          'cli',
          {
            'package.json': '{"name":"cli"}',
            'bin/cli.js': '#!/usr/bin/env node\n',
          },
          'node_modules/cli',
          'bin/cli.js',
        ),
      ],
      () => {
        if (controller.signal.aborted) throw controller.signal.reason;
      },
    );

    await chmodStarted.promise;
    controller.abort(abortReason);
    releaseChmod.resolve();

    await expect(linking).rejects.toBe(abortReason);
    await expect(vfs.exists('/proj/node_modules/.bin/cli')).resolves.toBe(false);
  });
});
