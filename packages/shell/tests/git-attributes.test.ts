import { join } from 'node:path';
import { makeGit } from '@riftydev/git';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { beforeAll, expect, it } from 'vitest';
import { attributesOf } from '../src/commands/_git-attributes.ts';
import { commandFileSystem } from '../src/commands/_shared.ts';
import { gitFs } from '../src/commands/_sync-vfs.ts';
import type { CommandContext } from '../src/types.ts';
import { Repo, load, native, root } from './_host-git.ts';

const PATHS = [
  ...['a.js', 'A.js', 'a b.js', 'x"q.js', 'back\\s.js', 'src/é.js', 'src/a.js', 'src/dir/a.js'],
  ...['src/dir/B.JS', 'pages/[id].js', 'pages/i.js', '!n.js', '#h.js', '.eslintrc'],
];
const NAMES = ['text', 'eol', 'diff', 'merge', 'ident', 'filter', 'm1', 'm2', 'binary'];
const dir = join(root, 'attributes');
beforeAll(() => {
  new Repo(dir).mkdir('.').git('init', '-q');
});

// The two were compared over 5,566 random sets of rules with git 2.56.1.
it.each<[string, Record<string, string>, boolean?]>([
  [
    'a directory names none of its files',
    { '': '*.js -diff\nsrc/ diff\nsrc/dir diff\n/src diff\n' },
  ],
  [
    'depth',
    {
      '': 'src/* -diff\nsrc/** m1\n**/dir/*.js m2\n/a.js text\n',
      'src/': '*.js diff\n/a.js -text\n',
    },
  ],
  ['CRLF and a BOM', { '': '\ufeff*.js -text\r\na.js text=auto eol=lf\r\n' }],
  [
    'quotes and escapes',
    {
      '': '"a b.js" m1\n"src/\\303\\251.js" m1\n"x\\"q.js" m1\n"back\\\\\\\\s.js" m1\n\\#h.js m1\n"a.js m2\n"\\377.js" m2\n"\\[id\\].js" m1\n"src/\\*.js" m1\n',
    },
  ],
  [
    'brackets are a set',
    { '': 'pages/[id].js -diff\n\\!n.js m1\n!a.js m2\n[!A].js ident\n[[:upper:]].js m2\n' },
  ],
  ['the case of names', { '': '*.JS m1\n[!A].js ident\n[[:upper:]].js m2\n' }, true],
  [
    'macros',
    {
      '': '[attr]m1 -diff m2\na.js m1 diff\nA.js diff m1\nsrc/* binary\n*/i.js binary !text\n',
      'src/': '[attr]m2 filter=x\na.js -m1\n',
    },
  ],
  [
    'the last word',
    {
      '': '* text=auto\n* -text\n',
      'src/': '* !text ident\n',
      '.git/info/': '*.js text\nsrc/dir/* -ident\n',
    },
  ],
  ['a bad name', { '': 'a.js m1 1-ok -\nA.js m1 =x\n*.js b@d m2\n' }],
])('.gitattributes as git check-attr: %s', async (_, files, ignoreCase = false) => {
  const r = new Repo(dir);
  const names = Object.keys(files).map((at) =>
    at === '.git/info/' ? `${at}attributes` : `${at}.gitattributes`,
  );
  Object.values(files).forEach((text, at) => r.write(names[at] as string, text));
  r.git('config', 'core.ignorecase', String(ignoreCase));
  installMemoryFs();
  load(dir, '/r');
  const git = PATHS.map((path) => native(dir, ['check-attr', '-z', ...NAMES, '--', path]).out);
  for (const name of names) r.rm(name);
  const ctx = { cwd: '/r', env: {} } as CommandContext;
  const g = makeGit({ fs: gitFs(ctx), dir: '/r' });
  const said = await attributesOf(g, commandFileSystem(ctx), '/r', PATHS);
  const word = (value?: string | boolean) =>
    value === undefined
      ? 'unspecified'
      : value === true
        ? 'set'
        : value === false
          ? 'unset'
          : value;
  expect(
    PATHS.map((path) =>
      NAMES.map((name) => `${path}\0${name}\0${word(said.get(path)?.get(name))}\0`).join(''),
    ),
  ).toEqual(git);
});
