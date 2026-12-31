/**
 * Line ends of `git stash push`/`pop` and `git add` against host git 2.53: each setting × path
 * attribute × ending of the file × ending of its committed version, one file each. Without
 * `core.autocrlf`: `git-line-ends-off.test.ts`.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import { git } from '../src/commands/git.ts';
import { makeCtx } from './_ctx.ts';
import { pair } from './_git-config-pair.ts';

afterEach(() => resetSyncMirror());

const SETTINGS: Record<string, [string, string][]> = {
  'autocrlf=true': [['core.autocrlf', 'true']],
  'autocrlf=input': [['core.autocrlf', 'input']],
  'autocrlf=true, eol=lf': [
    ['core.autocrlf', 'true'],
    ['core.eol', 'lf'],
  ],
  'autocrlf=input, eol=crlf': [
    ['core.autocrlf', 'input'],
    ['core.eol', 'crlf'],
  ],
};
/** `crlf`: a committed CRLF version stays as it is. Else git reads it as changed or not by the clock (racy git). */
const ATTRIBUTES = [
  { line: '', crlf: true },
  { line: '-text', crlf: true },
  { line: 'text', crlf: false },
  { line: 'text=auto', crlf: true },
  { line: 'eol=lf', crlf: false },
  { line: 'eol=crlf', crlf: false },
  { line: 'text eol=crlf', crlf: false },
  { line: 'text=auto eol=crlf', crlf: true },
  { line: 'binary', crlf: true },
  { line: '-crlf', crlf: true },
  { line: 'crlf=input', crlf: false },
  { line: 'text !text', crlf: true },
  { line: 'binary text', crlf: false },
];
const ENDINGS = {
  lf: 'one\ntwo\n',
  crlf: 'one\r\ntwo\r\n',
  mixed: 'one\r\ntwo\n',
  cr: 'one\rtwo\n',
  nul: 'one\0\r\ntwo\n',
};

const files = ATTRIBUTES.flatMap(({ line, crlf }, a) =>
  Object.entries(crlf ? { lf: 'base\n', crlf: 'base\r\n' } : { lf: 'base\n' }).flatMap(
    ([base, before]) =>
      Object.entries(ENDINGS).map(([ending, after]) => ({
        name: `a${a}-${base}-${ending}`,
        line,
        before,
        after,
      })),
  ),
);
const attributes = ATTRIBUTES.map(({ line }, a) => (line ? `a${a}-* ${line}\n` : '')).join('');
const label = (name: string) => `${name} ${files.find((file) => file.name === name)?.line}`;

async function repository(setting: string) {
  const repo = await pair();
  // Committed as they are on both sides; the attributes come after.
  for (const { name, before } of files) repo.write(name, before);
  await repo.run('add', '.');
  await repo.run('commit', '-m', 'base');
  repo.write('.gitattributes', attributes);
  await repo.run('add', '.gitattributes');
  await repo.run('commit', '-m', 'attributes');
  for (const [key, value] of SETTINGS[setting] ?? []) await repo.run('config', key, value);
  for (const { name, after } of files) repo.write(name, after);
  return repo;
}

async function rifty(...args: string[]): Promise<void> {
  const result = makeCtx({ cwd: '/r' });
  expect(await git(args, result.ctx), `${args.join(' ')} ${result.err()}`).toBe(0);
}

it.each(Object.keys(SETTINGS))(
  'stash push and pop leave each file as git does, %s',
  async (setting) => {
    const { oracle, disk, cwd } = await repository(setting);
    for (const op of ['push', 'pop']) {
      const native = oracle('stash', op);
      expect(native.status, `${op} ${native.stderr}`).toBe(0);
      await rifty('stash', op);
    }
    const bytes = (read: (name: string) => Uint8Array) =>
      Object.fromEntries(
        files.map(({ name }) => [
          label(name),
          JSON.stringify(Buffer.from(read(name)).toString('latin1')),
        ]),
      );
    expect(bytes((name) => disk.readFileBytesSync(`/r/${name}`))).toEqual(
      bytes((name) => readFileSync(join(cwd, name))),
    );
  },
);

it.each(Object.keys(SETTINGS))('add puts the blob git puts in the index, %s', async (setting) => {
  const { oracle, disk, cwd } = await repository(setting);
  expect(oracle('add', '.').status).toBe(0);
  await rifty('add', '.');
  // rifty's index, listed by git.
  const index = join(cwd, '..', 'rifty-index');
  writeFileSync(index, disk.readFileBytesSync('/r/.git/index'));
  const listed = (env: Record<string, string>) =>
    spawnSync('git', ['ls-files', '-s'], {
      cwd,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, ...env },
    });
  const staged = (listing: string) =>
    Object.fromEntries(
      listing
        .trim()
        .split('\n')
        .map((entry) => entry.split('\t'))
        .map(([entry, name = '']) => [label(name), entry]),
    );
  expect(staged(listed({ GIT_INDEX_FILE: index }).stdout)).toEqual(
    staged(oracle('ls-files', '-s').stdout),
  );
});
