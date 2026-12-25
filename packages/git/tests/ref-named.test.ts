/** Which commit a name stands for, beside `git rev-parse`. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, promises, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import type { GitFs } from '../src/fs-adapter.ts';
import { makeGit } from '../src/git.ts';

const fs = { promises } as unknown as GitFs;

function repository() {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-ref-named-'));
  onTestFinished(() => rmSync(dir, { recursive: true }));
  const git = (...args: string[]): string => {
    const who = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
    const { stdout } = spawnSync('git', [...who, ...args], {
      ...{ cwd: dir, encoding: 'utf8' },
      env: { PATH: process.env.PATH, HOME: dir, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' },
    });
    return stdout.trim();
  };
  git('init', '-q', '-b', 'main');
  const commit = (message: string): string => {
    git('commit', '-q', '--allow-empty', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  const [one, two] = [commit('one'), commit('two')];
  const file = (path: string, text: string): void => {
    mkdirSync(dirname(join(dir, '.git', path)), { recursive: true });
    writeFileSync(join(dir, '.git', path), text);
  };
  const both = async (name: string): Promise<[git: string, rifty: string]> => [
    git('rev-parse', '--verify', '--quiet', `${name}^{commit}`),
    await makeGit({ fs, dir })
      .resolveRevision(name)
      .catch(() => ''),
  ];
  return { dir, git, file, both, one, two };
}

const PLACES = ['', 'refs/', 'refs/tags/', 'refs/heads/', 'refs/remotes/', 'refs/remotes/*/HEAD'];

it('a broken ref is passed over, whatever kind of ref it is', async () => {
  const { dir, file, both, one, two } = repository();
  const states: Record<string, (path: string) => string> = {
    whole: () => `${one}\n`,
    short: () => `${one.slice(0, 8)}\n`,
    'a revision': () => 'main~1\n',
    empty: () => '',
    'more after the id': () => `${one}\t\tbranch 'x' of y\n`,
    'to nothing': () => 'ref: refs/heads/gone\n',
    // `refs/heads/refs/heads/gone` is there: a target is no short name.
    'to itself': (path) => `ref: ${path}\n`,
    'to a branch': () => 'ref: refs/heads/main\n',
  };
  file('refs/heads/refs/heads/gone', `${two}\n`);
  const at = (place: string): string =>
    place.includes('*') ? place.replace('*', 'x') : `${place}x`;
  const wrong: string[] = [];
  for (const [state, text] of Object.entries(states)) {
    for (const [n, place] of PLACES.entries()) {
      // Two of these are one path: a file and a directory.
      for (const below of PLACES.slice(n + 1).filter(
        (other) => !(n === 4 && other.includes('*')),
      )) {
        file(at(place), text(at(place)));
        file(at(below), `${two}\n`);
        const [git, rifty] = await both('x');
        if (git !== rifty) wrong.push(`${state} at ${at(place)}, ${at(below)}: ${git} ${rifty}`);
        rmSync(join(dir, '.git', at(place)));
        rmSync(join(dir, '.git', at(below)));
        rmSync(join(dir, '.git/refs/remotes/x'), { recursive: true, force: true });
      }
    }
  }
  expect(wrong).toEqual([]);
}, 30_000);

it.for<[string, string, (repo: ReturnType<typeof repository>) => void]>([
  ['HEAD', 'HEAD', ({ git, one }) => git('update-ref', 'refs/tags/HEAD', one)],
  [
    'ORIG_HEAD',
    'ORIG_HEAD',
    ({ git, file, one }) => {
      git('update-ref', 'refs/heads/ORIG_HEAD', 'main');
      file('ORIG_HEAD', `${one}\n`);
    },
  ],
  [
    'a file of .git that is no ref',
    'config',
    ({ git, one }) => git('update-ref', 'refs/heads/config', one),
  ],
  [
    'a packed ref',
    'p',
    ({ git, one }) => {
      git('branch', 'p', one);
      git('pack-refs', '--all');
    },
  ],
  [
    'a packed ref with a broken loose one',
    'p',
    ({ git, file, one }) => {
      git('branch', 'p', one);
      git('pack-refs', '--all');
      file('refs/heads/p', 'x\n');
    },
  ],
  [
    'a packed ref under a directory of its name',
    'p',
    ({ dir, git, one }) => {
      git('branch', 'p', one);
      git('pack-refs', '--all');
      mkdirSync(join(dir, '.git/refs/heads/p'));
    },
  ],
  [
    'a symbolic ref to a packed one',
    'origin',
    ({ git, one }) => {
      git('update-ref', 'refs/remotes/origin/m', one);
      git('pack-refs', '--all');
      git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/m');
    },
  ],
  ['four symbolic refs in a row', 's4', ({ file }) => chain(file)],
  ['five symbolic refs in a row', 's5', ({ file }) => chain(file)],
  ['a ref out of refs/heads', '../../ORIG_HEAD', ({ file, one }) => file('ORIG_HEAD', `${one}\n`)],
  [
    'a name in its own case',
    'main',
    ({ file, one }) => file('refs/tags/main', `${one.toUpperCase()}\n`),
  ],
  [
    'a symbolic ref to a name with a line separator',
    'alias',
    ({ git, one }) => {
      git('branch', 'u\u2028v\u2029', one);
      git('symbolic-ref', 'refs/tags/alias', 'refs/heads/u\u2028v\u2029');
      git('branch', 'alias', 'main');
    },
  ],
  ['nothing', 'nothing', () => {}],
])('%s', async ([, name, setup]) => {
  const repo = repository();
  setup(repo);
  const [git, rifty] = await repo.both(name);
  expect(rifty).toBe(git);
});

/** `s1` is a branch, each next one leads to the one before. */
function chain(file: (path: string, text: string) => void): void {
  for (let n = 1; n < 9; n++)
    file(`refs/heads/s${n}`, `ref: refs/heads/${n > 1 ? `s${n - 1}` : 'main'}\n`);
}
