/** An empty or short list with code 0 lets a hook pass: every form of a path beside git, per command and directory. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { beforeAll, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { ENV, Repo, base, load, nativeReads, quote } from './_host-git.ts';

/** The repository's own absolute path. */
const ROOT = '<root>';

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
  ...[
    ':(glob)src**',
    ':(glob)sr**.js',
    ':(glob)[x]/i**',
    ':(glob)s**/c.js',
    ':!/.',
    ':!/./',
    ':!.',
  ],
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
  ['diff', '--name-only', 'HEAD~1', 'HEAD', '--'],
  ['ls-files', '-tcomd', '--exclude-standard', '--'],
  ['status', '--porcelain', '--'],
];
/** The same selection as a command above: from the root only. */
const ALIKE: string[][] = [
  ['diff', '--name-only', 'HEAD~1', '--'],
  ['status', '--porcelain', '-uall', '--'],
];

// Of a failure the code: which path git names first depends on the form.
const row = (line: string[], code: number, out: string, err: string) => ({
  line,
  code,
  out,
  failed: code !== 0 && err !== '',
});
for (const cwd of ['', 'src', '[x]'])
  for (const command of cwd ? COMMANDS : [...COMMANDS, ...ALIKE])
    it(`git ${command.join(' ')} in ${cwd || 'the root'}`, async () => {
      const lines = SPECS.map((spec) => [...command, ...spec]);
      const at = (line: string[], dir: string) => line.map((word) => word.replaceAll(ROOT, dir));
      const git = nativeReads(
        join(base, cwd),
        lines.map((line) => at(line, base)),
      );
      installMemoryFs();
      load(base, '/r');
      const shell = new Shell({ cwd: join('/r', cwd), env: ENV });
      const mine: ReturnType<typeof row>[] = [];
      for (const line of lines) {
        const said = await shell.run(`git ${at(line, '/r').map(quote).join(' ')}`);
        mine.push(row(line, said.exitCode, said.stdout, said.stderr));
      }
      const theirs = (await git).map(({ code, out, err }, n) =>
        row(lines[n] ?? [], code, out, err),
      );
      expect(mine).toEqual(theirs);
    });
