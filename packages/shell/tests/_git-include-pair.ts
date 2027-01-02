/**
 * One repository with the files `[include]` names, by git 2.53 and by rifty; what each said and left.
 * git is asked where the host's is 2.53, the version rifty follows; elsewhere (CI: 2.56) its answers
 * come from the record taken with it. `RIFTY_RECORD=1` takes the record again, with 2.53 alone.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, expect } from 'vitest';
import { Shell } from '../src/index.ts';
import { ENV, Repo, base, load, native, quote, root, save } from './_host-git.ts';

export { Repo };

beforeAll(() => {
  new Repo(base)
    .mkdir('sub')
    .git('init', '-q', '-b', 'main')
    .write('sub/f', 'x\n')
    .git('add', '.')
    .git('commit', '-qm', 'one');
});

const VERSION = 'git version 2.53.0';
const LIVE = native('/', ['--version']).out.trim() === VERSION;
const RECORDING = process.env.RIFTY_RECORD === '1';
if (RECORDING && !LIVE) throw new Error(`RIFTY_RECORD=1 takes the record with ${VERSION} alone`);
type Taken = { said: Said[]; files: Record<string, string> };
let record: { path: string; cases: Record<string, Taken> } | undefined;

/** The file of git's answers for this test file, by the name of each test. */
export function recordIn(path: string): void {
  const kept = existsSync(path)
    ? JSON.parse(readFileSync(path, 'utf8'))
    : { git: VERSION, cases: {} };
  if (kept.git !== VERSION) throw new Error(`${path}: taken with ${kept.git}, not ${VERSION}`);
  record = { path, cases: RECORDING ? {} : kept.cases };
  afterAll(() => {
    if (!RECORDING || !record) return;
    const cases = Object.fromEntries(
      Object.entries(record.cases).sort(([a], [b]) => (a < b ? -1 : 1)),
    );
    writeFileSync(path, `${JSON.stringify({ git: VERSION, cases }, null, 1)}\n`);
  });
}

/** No user file, no harness setting in a list. */
export const CLEAN = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_COUNT: '0' };
/** The author is the one of the settings. */
export const NOBODY = {
  GIT_AUTHOR_NAME: undefined,
  GIT_AUTHOR_EMAIL: undefined,
  GIT_COMMITTER_NAME: undefined,
  GIT_COMMITTER_EMAIL: undefined,
};

/** One line and what came of it. */
export interface Said {
  readonly line: readonly string[];
  readonly code: number | null;
  readonly out: string;
  readonly err: string;
}

export interface Case {
  /** On the host repository; both sides start from it. */
  setup?: (r: Repo) => unknown;
  /** Path in the repository, or `~/` for HOME: text where `@R@` is the repository, `@H@` HOME, `@L@` the link. */
  files?: Record<string, string>;
  lines: readonly string[][];
  cwd?: string;
  /** `@R@`, `@H@` and `@L@` as in `files`. */
  env?: Record<string, string | undefined>;
  /** From `@L@`, a link to the repository, with PWD that names it. */
  viaLink?: boolean;
}

let serial = 0;
export async function both({
  setup,
  files = {},
  lines,
  cwd = '',
  env = {},
  viaLink = false,
}: Case) {
  const dir = join(root, `i${serial++}`);
  const [host, home, link, back] = ['host', 'home', 'l', 'back'].map((name) => join(dir, name)) as [
    string,
    string,
    string,
    string,
  ];
  cpSync(base, host, { recursive: true, verbatimSymlinks: true });
  mkdirSync(home);
  symlinkSync(host, link);
  setup?.(new Repo(host));
  const config = readFileSync(join(host, '.git/config'), 'utf8');
  const write = (r: string, h: string, l: string) => {
    for (const [path, text] of Object.entries({ '.git/config': config, ...files })) {
      const to = path.startsWith('~/') ? join(home, path.slice(2)) : join(host, path);
      mkdirSync(dirname(to), { recursive: true });
      writeFileSync(to, text.replaceAll('@R@', r).replaceAll('@H@', h).replaceAll('@L@', l));
    }
  };
  write('/r', '/home/u', '/l');
  installMemoryFs();
  load(host, '/r');
  load(home, '/home/u');
  syncMirror().symlinkSync('/r', '/l');
  write(host, home, link);
  const [guestAt, hostAt] = viaLink
    ? [join('/l', cwd), join(link, cwd)]
    : [join('/r', cwd), join(host, cwd)];
  const envOf = (r: string, h: string, l: string) =>
    Object.fromEntries(
      Object.entries(env).map(([key, value]) => [
        key,
        value?.replaceAll('@R@', r).replaceAll('@H@', h).replaceAll('@L@', l),
      ]),
    );
  const given = { ...ENV, HOME: '/home/u', PWD: guestAt, ...envOf('/r', '/home/u', '/l') };
  const shell = new Shell({
    cwd: guestAt,
    env: Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined)) as Record<
      string,
      string
    >,
  });
  // A whole path: `/r` is in `refs/remotes` too.
  const word = (path: string) =>
    new RegExp(`(?<![\\w.-])${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w.-])`, 'g');
  const plain = (text: string, r: string, h: string, l: string) =>
    text.replace(word(l), '@L@').replace(word(r), '@R@').replace(word(h), '@H@');
  const name = expect.getState().currentTestName ?? '';
  const taken = LIVE ? undefined : record?.cases[name];
  if (!LIVE && !taken) throw new Error(`no record of ${name}: RIFTY_RECORD=1 with ${VERSION}`);
  const said: Record<'git' | 'rifty', Said[]> = { git: [], rifty: [] };
  for (const line of lines) {
    if (LIVE) {
      const run = native(hostAt, line, {
        ...CLEAN,
        HOME: home,
        PWD: hostAt,
        ...envOf(host, home, link),
      });
      const [out, err] = [plain(run.out, host, home, link), plain(run.err, host, home, link)];
      said.git.push({ line, code: run.code, out, err });
    }
    const mine = await shell.run(`git ${line.map(quote).join(' ')}`);
    const [myOut = '', myErr = ''] = [mine.stdout, mine.stderr].map((text) =>
      plain(text, '/r', '/home/u', '/l'),
    );
    said.rifty.push({ line, code: mine.exitCode, out: myOut, err: myErr });
  }
  save('/r', back);
  // Each file as written on its side, in the words of the case.
  const kept = (at: string, r: string, h: string, l: string) =>
    Object.fromEntries(
      ['.git/config', ...Object.keys(files)]
        .filter((path) => !path.startsWith('~/'))
        .map((path) => [path, plain(readFileSync(join(at, path), 'utf8'), r, h, l)]),
    );
  // A case whose lines changed differs from its record in them: take it again.
  const git = taken ?? { said: said.git, files: kept(host, host, home, link) };
  if (RECORDING && record) record.cases[name] = git;
  else if (record?.cases[name]) expect(git, `the record of ${name}`).toEqual(record.cases[name]);
  const pair = { git, rifty: { said: said.rifty, files: kept(back, '/r', '/home/u', '/l') } };
  rmSync(dir, { recursive: true, force: true });
  return pair;
}
