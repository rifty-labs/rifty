/**
 * Without `core.autocrlf` no line end is converted and no attribute asked for: the bytes of a file are
 * its blob. A declared gap (backlog `shell/git-autocrlf`): git converts by the attributes there too.
 */
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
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
const PATCH = (file: string) => `--- a/${file}\n+++ b/${file}\n@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n`;

const SETTINGS: [string, Record<string, string>][] = [
  ['no setting', {}],
  ['core.autocrlf=false', { 'core.autocrlf': 'false' }],
  ['core.eol=crlf', { 'core.eol': 'crlf' }],
];
const ATTRIBUTES = [
  '',
  '* text=auto\n*.bat text eol=crlf\n',
  '* text=auto eol=lf\n',
  '* text\n',
  '* eol=crlf\n',
];

describe.each(SETTINGS)('%s', (_, settings) => {
  describe.each(ATTRIBUTES)('.gitattributes %j', (attributes) => {
    const open = async () => {
      const { write, run, disk, cwd } = await pair();
      write('lf.bat', LF);
      write('crlf.bat', CRLF);
      if (attributes) write('.gitattributes', attributes);
      const rifty = async (...args: string[]) => {
        const { ctx, out, err } = makeCtx({ cwd: '/r' });
        return { status: await git(args, ctx), out: out(), err: err() };
      };
      const done = async (...args: string[]) => {
        const { status, out, err } = await rifty(...args);
        expect(status, `${args.join(' ')} ${err}`).toBe(0);
        return out;
      };
      await done('add', '.');
      await done('commit', '-m', 'base');
      for (const [key, value] of Object.entries(settings)) await run('config', key, value);
      const file = (path: string) => Buffer.from(disk.readFileBytesSync(`/r/${path}`)).toString();
      const blob = async (path: string) => {
        const found = await makeGit({ fs: gitFs(makeCtx({ cwd: '/r' }).ctx), dir: '/r' }).show(
          `:${path}`,
        );
        return found.type === 'blob' && Buffer.from(found.content).toString();
      };
      const sizes = () => {
        const index = join(cwd, '..', 'rifty-index');
        writeFileSync(index, disk.readFileBytesSync('/r/.git/index'));
        const { stdout } = spawnSync('git', ['ls-files', '--debug', 'lf.bat', 'crlf.bat'], {
          cwd,
          encoding: 'utf8',
          env: { PATH: process.env.PATH, GIT_INDEX_FILE: index },
        });
        return [...stdout.matchAll(/size: (\d+)/g)].map(([, size]) => Number(size));
      };
      return { write, rifty, done, file, blob, sizes };
    };

    it('add, commit and stash take and give the bytes as they are', async () => {
      const { write, done, file, blob, sizes } = await open();
      expect([await blob('lf.bat'), await blob('crlf.bat')]).toEqual([LF, CRLF]);
      write('lf.bat', `${CRLF}edit\r\n`);
      write('crlf.bat', `${LF}edit\n`);
      const changed = ' M crlf.bat\n M lf.bat\n';
      expect(await done('status', '--porcelain')).toBe(changed);
      await done('stash', 'push');
      expect([file('lf.bat'), file('crlf.bat')]).toEqual([LF, CRLF]);
      expect(sizes()).toEqual([0, 0]);
      expect(await done('status', '--porcelain')).toBe('');
      await done('stash', 'pop');
      expect([file('lf.bat'), file('crlf.bat')]).toEqual([`${CRLF}edit\r\n`, `${LF}edit\n`]);
      expect(await done('status', '--porcelain')).toBe(changed);
      await done('add', 'lf.bat');
      expect(await blob('lf.bat')).toBe(`${CRLF}edit\r\n`);
      await done('commit', '-am', 'edit');
      expect(await blob('crlf.bat')).toBe(`${LF}edit\n`);
      expect(await done('status', '--porcelain')).toBe('');
    });

    it('an edit in line ends alone is a change like any other', async () => {
      const { write, rifty, done, file, blob } = await open();
      await done('switch', '-c', 'other');
      write('lf.bat', 'other\n');
      write('crlf.bat', 'other\n');
      await done('commit', '-am', 'other');
      await done('switch', 'main');
      write('lf.bat', CRLF);
      write('crlf.bat', LF);
      expect(await done('status', '--porcelain')).toBe(' M crlf.bat\n M lf.bat\n');
      for (const args of [
        ['switch', 'other'],
        ['merge', 'other'],
        ['rm', 'lf.bat'],
        ['rm', 'crlf.bat'],
      ])
        expect((await rifty(...args)).status, args.join(' ')).toBe(1);
      expect([file('lf.bat'), file('crlf.bat')]).toEqual([CRLF, LF]);
      await done('stash', 'push');
      expect([file('lf.bat'), file('crlf.bat')]).toEqual([LF, CRLF]);
      await done('stash', 'pop');
      await done('commit', '-am', 'ends');
      expect([await blob('lf.bat'), await blob('crlf.bat')]).toEqual([CRLF, LF]);
    });

    it('apply patches the bytes and writes them', async () => {
      const { write, rifty, done, file } = await open();
      write('.git/p', PATCH('lf.bat'));
      await done('apply', '.git/p');
      expect(file('lf.bat')).toBe('one\nTWO\n');
      write('.git/p', PATCH('crlf.bat'));
      expect((await rifty('apply', '.git/p')).status).toBe(1);
      expect(file('crlf.bat')).toBe(CRLF);
    });
  });
});
