/** Files named as Next, SvelteKit and Astro name them, `app/[slug]/page.tsx`, beside the host's git. */
import { beforeAll, describe, expect, it } from 'vitest';
import { Repo, base, session } from './_host-git.ts';

const PAGE = 'app/[slug]/page.tsx';
/** To git its `r-i` is `r`. */
const USER = 'app/[user-id]/page.tsx';
const WIDE = 'app/[slug]/button--wide.css';
const STATUS = ['status', '--porcelain'];

beforeAll(() => {
  const r = new Repo(base).mkdir('.').git('init', '-q', '-b', 'main');
  r.write(PAGE, '0\n').write('app/[...rest]/x', '0\n').write('app/n', '0\n');
  r.git('add', '-A').git('commit', '-qm', 'one').write(PAGE, '1\n').git('commit', '-qam', 'two');
});

const clean = (r: Repo): Repo => r;
const dirty = (r: Repo): Repo =>
  r.write(PAGE, '2\n').write('app/n', '2\n').write('app/[id]/new', 'n\n');
const staged = (r: Repo): Repo => dirty(r).git('add', '-A');
/** What the pattern fits too: git takes both. */
const beside = (r: Repo): Repo =>
  r.write('app/s/page.tsx', '1\n').git('add', '-A').git('commit', '-qm', 'beside');

const wide = (r: Repo): Repo => r.write(PAGE, '2\n').write(WIDE, 'w\n');
/** `[user-id]` and a neighbour of one letter, both changed since they were committed. */
const users =
  (letter: string) =>
  (r: Repo): Repo => {
    const other = `app/${letter}/page.tsx`;
    r.write(USER, '0\n').write(other, '0\n').git('add', '-A').git('commit', '-qm', 'users');
    return r.write(USER, '1\n').write(other, '1\n');
  };

type Row = [setup: (r: Repo) => Repo, line: string[], cwd?: string];
const ROWS: Row[] = [
  [dirty, ['add', PAGE]],
  [dirty, ['add', 'app/[id]/new']],
  [dirty, ['add', '-u', 'app/[slug]']],
  [clean, ['rm', PAGE]],
  [clean, ['rm', '--cached', PAGE]],
  [clean, ['rm', '-r', 'app/[...rest]']],
  [staged, ['diff', '--cached', '--name-only', '--', PAGE]],
  [dirty, ['diff', '--stat', PAGE]],
  // As lint-staged calls them.
  [dirty, ['add', '--', PAGE, 'app/[id]/new']],
  [dirty, ['checkout', '--', PAGE]],
  [dirty, ['checkout', '--', 'app/[slug]', 'app/n']],
  [dirty, ['checkout', 'HEAD', '--', PAGE]],
  [dirty, ['checkout', '--', 'page.tsx'], 'app/[slug]'],
  [dirty, ['checkout', '--', '../[slug]/page.tsx'], 'app/[slug]'],
  [dirty, ['restore', PAGE]],
  [dirty, ['restore', '--', 'app/[slug]']],
  [staged, ['restore', '--staged', PAGE, 'app/[id]/new']],
  [staged, ['restore', '--staged', '--worktree', PAGE]],
  [clean, ['restore', '--source=HEAD~1', PAGE]],
  [dirty, ['restore', '[slug]/page.tsx'], 'app'],
  [dirty, ['status', '--porcelain', PAGE]],
  [dirty, ['status', '--short', '--', 'app/[id]/new', 'app/[slug]']],
  [dirty, ['commit', '-qm', 'c', PAGE]],
  [staged, ['commit', '-qm', 'c', '--', 'app/[slug]']],
  [staged, ['reset', '--', 'app/[id]/new']],
  [staged, ['reset', PAGE]],
  [staged, ['reset', 'HEAD', '--', 'app/[slug]']],
  [staged, ['reset', 'nope'], 'app/[slug]'],
  [staged, ['mv', PAGE, 'app/[id]/page.tsx']],
  [dirty, ['restore', 'app/[nope]/page.tsx']],
  [dirty, ['checkout', '--', 'app/[nope]/page.tsx']],
  [dirty, ['commit', '-qm', 'c', 'app/[zip]']],
  [users('i'), ['add', USER]],
  [users('i'), ['commit', '-qm', 'c', USER]],
  [users('i'), ['log', '--format=%s', '--', USER]],
  [wide, ['add', PAGE, WIDE]],
  [(r) => wide(r).write('.gitignore', 'app/s/\n').write('app/s/page.tsx', '0\n'), ['add', PAGE]],
  [(r) => wide(r).git('add', '-A'), ['reset', '--', PAGE, WIDE]],
  [(r) => wide(r).git('add', '-A'), ['rm', '--cached', WIDE]],
];

describe('names with brackets, beside git', () => {
  const ignoredBeside = (r: Repo): Repo =>
    r.write('.gitignore', 'app/s/\n').write('app/s/page.tsx', '0\n');

  for (const [setup, line, cwd] of ROWS) {
    it(`git ${line.join(' ')}${cwd ? ` in ${cwd}` : ''}`, async () => {
      const { git, rifty } = await session(setup, [line, STATUS], cwd);
      expect(rifty).toEqual(git);
    });
  }

  it('read commands take both the literal name and the matching one', async () => {
    const pair = await session(
      (r) => dirty(beside(r)),
      [
        ['diff', '--stat', '--', PAGE],
        ['status', '--porcelain', PAGE],
      ],
    );
    expect(pair.rifty).toEqual(pair.git);
    const gone = await session(
      (r) => beside(r).git('rm', '-q', 'app/s/page.tsx').write(PAGE, '2\n').git('add', PAGE),
      [['diff', '--cached', '--name-only', '--', PAGE]],
    );
    expect(gone.rifty).toEqual(gone.git);
  });

  it('a pattern that fits another name too is refused before anything is written', async () => {
    const lines: [setup: (r: Repo) => Repo, line: string[]][] = [
      [clean, ['rm', PAGE]],
      [dirty, ['checkout', '--', PAGE]],
      [dirty, ['checkout', PAGE]],
      [dirty, ['restore', PAGE]],
      [staged, ['restore', '--staged', PAGE]],
      [dirty, ['commit', '-qm', 'c', PAGE]],
      [staged, ['reset', PAGE]],
    ];
    for (const [setup, line] of lines) {
      const { rifty } = await session((r) => setup(beside(r)), [STATUS, line, STATUS]);
      const [before, refused, after] = rifty.said as { code: number; out: string; err: string }[];
      expect([line, refused]).toMatchObject([
        line,
        { code: 128, out: '', err: expect.stringContaining(`git.${line[0]}.glob-pathspec`) },
      ]);
      expect(after).toEqual(before);
    }
  });

  it('add takes the other files that the name fits too', async () => {
    const lines: [setup: (r: Repo) => Repo, line: string[]][] = [
      [(r) => dirty(beside(r)), ['add', PAGE]],
      [(r) => dirty(beside(r)).write('app/s/page.tsx', '5\n'), ['add', '--', PAGE]],
      [(r) => dirty(r).write('app/s/page.tsx', 'new\n'), ['add', PAGE]],
      [(r) => dirty(r).write('app/s/page.tsx', 'new\n'), ['add', '-u', PAGE]],
      [(r) => dirty(beside(r)).rm('app/s/page.tsx'), ['add', PAGE]],
      [users('r'), ['add', USER]],
      // A set holds bytes: `[é]` takes no `é`.
      [(r) => r.write('p/[é].js', '1\n').write('p/é.js', 'mine\n'), ['add', 'p/[é].js']],
      [(r) => r.write('p/[имя].js', '1\n').write('p/я.js', 'mine\n'), ['add', 'p/[имя].js']],
      [(r) => r.write('p/[é][é].js', '1\n').write('p/é.js', 'mine\n'), ['add', 'p/[é][é].js']],
      [(r) => r.write('p/[x][.js', '1\n').write('p/x[.js', 'mine\n'), ['add', 'p/[x][.js']],
      [(r) => ignoredBeside(r).write(PAGE, '2\n'), ['add', PAGE]],
      [(r) => ignoredBeside(r).write(PAGE, '2\n'), ['add', '-f', '--', PAGE]],
    ];
    for (const [setup, line] of lines) {
      const { git, rifty } = await session(setup, [line, STATUS]);
      expect([line, rifty]).toEqual([line, git]);
    }
  });

  it('the pattern that fits a name of the commit asked for is refused', async () => {
    const { rifty } = await session(
      (r) => beside(r).git('rm', '-rq', 'app/s').git('commit', '-qm', 'gone'),
      [['checkout', 'HEAD~1', '--', PAGE], ['restore', '--source=HEAD~1', PAGE], STATUS],
    );
    expect(rifty.said).toMatchObject([
      { code: 128, err: expect.stringContaining('git.checkout.glob-pathspec') },
      { code: 128, err: expect.stringContaining('git.restore.glob-pathspec') },
      { code: 0, out: '' },
    ]);
  });

  const other = (r: Repo): Repo =>
    r.write('app/[!x]/f', '0\n').write('app/s/f', '0\n').git('add', '-A');
  const moved = (r: Repo): Repo =>
    beside(r).git('rm', '-q', `:(literal)${PAGE}`).git('commit', '-qm', 'moved');
  const submodule = (r: Repo): Repo =>
    r.mkdir('app/s').git('update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},app/s`);
  const WIDER: [setup: (r: Repo) => Repo, line: string[], named: string][] = [
    [(r) => r.write('src/a.ts', '0\n'), ['add', '*.ts'], 'add.glob-pathspec'],
    [(r) => r.write('lib/x/a.ts', '0\n'), ['add', '--', 'lib/*'], 'add.glob-pathspec'],
    [clean, ['rm', '*.tsx'], 'rm.glob-pathspec'],
    [submodule, ['rm', '-r', '--cached', 'app/[slug]'], 'rm.glob-pathspec'],
    [other, ['reset', '--', 'app/[!x]/f'], 'reset.pathspec-magic'],
    [(r) => other(beside(r)), ['reset', '--', PAGE, 'app/[!x]/f'], 'reset.pathspec-magic'],
    [moved, ['checkout', PAGE], 'checkout.glob-pathspec'],
    [users('r'), ['commit', '-qm', 'c', USER], 'commit.glob-pathspec'],
    [users('r'), ['log', '--format=%s', '--', USER], 'log.glob-pathspec'],
  ];
  for (const [setup, line, named] of WIDER)
    it(`git ${line.join(' ')} takes more: refused by name`, async () => {
      const { git, rifty } = await session(setup, [STATUS, line, STATUS]);
      expect(git.said[1]).toMatchObject({ code: 0 });
      const [before, refused, after] = rifty.said;
      expect(refused).toMatchObject({
        code: 128,
        out: '',
        err: expect.stringContaining(`git.${named}`),
      });
      expect(after).toEqual(before);
    });
});
