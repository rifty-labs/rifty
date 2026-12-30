/**
 * Which `.gitattributes` line decides a path, against host git 2.53: seen by `git add` of CRLF files
 * under `core.autocrlf=true`, whose blob is as it is where `text` is unset and LF where it is not.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import { git } from '../src/commands/git.ts';
import { makeCtx } from './_ctx.ts';
import { pair } from './_git-config-pair.ts';

afterEach(() => resetSyncMirror());

type Layout = Record<string, string>;
const CASES: [string, Layout, string[]][] = [
  [
    'a deeper file over a higher one',
    { '.gitattributes': '*.txt -text\n', 'sub/.gitattributes': '*.txt text\n' },
    ['a.txt', 'sub/a.txt', 'sub/deeper/a.txt'],
  ],
  [
    'info/attributes over all',
    { '.gitattributes': '*.txt -text\n', '.git/info/attributes': 'a.txt text\n' },
    ['a.txt', 'b.txt', 'sub/a.txt'],
  ],
  [
    'the last line of a file',
    { '.gitattributes': '*.txt -text\na.txt text\nb.txt text\nb.txt -text\n' },
    ['a.txt', 'b.txt', 'c.txt'],
  ],
  [
    'the last word of a line',
    { '.gitattributes': 'a.txt -text text\nb.txt text -text\n' },
    ['a.txt', 'b.txt'],
  ],
  [
    'a macro of the top file',
    { '.gitattributes': '[attr]mine -text eol=lf\n*.m mine\n*.n -mine\n' },
    ['a.m', 'sub/a.m', 'a.n'],
  ],
  [
    'a macro of a deeper file, refused',
    { '.gitattributes': '*.m -text\n', 'sub/.gitattributes': '[attr]mine text\n*.m mine\n' },
    ['sub/a.m'],
  ],
  [
    'a macro of info/attributes over the top one',
    {
      '.gitattributes': '[attr]mine -text\n*.m mine\n',
      '.git/info/attributes': '[attr]mine text\n',
    },
    ['a.m'],
  ],
  [
    'binary and a later text',
    {
      '.gitattributes': '* text\n*.bin binary\na.bin text\n',
      'sub/.gitattributes': 'b.bin text\n',
    },
    ['a.bin', 'b.bin', 'sub/b.bin', 'c.txt'],
  ],
  [
    'negative and directory patterns, passed over',
    { '.gitattributes': '* -text\n!a.txt text\nsub/ text\nother/** text\n' },
    ['a.txt', 'sub/a.txt', 'other/a.txt', 'other/deep/a.txt'],
  ],
  [
    'a pattern with a slash, from its own directory',
    {
      '.gitattributes': 'sub/*.txt -text\n/a.txt -text\n**/b.txt -text\n',
      'sub/.gitattributes': 'deeper/*.txt -text\n',
    },
    [
      'a.txt',
      'x/a.txt',
      'sub/a.txt',
      'sub/deeper/a.txt',
      'sub/deeper/more/a.txt',
      'x/y/b.txt',
      'sub/c.txt',
    ],
  ],
  [
    'a quoted pattern',
    { '.gitattributes': '"sp ace.txt" -text\n"t\\141b.txt" -text\n' },
    ['sp ace.txt', 'tab.txt'],
  ],
  [
    'unspecified below a set',
    { '.gitattributes': '*.txt -text\n', 'sub/.gitattributes': '*.txt !text\n' },
    ['sub/a.txt', 'a.txt'],
  ],
  [
    'a word git refuses',
    { '.gitattributes': 'a.txt -text b@d\nb.txt -text\n-x.txt -text\n' },
    ['a.txt', 'b.txt', '-x.txt'],
  ],
  [
    'CRLF, a BOM, comments and blanks in the file',
    { '.gitattributes': '\ufeffa.txt -text\r\n# b.txt -text\r\n\r\n   c.txt\t-text  \r\n' },
    ['a.txt', 'b.txt', 'c.txt'],
  ],
  [
    'the older crlf',
    { '.gitattributes': '*.txt -crlf\na.txt crlf\nb.txt -text crlf\n' },
    ['a.txt', 'b.txt', 'c.txt'],
  ],
  [
    'wildcards',
    { '.gitattributes': '[ab].txt -text\n?.md -text\n*.[ch] -text\n' },
    ['a.txt', 'c.txt', 'x.md', 'xy.md', 'm.c', 'sub/m.h'],
  ],
];

it.each(CASES)('add reads attributes as git does: %s', async (_, layout, paths) => {
  const { oracle, disk, cwd, run } = await pair();
  await run('config', 'core.autocrlf', 'true');
  for (const [file, text] of Object.entries(layout)) {
    for (const [root, mkdir, write] of [
      [cwd, (at: string) => mkdirSync(at, { recursive: true }), writeFileSync],
      [
        '/r',
        (at: string) => disk.mkdirSync(at, { recursive: true }),
        (at: string, data: string) => disk.writeFileSync(at, Buffer.from(data)),
      ],
    ] as const) {
      mkdir(dirname(join(root, file)));
      write(join(root, file), text);
    }
  }
  for (const path of paths) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    disk.mkdirSync(dirname(join('/r', path)), { recursive: true });
    writeFileSync(join(cwd, path), 'one\r\ntwo\r\n');
    disk.writeFileSync(join('/r', path), Buffer.from('one\r\ntwo\r\n'));
  }
  expect(oracle('add', '.').status).toBe(0);
  const result = makeCtx({ cwd: '/r' });
  expect(await git(['add', '.'], result.ctx), result.err()).toBe(0);
  const index = join(cwd, '..', 'rifty-index');
  writeFileSync(index, disk.readFileBytesSync('/r/.git/index'));
  const listed = spawnSync('git', ['ls-files', '-s'], {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, GIT_INDEX_FILE: index },
  });
  expect(listed.stdout).toBe(oracle('ls-files', '-s').stdout);
  // git warns of the lines it refuses; rifty passes them over without a word.
  const status = makeCtx({ cwd: '/r' });
  expect(await git(['status', '--porcelain'], status.ctx)).toBe(0);
  expect(status.out()).toBe(oracle('status', '--porcelain').stdout);
});
