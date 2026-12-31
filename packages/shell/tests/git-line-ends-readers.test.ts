/**
 * After `add` or `stash` has converted line ends (`core.autocrlf` is on), the commands that read the
 * files say of them what host git 2.53 says, and `commit -a` stores the same blobs.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { makeGit } from '@riftydev/git';
import { resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it } from 'vitest';
import { gitFs } from '../src/commands/_sync-vfs.ts';
import { git } from '../src/commands/git.ts';
import { makeCtx } from './_ctx.ts';
import { pair } from './_git-config-pair.ts';

afterEach(() => resetSyncMirror());

const LF = 'one\ntwo\n';
const CRLF = 'one\r\ntwo\r\n';

async function repository(files: Record<string, string>, settings: Record<string, string> = {}) {
  const repo = await pair();
  const { cwd, disk, oracle, write, run } = repo;
  /** git looks into a file again that is as young as its index: these are old. */
  const old = (path: string) => {
    if (path.includes('/')) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      disk.mkdirSync(dirname(join('/r', path)), { recursive: true });
    }
    write(path, files[path] as string);
    utimesSync(join(cwd, path), 1e9, 1e9);
  };
  const { '.gitattributes': attributes, ...rest } = files;
  for (const path of Object.keys(rest)) old(path);
  await run('add', '.');
  await run('commit', '-m', 'base');
  if (attributes !== undefined) {
    old('.gitattributes');
    await run('add', '.gitattributes');
    await run('commit', '-m', 'attributes');
  }
  for (const [key, value] of Object.entries(settings)) await run('config', key, value);

  /** The command on both sides: the same exit code; what rifty and git print. */
  const both = async (...args: string[]) => {
    const native = oracle(...args);
    const { ctx, out, err } = makeCtx({ cwd: '/r' });
    const status = await git(args, ctx);
    expect({ status, err: status ? err() : '' }, args.join(' ')).toEqual({
      status: native.status,
      err: native.status ? native.stderr : '',
    });
    return { rifty: out(), native: native.stdout };
  };
  const same = async (...args: string[]) => {
    const { rifty, native } = await both(...args);
    // rifty's diff has the line with the ids of a new file only.
    const noIds = (text: string) => text.replace(/^index .*\n/gm, '');
    expect(noIds(rifty), args.join(' ')).toBe(noIds(native));
    return native;
  };
  const sameFile = (path: string) =>
    expect(Buffer.from(disk.readFileBytesSync(`/r/${path}`)).toString(), path).toBe(
      readFileSync(join(cwd, path), 'utf8'),
    );
  const sameIndex = () => {
    const index = join(cwd, '..', 'rifty-index');
    writeFileSync(index, disk.readFileBytesSync('/r/.git/index'));
    const listed = (env = {}) =>
      spawnSync('git', ['ls-files', '-s'], {
        cwd,
        encoding: 'utf8',
        env: { PATH: process.env.PATH, ...env },
      }).stdout;
    expect(listed({ GIT_INDEX_FILE: index })).toBe(listed());
  };
  /** The same bytes again: the index no longer knows the file by its stat. */
  const rewrite = (path: string) => {
    write(path, readFileSync(join(cwd, path)));
    disk.utimes(`/r/${path}`, 5_000_000, 5_000_000);
  };
  return { ...repo, both, same, sameFile, sameIndex, rewrite };
}

const READERS = [['status', '--porcelain'], ['diff'], ['diff', 'HEAD'], ['ls-files', '-m']];

const REPOSITORIES: [string, Record<string, string>, Record<string, string>][] = [
  ['core.autocrlf=true', {}, { 'core.autocrlf': 'true' }],
  ['core.autocrlf=input', {}, { 'core.autocrlf': 'input' }],
  [
    'core.autocrlf=input, *.bat text eol=crlf',
    { '.gitattributes': '* text=auto\n*.bat text eol=crlf\n' },
    { 'core.autocrlf': 'input' },
  ],
  [
    'core.autocrlf=true, eol=lf',
    { '.gitattributes': '* text=auto eol=lf\n' },
    { 'core.autocrlf': 'true' },
  ],
  ['core.autocrlf=true, -text', { '.gitattributes': '*.bat -text\n' }, { 'core.autocrlf': 'true' }],
];

describe.each(REPOSITORIES)('%s', (_, attributes, settings) => {
  const open = () => repository({ 'a.bat': LF, 'b.bat': LF, ...attributes }, settings);

  it.each([LF, CRLF])(
    'a stashed edit leaves a clean tree and comes back, from %j',
    async (text) => {
      const { write, both, same, sameFile, sameIndex, rewrite } = await open();
      write('a.bat', `${text}edit${text === LF ? '\n' : '\r\n'}`);
      await both('stash', 'push');
      sameFile('a.bat');
      for (const reader of READERS) await same(...reader);
      rewrite('a.bat');
      for (const reader of READERS) await same(...reader);
      await both('stash', 'pop');
      sameFile('a.bat');
      for (const reader of READERS) await same(...reader);
      await both('commit', '-am', 'edit');
      sameIndex();
      expect(await same('status', '--porcelain')).toBe('');
    },
  );

  it('a stashed file can be removed, switched over and merged', async () => {
    const { write, both, same, sameIndex } = await open();
    await both('switch', '-c', 'other');
    write('a.bat', 'other\n');
    await both('add', 'a.bat');
    await both('commit', '-m', 'other');
    await both('switch', 'main');
    for (const next of [
      ['switch', 'other'],
      ['switch', 'main'],
      ['merge', 'other'],
      ['rm', 'b.bat'],
    ]) {
      write('a.bat', `${LF}edit\n`);
      write('b.bat', `${LF}edit\n`);
      await both('stash', 'push');
      await both(...next);
      sameIndex();
      expect(await same('diff', '--stat')).toBe('');
    }
  });

  it('an added CRLF file is not changed, whatever its stat', async () => {
    const { write, both, same, sameIndex, rewrite } = await open();
    write('a.bat', `${CRLF}edit\r\n`);
    write('new.bat', CRLF);
    await both('add', '.');
    sameIndex();
    for (const reader of READERS) await same(...reader);
    rewrite('a.bat');
    rewrite('new.bat');
    for (const reader of READERS) await same(...reader);
    await both('commit', '-m', 'edit');
    expect(await same('status', '--porcelain')).toBe('');
    await both('switch', '-c', 'next');
    await both('switch', 'main');
    write('b.bat', `${CRLF}edit\r\n`);
    await both('commit', '-am', 'more');
    sameIndex();
    write('b.bat', `${CRLF}more\r\n`);
    await both('commit', '-m', 'by path', 'b.bat');
    sameIndex();
  });
});

it.each([
  ['add', '.'],
  ['commit', '-am', 'edit'],
])('a BOM stays and a binary file is taken as it is: %s', async (...args) => {
  const { write, both, sameIndex } = await repository(
    { bom: LF, nul: LF },
    { 'core.autocrlf': 'true' },
  );
  write('bom', `\ufeff${CRLF}`);
  write('nul', `x\0\r\n${CRLF}`);
  await both(...args);
  sameIndex();
});

it('an edit in line ends alone is staged under -text', async () => {
  const { write, both, same, sameIndex } = await repository(
    { 'a.txt': LF, 'b.txt': LF, '.gitattributes': '*.txt -text\n' },
    { 'core.autocrlf': 'true' },
  );
  write('a.txt', CRLF);
  write('b.txt', CRLF);
  await same('status', '--porcelain');
  await both('add', 'a.txt');
  sameIndex();
  await both('add', '-u');
  sameIndex();
});

describe.each<[string, Record<string, string>, Record<string, string>]>([
  ['core.autocrlf=true', {}, { 'core.autocrlf': 'true' }],
  ['core.autocrlf=input', {}, { 'core.autocrlf': 'input' }],
  ['true, eol=lf', { '.gitattributes': '* text=auto eol=lf\n' }, { 'core.autocrlf': 'true' }],
  ['input, eol=crlf', { '.gitattributes': '*.bat eol=crlf\n' }, { 'core.autocrlf': 'input' }],
])('an edit in line ends alone, %s', (_, attributes, settings) => {
  const MIXED = 'one\r\ntwo\n';
  /** `other` changes a.bat; on `main` it has LF; rifty has written it itself where `stashed`. */
  const open = async (stashed = false) => {
    const repo = await repository({ 'a.bat': LF, 'b.bat': LF, ...attributes }, settings);
    const { write, both, cwd, disk } = repo;
    await both('switch', '-c', 'other');
    write('a.bat', 'other\n');
    await both('commit', '-am', 'other');
    await both('switch', 'main');
    // git's checkout converts, rifty's does not yet: the same file on both sides, stat known.
    write('a.bat', LF);
    utimesSync(join(cwd, 'a.bat'), 1e9, 1e9);
    await both('add', 'a.bat');
    if (!stashed) return repo;
    write('a.bat', `${LF}stashed\n`);
    await both('stash', 'push');
    expect(Buffer.from(disk.readFileBytesSync('/r/a.bat'))).toEqual(
      readFileSync(join(cwd, 'a.bat')),
    );
    return repo;
  };

  it('is seen, and staged as nothing', async () => {
    const { write, both, same, sameIndex } = await open();
    write('a.bat', MIXED);
    for (const reader of READERS) await same(...reader);
    expect(await same('status', '--porcelain')).toBe(' M a.bat\n');
    await both('add', 'a.bat');
    sameIndex();
    for (const reader of READERS) await same(...reader);
    await both('switch', 'other');
  });

  it('is not removed, and goes with a stash', async () => {
    const { write, compare, both, same, sameFile, sameIndex } = await open();
    write('a.bat', MIXED);
    await compare(1, 'rm', 'a.bat');
    await both('stash', 'push');
    sameFile('a.bat');
    expect(await same('status', '--porcelain')).toBe('');
    await both('stash', 'pop');
    sameFile('a.bat');
    sameIndex();
  });

  it.each([
    ['switch', 'other'],
    ['merge', 'other'],
    ['stash', 'pop'],
  ])('is not overwritten where stash wrote the file: %s %s', async (...args) => {
    const { write, compare, sameFile } = await open(true);
    write('a.bat', MIXED);
    await compare(1, ...args);
    sameFile('a.bat');
  });

  it('is not overwritten by a revert', async () => {
    const { write, both, oracle, sameFile } = await open();
    write('a.bat', `${LF}three\n`);
    await both('commit', '-am', 'three');
    write('a.bat', `${MIXED}three\n`);
    expect(oracle('revert', '--no-edit', 'HEAD').status).toBe(128);
    // Refused in rifty's words: `git.revert.dirty-worktree`.
    const { ctx } = makeCtx({ cwd: '/r' });
    expect(await git(['revert', 'HEAD'], ctx)).not.toBe(0);
    sameFile('a.bat');
  });
});

describe.each<[string, Record<string, string>, Record<string, string>]>([
  ['core.autocrlf=true', {}, { 'core.autocrlf': 'true' }],
  ['input, eol=crlf', { '.gitattributes': '*.bat text eol=crlf\n' }, { 'core.autocrlf': 'input' }],
])('git apply, %s', (_, attributes, settings) => {
  const PATCH = '--- a/a.bat\n+++ b/a.bat\n@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n';

  it('takes a patch over the file stash wrote', async () => {
    const { write, both, same, sameFile } = await repository(
      { 'a.bat': LF, ...attributes },
      settings,
    );
    write('a.bat', `${LF}edit\n`);
    await both('stash', 'push');
    write('.git/p', PATCH);
    await both('apply', '.git/p');
    sameFile('a.bat');
    await same('diff');
  });

  it('adds a file, and leaves one the patch does not fit', async () => {
    const { write, both, compare, sameFile } = await repository(
      { 'a.bat': LF, ...attributes },
      settings,
    );
    write('.git/new', '--- /dev/null\n+++ b/new.bat\n@@ -0,0 +1,2 @@\n+one\n+two\n');
    await both('apply', '.git/new');
    sameFile('new.bat');
    write('a.bat', 'else\r\n');
    write('.git/p', PATCH);
    await compare(1, 'apply', '.git/p');
    sameFile('a.bat');
  });
});

it('a file a switch has just written with CRLF is not named as changed, and keeps its stat', async () => {
  const { write, run, both, same, disk, cwd } = await repository({ a: LF, z: 'z\n' });
  await both('switch', '-c', 'other');
  write('a', 'other\n');
  write('b', CRLF);
  await run('add', '.');
  await both('commit', '-m', 'other');
  await both('switch', 'main');
  await run('config', 'core.autocrlf', 'true');
  write('a', CRLF);
  await both('add', 'a');
  await same('switch', 'other');
  const index = join(cwd, '..', 'rifty-index');
  writeFileSync(index, disk.readFileBytesSync('/r/.git/index'));
  const { stdout } = spawnSync('git', ['ls-files', '--debug', 'b'], {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, GIT_INDEX_FILE: index },
  });
  expect(stdout).toMatch(/size: 10\b/);
});

it.each([
  ['core.autocrlf=input', {}, { 'core.autocrlf': 'input' }],
  ['true, eol=lf', { '.gitattributes': '* text=auto eol=lf\n' }, { 'core.autocrlf': 'true' }],
])('a CRLF file is clean after a reset to its blob, %s', async (_, attributes, settings) => {
  const { write, both, same } = await repository({ a: LF, ...attributes }, settings);
  write('a', 'other\n');
  await both('commit', '-am', 'other');
  write('a', CRLF);
  await both('reset', '--mixed', 'HEAD~1');
  expect(await same('status', '--porcelain')).toBe('');
});

it('an add that is refused stages none of its CRLF files', async () => {
  const { write, compare, both, disk, cwd, sameIndex } = await repository(
    { a: LF, 'b/f': LF },
    { 'core.autocrlf': 'true' },
  );
  symlinkSync('b', join(cwd, 'l'));
  disk.symlinkSync('b', '/r/l');
  write('a', `${CRLF}edit\r\n`);
  write('b/f', `${CRLF}edit\r\n`);
  const before = disk.readFileBytesSync('/r/.git/index').slice();
  await compare(128, 'add', 'a', 'b/f', 'l/f');
  expect(disk.readFileBytesSync('/r/.git/index')).toEqual(before);
  sameIndex();
  await both('add', 'a', 'b/f');
  sameIndex();
});

it('attributes deleted with the same add do not decide its files', async () => {
  const { write, disk, oracle, cwd, sameIndex } = await repository(
    { a: 'one\n', '.gitattributes': 'a -text\n' },
    { 'core.autocrlf': 'true' },
  );
  rmSync(join(cwd, '.gitattributes'));
  disk.rmSync('/r/.gitattributes', {});
  write('a', 'edit\r\n');
  expect(oracle('add', '-A').status).toBe(0);
  await makeGit({ fs: gitFs(makeCtx({ cwd: '/r' }).ctx), dir: '/r' }).add('.');
  sameIndex();
});

it('a hook that adds asks its own index', async () => {
  const { write, both, disk, cwd, oracle } = await repository(
    { a: CRLF },
    { 'core.autocrlf': 'true' },
  );
  const lent = `next-index-${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}.lock`;
  const before = disk.readFileBytesSync('/r/.git/index').slice();
  // LF in the index lent to the hook, CRLF in the other.
  write('a', LF);
  await both('add', 'a');
  disk.writeFileSync(`/r/.git/${lent}`, disk.readFileBytesSync('/r/.git/index'));
  disk.writeFileSync('/r/.git/index', before);
  write('a', `${CRLF}edit\r\n`);
  expect(oracle('add', 'a').status).toBe(0);
  const { ctx } = makeCtx({ cwd: '/r', env: { GIT_INDEX_FILE: `/r/.git/${lent}` } });
  await makeGit({ fs: gitFs(ctx), dir: '/r' }).add('a');
  const index = join(cwd, '..', 'lent-index');
  writeFileSync(index, disk.readFileBytesSync(`/r/.git/${lent}`));
  const listed = spawnSync('git', ['ls-files', '-s'], {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, GIT_INDEX_FILE: index },
  });
  expect(listed.stdout).toBe(oracle('ls-files', '-s').stdout);
});

it('a committed mix of line ends is stashed and comes back', async () => {
  const { write, both, sameFile } = await repository(
    { a: 'one\r\ntwo\n', '.gitattributes': 'a text eol=crlf\n' },
    { 'core.autocrlf': 'true' },
  );
  write('a', 'edit\n');
  await both('stash', 'push');
  sameFile('a');
  // git's own answer depends on the second the file was written in.
  const { ctx, err } = makeCtx({ cwd: '/r' });
  expect(await git(['stash', 'pop'], ctx), err()).toBe(0);
});

it('committed CRLF under a later text stays as it is until edited', async () => {
  const { write, both, same, sameIndex } = await repository(
    { a: CRLF, b: 'b\n', '.gitattributes': 'a text\n' },
    { 'core.autocrlf': 'true' },
  );
  await both('add', '-f', '.');
  sameIndex();
  write('b', 'edit\n');
  await both('commit', '-am', 'b');
  sameIndex();
  expect(await same('status', '--porcelain')).toBe('');
});

it('attributes that leave with the stash do not decide its files', async () => {
  const { write, both, run, sameFile } = await repository(
    { '.env': 'A=1\n', 'app.js': 'one\n' },
    { 'core.autocrlf': 'true' },
  );
  write('.gitattributes', '* -text\n');
  await run('add', '.gitattributes');
  write('.env', 'A=2\r\n');
  write('app.js', 'two\r\n');
  await both('stash', 'push');
  sameFile('.env');
  sameFile('app.js');
});
