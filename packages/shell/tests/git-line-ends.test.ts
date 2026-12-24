/** `core.autocrlf` beside the host's git: what stands on disk after each command, and in the index. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import { git } from '../src/commands/git.ts';
import { makeCtx } from './_ctx.ts';
import { pair } from './_git-pair.ts';

afterEach(() => resetSyncMirror());

const CONTENTS = {
  lf: 'a\nb\n',
  crlf: 'a\r\nb\r\n',
  mixed: 'a\r\nb\n',
  cr: 'a\rb\r\n',
  nul: 'x\0y\r\n\n',
  odd: '\x01\x02\r\n\n',
  text: `${'a'.repeat(128)}\x01\r\n\n`,
  controls: '\b\t\f\x1b\r\n\n',
  eof: 'a\r\n\x1a',
  utf: 'é\r\n',
  latin: Buffer.from('e9 0d 0a'.replaceAll(' ', ''), 'hex'),
  none: 'a',
};

it.each(['true', 'input', 'false', 'TRUE', '1'])('core.autocrlf = %s', async (value) => {
  const { config, run, seed, disk, cwd, oracle } = await pair();
  await seed();
  // The host warns of each conversion; rifty does not.
  config(`[core] # mine\n\tautocrlf = ${value}\n\tsafecrlf = false\n`);
  const names = Object.keys(CONTENTS);
  const write = (name: string, bytes: string | Uint8Array) => {
    writeFileSync(join(cwd, name), bytes);
    disk.writeFileSync(`/r/${name}`, Buffer.from(bytes));
  };
  const same = (after: string, files = ['first', ...names]) => {
    const hex = (read: (name: string) => Uint8Array) =>
      files.map((name) => `${name} ${Buffer.from(read(name)).toString('hex')}`);
    const ours = hex((name) => disk.readFileBytesSync(`/r/${name}`));
    expect(ours, after).toEqual(hex((name) => readFileSync(join(cwd, name))));
  };

  for (const [name, bytes] of Object.entries(CONTENTS)) write(name, bytes);
  await run('add', '.');
  write('first', 'one\r\ntwo\r\n');
  await run('stash', 'push');
  await run('stash', 'pop');
  same('stash pop');
  expect(await run('status', '--porcelain')).toContain('A  crlf\n');

  await run('checkout', '-b', 'side');
  await run('commit', '-a', '-m', 'files');
  const shown = names.map((name) => ['show', `HEAD:${name}`]);
  for (const args of [...shown, ['show', 'HEAD:first']]) {
    const ours = makeCtx({ cwd: '/r' });
    await git(args, ours.ctx);
    expect(ours.out(), args[1]).toBe(oracle(...args).stdout);
  }
  await run('checkout', 'main');
  same('checkout main', ['first', 'last']);
  await run('checkout', 'side');
  same('checkout side');
  expect(await run('status', '--porcelain')).toBe('');

  write('lf', 'changed\r\nhere\r\n');
  await run('stash', 'push');
  same('stash push');
  await run('stash', 'pop');
  same('stash pop of a change');
  await run('restore', 'lf');
  same('restore');
  expect(await run('status', '--porcelain')).toBe('');
});
