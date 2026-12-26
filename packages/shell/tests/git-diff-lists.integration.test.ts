/** The lists and counts of `git diff`, and the width of `--stat`, beside the host's git. */
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { Repo, base, native, session } from './_host-git.ts';

const LONG = 'packages/shell/src/commands/some-directory/a-rather-long-name-of-file.test.ts';
const KINDS = ['--name-only', '--name-status', '--numstat', '--stat', '--shortstat'];
const each = (...words: string[]): string[][] => KINDS.map((kind) => ['diff', kind, ...words]);
const commit = (r: Repo, message: string): Repo => r.git('add', '-A').git('commit', '-qm', message);

beforeAll(() => {
  const r = new Repo(base).mkdir('.').git('init', '-q', '-b', 'main');
  commit(r.write('a', 'a').write('run.sh', '1\n').write('gone', '1\n'), 'one');
  r.git('switch', '-qc', 'topic');
  commit(r.write('a', 'b').rm('gone').chmod('run.sh', 0o755), 'topic');
  r.git('switch', '-q', 'main');
  commit(r.write('a', 'c').write('gone', '2\n').write(LONG, 'x\n'.repeat(200)), 'main');
});

const conflict = (r: Repo): Repo => r.fails('merge', '-q', 'topic');
/** `app/[slug]/page.tsx`, and a name git takes for the same words. */
const routes = (r: Repo): Repo =>
  commit(r.write('app/[slug]/page.tsx', '1\n').write('app/s/page.tsx', '1\n'), 'routes');

describe('the lists of git diff beside git', () => {
  it('two commits: a change of mode, a submodule', async () => {
    const { git, rifty } = await session(
      (r) => {
        const at = (n: string) => `160000,${n.repeat(40)},sub`;
        r.git('update-index', '--add', '--cacheinfo', at('1')).git('commit', '-qm', 'sub');
        r.git('update-index', '--cacheinfo', at('2')).git('commit', '-qm', 'moved');
      },
      [
        ...each('main...topic'),
        ...each('topic', 'main', '--', '.'),
        ...each('main~1', 'main'),
        ...each('main~2..main', '--', 'sub', 'a'),
      ],
    );
    expect(rifty.said).toEqual(git.said);
  });

  it('names of files whose content is lost', async () => {
    const { git, rifty } = await session(
      (r) => {
        const oid = native(r.dir, ['rev-parse', 'main~1:a']).out.trim();
        rmSync(join(r.dir, '.git/objects', oid.slice(0, 2), oid.slice(2)));
      },
      [
        ['diff', '--name-only', 'main~1', 'main'],
        ['diff', '--name-status', 'main...topic'],
      ],
    );
    expect(rifty.said).toEqual(git.said);
  });

  it('one line changed in a file of 40,000', async () => {
    const lock = (version: string): string =>
      Array.from({ length: 40_000 }, (_, n) => `  d-${n}: ${n === 9 ? version : 1}\n`).join('');
    const { git, rifty } = await session(
      (r) => {
        commit(r.write('lock', lock('1')), 'lock');
        commit(r.write('lock', lock('2')), 'newer').write('lock', lock('3'));
      },
      [...each(), ...each('HEAD'), ...each('HEAD~1...HEAD'), ['log', '-1', '--stat', '--oneline']],
    );
    expect(rifty.said).toEqual(git.said);
  });

  it('the lines git counts, not the fewest: lists, log and commit', async () => {
    const rows = (kinds: string): string => kinds.replace(/./g, '$&\n');
    const noise = (step: number): string =>
      Array.from({ length: 5000 }, (_, n) => `${((n * n) % step) % 3}\n`).join('');
    const { git, rifty } = await session(
      (r) => {
        r.write('few', rows('aaaa=aaaa')).write('long', noise(1009)).write('bin', 'a\0\n');
        commit(r, 'before').write('few', rows('====')).write('long', noise(1013));
        r.write('bin', 'b\0\n\n');
      },
      [
        ...each(),
        ...each('HEAD'),
        ['commit', '-am', 'after'],
        ...each('HEAD~1', 'HEAD'),
        ['log', '-1', '--stat', '--format=%s'],
        ['log', '-1', '--numstat', '--format=%s'],
        ['log', '-1', '--shortstat', '--format=%s'],
      ],
    );
    expect(rifty.said).toEqual(git.said);
  });

  it('a conflict in the index: beside a commit as git, else refused by name', async () => {
    const lines = [
      ...each('HEAD', '--', 'a', 'gone'),
      ...each('HEAD~1', '--', 'a'),
      ...each('--', 'run.sh'),
    ];
    const { git, rifty } = await session(conflict, lines);
    expect(rifty.said).toEqual(git.said);
    const refused = await session(conflict, [...each(), ...each('--cached'), ...each('--', 'a')]);
    const err = expect.stringContaining('git.diff.unmerged');
    expect(refused.rifty.said).toMatchObject(refused.git.said.map(() => ({ code: 128, err })));
  });

  it('a pattern that fits another name too is refused', async () => {
    const page = 'app/[slug]/page.tsx';
    const { rifty } = await session(
      (r) => routes(r).git('rm', '-q', 'app/s/page.tsx').git('commit', '-qm', 'gone'),
      [
        ['diff', '--name-only', 'main~2...HEAD~1', '--', page],
        ['diff', '--name-only', 'main~2..HEAD~1', '--', 'app/[a-z]/page.tsx'],
        ['diff', '--name-only', 'HEAD~1', '--', page],
        ['diff', 'HEAD~1', page],
      ],
    );
    const err = expect.stringContaining('git.diff.glob-pathspec');
    expect(rifty.said).toMatchObject(Array(4).fill({ code: 128, err }));
    const alone = await session(
      (r) => commit(r.write(page, '1\n'), 'route').write(page, '2\n'),
      [...each('main~1...HEAD', '--', page), ...each('--', page), ...each('HEAD', page)],
    );
    expect(alone.rifty.said).toEqual(alone.git.said);
  });

  it('--stat shortens deep quoted paths at a slash or inside the basename', async () => {
    // Each 新 expands to twelve columns when quoted.
    const dir = `${'新'.repeat(40)}/`.repeat(7);
    const { git, rifty } = await session(
      (r) => {
        for (let i = 0; i < 48; i++) r.write(`${dir}src/user-${i}.ts`, 'x\n');
        commit(r.write('x', 'x\n'), 'deep');
      },
      [
        ['diff', '--stat=80,16', 'HEAD~1', 'HEAD'],
        ['log', '-1', '--stat=80,8', '--format=%s'],
      ],
    );
    expect(rifty.said).toEqual(git.said);
  });

  it('--stat drops and keeps whole code points at the column limit', async () => {
    const { git, rifty } = await session(
      (r) =>
        r
          .git('config', 'core.quotePath', 'false')
          .write('dir-😀😀/新.ts', 'x\n')
          .write('long-name-😀e\u0301.ts', 'x\n')
          .git('add', '.'),
      [['diff', '--cached', '--stat=80,9']],
    );
    expect(rifty.said).toEqual(git.said);
  });

  it('--stat is as wide as the terminal, or as COLUMNS says', async () => {
    const lines = [
      ['log', '--stat', '--format=%s'],
      ['diff', '--stat', 'main~1', 'main'],
      ['diff', '--stat=70', 'main~1', 'main'],
    ];
    for (const cols of [undefined, 40, 80, 150, 300]) {
      const { git, rifty } = await session(() => {}, lines, '', {}, cols);
      expect([cols, rifty.said]).toEqual([cols, git.said]);
    }
    for (const COLUMNS of ['', '0', '-5', 'abc', '60x', '+60', '150']) {
      const { git, rifty } = await session(() => {}, lines, '', { COLUMNS });
      expect([COLUMNS, rifty.said]).toEqual([COLUMNS, git.said]);
    }
  });
});
