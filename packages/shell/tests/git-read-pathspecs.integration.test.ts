/** An empty or short list with code 0 lets a hook pass: every form of a path beside git, per command and directory. */
import { mkdirSync } from 'node:fs';
import { beforeAll, expect, it } from 'vitest';
import { ROOT, Repo, base, session } from './_host-git.ts';

const COMMITTED = [
  'root.js',
  'a.txt',
  'src/a.js',
  'src/b.ts',
  'src/deep/c.js',
  '[x]/in.js',
  '[x]/deep/e.js',
  'x/in.js',
  'we?ird.js',
  'n.js/file',
  'sp ace/a b.js',
];
beforeAll(() => {
  mkdirSync(base);
  const r = new Repo(base).git('init', '-b', 'main').write('.gitignore', '*.skip\nout/\n');
  const all = (text: string) => {
    for (const file of COMMITTED) r.write(file, text);
    return r;
  };
  all('1\n').write('gone/a.js', '1\n').write('gone/b.txt', '1\n');
  r.git('add', '-A').git('commit', '-qm', 'one');
  all('2\n').write('lost/z.js', '1\n').git('add', '-A').git('commit', '-qm', 'two');
  all('3\n').git('rm', '-rq', 'gone').git('add', '-A').rm('lost');
  for (const file of ['root.js', 'src/a.js', 'src/deep/c.js', '[x]/in.js', 'x/in.js'])
    r.write(file, '4\n');
  for (const file of ['new/only.js', 'mix/a.js', 'mix/b.txt', 'mix/sub/c.js', 'src/fresh/x.js'])
    r.write(file, 'new');
  for (const file of ['[x]/new/q.js', 'fresh.js', 'out/i.js', 'z.skip']) r.write(file, 'new');
});

const SPECS: string[][] = [
  ...['*', '*.js', '?.txt', '*.[jt]s', '*.[!j]s', '**', '**/*.js', 'src/**/c.js', '**/deep/**'],
  ...['s?c', 'sr[c]', 'src?a.js', 's*', 'gone', 'gone/*.js', 'lost/*.js', 'g*', 'missing*', '[*'],
  ...['[x]', '[x]/', '[x]/*', '[x]/*.js', '[x]/deep/?.js', '[x]/[d]eep/*.js', '../[x]/*.js'],
  ...[
    '\\*.js',
    'we\\?ird.js',
    'src\\/a.js',
    '*\\',
    'n*/',
    '*/',
    'n.js/',
    '*.js/*',
    'src/',
    'sp*b.js',
  ],
  ...[':(glob)*.js', ':(glob)**/*.js', ':(glob)src/*', ':(glob)src/**', ':(glob)[x]/**'],
  ...[':(top)*.js', ':(top)src', ':(top,glob)*.js', ':(top)[x]/*.js', ':(top)./src//a.js'],
  ...[':/', ':/*.js', ':/src/', ':', ':!*.js', ':!src', ':!src/', ':^src/deep', ':!/*.js'],
  ...[
    ':(exclude,glob)*.js',
    ':(exclude)*.js',
    ':!mix/a.js',
    ':!mix/*',
    ':![x]/*.js',
    ':!n*/',
    ':!',
  ],
  ...['.', './*.js', 'src/../*.js', '..', '../*.js', '../src/*.js', '../../*.js', ':!../*.js'],
  ...['mix', 'mix/*', 'mix/**', 'mix/*.js', 'mix/s*', 'mix/a.js', ':(glob)mix/*', '../mix/*'],
  ...[ROOT, `${ROOT}/*.js`, `${ROOT}/src`, `${ROOT}/[x]/*.js`, `:(exclude)${ROOT}/src`],
].map((spec) => [spec]);
SPECS.push(
  ...[
    ['*.js', ':!src'],
    ['src', ':!src/deep'],
    [':!*.js', ':!*.ts'],
    ['*.js', ':![x]/*.js'],
  ],
  ...[
    ['.', '*.js'],
    ['*', '*.js'],
    ['mix', '*.js'],
    ['mix/', 'mix/*.js'],
    ['m*', '*.js'],
    ['mix/*', 'mix/a.js'],
    ['.', 'mix/a.js'],
    ['.', 'mix/*.js'],
    ['.', 'mix/*'],
  ],
  ...[
    ['mix', ':!mix/a.js'],
    ['mix', ':!mix/sub/*'],
    ['mix', ':!*.js'],
    ['.', ':!n*/'],
    ['.', ':!s*/'],
    ['.', ':!**/fresh/'],
  ],
);

const COMMANDS: string[][] = [
  ['diff', '--name-only'],
  ['diff', '--name-only', '--'],
  ['diff', '--cached', '--name-only', '--'],
  ['diff', '--name-only', 'HEAD~1', '--'],
  ['diff', '--name-only', 'HEAD~1', 'HEAD', '--'],
  ['ls-files', '-tcomd', '--exclude-standard', '--'],
  ['status', '--porcelain', '--'],
  ['status', '--porcelain', '-uall', '--'],
];

interface Said {
  code: number;
  out: string;
  err: string;
}
for (const cwd of ['', 'src', '[x]'])
  for (const command of COMMANDS)
    it(`git ${command.join(' ')} in ${cwd || 'the root'}`, async () => {
      const lines = SPECS.map((spec) => [...command, ...spec]);
      const { git, rifty } = await session(() => {}, lines, cwd);
      const rows = ({ said }: { said: unknown[] }) =>
        // Of a failure the code: which path git names first depends on the form.
        (said as Said[]).map(({ code, out, err }, at) => ({
          line: lines[at],
          code,
          out,
          failed: code !== 0 && err !== '',
        }));
      expect(rows(rifty)).toEqual(rows(git));
    });
