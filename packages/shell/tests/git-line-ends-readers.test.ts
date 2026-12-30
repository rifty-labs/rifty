/**
 * After `add` or `stash` has converted line ends, the commands that read the files say of them what
 * host git 2.53 says, and `commit -a` stores the same blobs.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it } from 'vitest';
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
  [
    '* text=auto, *.bat text eol=crlf',
    { '.gitattributes': '* text=auto\n*.bat text eol=crlf\n' },
    {},
  ],
  ['* text=auto eol=lf', { '.gitattributes': '* text=auto eol=lf\n' }, {}],
  ['core.autocrlf=true', {}, { 'core.autocrlf': 'true' }],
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

it('an edit in line ends alone is not overwritten by a switch', async () => {
  const { write, both, compare, sameFile } = await repository({
    a: LF,
    '.gitattributes': '* text=auto eol=lf\n',
  });
  await both('switch', '-c', 'other');
  write('a', 'other\n');
  await both('commit', '-am', 'other');
  await both('switch', 'main');
  write('a', CRLF);
  await compare(1, 'switch', 'other');
  sameFile('a');
});

it('a committed mix of line ends is stashed and comes back', async () => {
  const { write, both, sameFile } = await repository({
    a: 'one\r\ntwo\n',
    '.gitattributes': 'a text eol=crlf\n',
  });
  write('a', 'edit\n');
  await both('stash', 'push');
  sameFile('a');
  // git's own answer depends on the second the file was written in.
  const { ctx, err } = makeCtx({ cwd: '/r' });
  expect(await git(['stash', 'pop'], ctx), err()).toBe(0);
});

it('committed CRLF under a later text stays as it is until edited', async () => {
  const { write, both, same, sameIndex } = await repository({
    a: CRLF,
    b: 'b\n',
    '.gitattributes': 'a text\n',
  });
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
