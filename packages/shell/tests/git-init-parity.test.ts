/**
 * `git init` over every `.git` a torn or hand-edited repository can hold, by git 2.53 and by rifty:
 * what each said, what it wrote (HEAD, the directories) and what it left (a user setting, HEAD on
 * another branch). git 2.53 tells a new repository by its HEAD. git is asked where the host's is
 * 2.53; elsewhere (CI: 2.56) its answers come from the record taken with it. `RIFTY_RECORD=1` takes
 * the record again, with 2.53 alone.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { afterAll, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { ENV, load, native, quote, root, save } from './_host-git.ts';

const VERSION = 'git version 2.53.0';
const LIVE = native('/', ['--version']).out.trim() === VERSION;
const RECORDING = process.env.RIFTY_RECORD === '1';
if (RECORDING && !LIVE) throw new Error(`RIFTY_RECORD=1 takes the record with ${VERSION} alone`);
const RECORD = join(import.meta.dirname, 'fixtures/git-init-parity.json');
const record = existsSync(RECORD)
  ? (JSON.parse(readFileSync(RECORD, 'utf8')) as { git: string; cases: Record<string, unknown> })
  : { git: VERSION, cases: {} };
if (record.git !== VERSION) throw new Error(`${RECORD}: taken with ${record.git}, not ${VERSION}`);
const taken: Record<string, unknown> = RECORDING ? {} : record.cases;
afterAll(() => {
  if (!RECORDING) return;
  const cases = Object.fromEntries(Object.entries(taken).sort(([a], [b]) => (a < b ? -1 : 1)));
  writeFileSync(RECORD, `${JSON.stringify({ git: VERSION, cases }, null, 2)}\n`);
});

/** git's default branch is rifty's: its `master` hint is not this matrix's question. */
const BRANCH = {
  GIT_CONFIG_COUNT: '2',
  GIT_CONFIG_KEY_1: 'init.defaultBranch',
  GIT_CONFIG_VALUE_1: 'main',
};
const USER_CONFIG = '[core]\n\trepositoryformatversion = 0\n[user]\n\tname = Keep\n';
/** Every setting git makes in a new repository, the other way round; then what it leaves. */
const TURNED_CONFIG =
  '[core]\n\trepositoryformatversion = 1\n\tfilemode = false\n\tbare = true\n' +
  '\tlogallrefupdates = false\n\tignorecase = true\n[user]\n\tname = Keep\n';
const HEADS = { other: 'ref: refs/heads/other\n', absent: null, garbage: 'garbage\n' } as const;

interface Layout {
  readonly config: boolean | 'turned';
  readonly head: keyof typeof HEADS;
  readonly dirs: boolean;
}
const LAYOUTS: (Layout | null)[] = [null];
for (const config of [true, false])
  for (const head of Object.keys(HEADS) as (keyof typeof HEADS)[])
    for (const dirs of [true, false]) LAYOUTS.push({ config, head, dirs });
for (const dirs of [true, false]) LAYOUTS.push({ config: 'turned', head: 'absent', dirs });

const configOf = (layout: Layout) => (layout.config === 'turned' ? TURNED_CONFIG : USER_CONFIG);

function build(dir: string, layout: Layout | null): void {
  mkdirSync(dir, { recursive: true });
  if (layout === null) return;
  const git = join(dir, '.git');
  mkdirSync(git);
  if (layout.config) writeFileSync(join(git, 'config'), configOf(layout));
  const head = HEADS[layout.head];
  if (head !== null) writeFileSync(join(git, 'HEAD'), head);
  if (layout.dirs)
    for (const sub of ['objects/info', 'objects/pack', 'refs/heads', 'refs/tags'])
      mkdirSync(join(git, sub), { recursive: true });
}

/**
 * What git reads of the repository left at `dir`; of a new one (no `HEAD` before) also each setting
 * git makes.
 */
function left(dir: string, fresh: boolean) {
  const git = join(dir, '.git');
  const read = (...args: string[]) => {
    const run = native(dir, args);
    return `${String(run.code)} ${run.out.trim()}`;
  };
  return {
    head: existsSync(join(git, 'HEAD')) ? readFileSync(join(git, 'HEAD'), 'utf8') : null,
    userName: read('config', '--local', 'user.name'),
    ...(fresh && {
      core: Object.fromEntries(
        ['repositoryformatversion', 'filemode', 'bare', 'logallrefupdates'].map((key) => [
          key,
          read('config', '--local', '--get-all', `core.${key}`),
        ]),
      ),
      ignoresCase: read('config', '--local', '--type=bool', '--default=false', 'core.ignorecase'),
    }),
    symbolicHead: read('symbolic-ref', '-q', 'HEAD'),
    dirs: ['objects', 'refs/heads', 'refs/tags']
      .filter((sub) => existsSync(join(git, sub)))
      .join(' '),
  };
}

const LINES: readonly (readonly string[][])[] = [
  [['init']],
  [['init', '-b', 'x']],
  [['init'], ['init']],
];
let serial = 0;

for (const layout of LAYOUTS)
  for (const lines of LINES) {
    const name = `${layout === null ? 'no .git' : `config ${layout.config === 'turned' ? 'turned' : layout.config ? 'yes' : 'no'}, HEAD ${layout.head}, objects+refs ${layout.dirs ? 'yes' : 'no'}`} | ${lines.map((line) => `git ${line.join(' ')}`).join('; ')}`;
    const fresh = layout === null || layout.head === 'absent';
    it(name, async () => {
      const dir = join(root, `init${String(serial++)}`);
      const [host, back] = [join(dir, 'host'), join(dir, 'back')];
      build(host, layout);
      installMemoryFs();
      load(host, '/r');
      const shell = new Shell({ cwd: '/r', env: ENV });
      const rifty = [];
      for (const line of lines) {
        const res = await shell.run(`git ${line.map(quote).join(' ')}`);
        rifty.push({ code: res.exitCode, out: res.stdout, err: res.stderr });
      }
      save('/r', back);
      const mine = { said: rifty, ...left(back, fresh) };
      const kept = layout?.config ? readFileSync(join(back, '.git/config'), 'utf8') : undefined;
      if (LIVE) {
        const said = lines.map((line) => {
          const run = native(host, [...line], BRANCH);
          return {
            code: run.code,
            out: run.out.replaceAll(host, '/r'),
            err: run.err.replaceAll(host, '/r'),
          };
        });
        taken[name] = { said, ...left(host, fresh) };
      }
      rmSync(dir, { recursive: true, force: true });
      expect(taken[name], `no record of ${name}`).toBeDefined();
      if (!layout?.config) {
        expect(mine).toEqual(taken[name]);
        return;
      }
      expect(kept).toBe(configOf(layout));
      // Declared (backlog `shell/git-status-other-forms`): git sets `core.*` in a `config` that is
      // there, rifty leaves the file. All else as git; a row that stops differing is no longer declared.
      const { core, ...rest } = mine;
      const { core: gitCore, ...gitRest } = taken[name] as typeof mine;
      expect(rest).toEqual(gitRest);
      if (fresh) expect(core).not.toEqual(gitCore);
    });
  }
