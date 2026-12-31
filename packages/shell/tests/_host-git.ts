/**
 * One command line run by the host's git and by rifty's shell on the same repository, and git's
 * reading of both results. `base` is the repository each case starts from; the test file builds it.
 */
import { execFile, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs, resetSyncMirror } from '@riftydev/vfs/internal';
import { afterAll, afterEach } from 'vitest';
import { Shell } from '../src/index.ts';

export const root = mkdtempSync(join(tmpdir(), 'rifty-switch-tree-'));
export const base = join(root, 'base');
// HOME of git here. Else it goes on in the background after a commit, and its lock file is gone while a
// row copies the repository.
writeFileSync(join(root, '.gitconfig'), '[maintenance]\n\tauto = false\n[gc]\n\tauto = 0\n');
export const ENV = {
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_AUTHOR_DATE: '1600000000 +0000',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.com',
  GIT_COMMITTER_DATE: '1600000000 +0000',
};

/** A variable that is `undefined` is unset. */
type Env = Record<string, string | undefined>;

const hosted = (cwd: string, env: Env) =>
  ({
    cwd,
    encoding: 'utf8',
    env: {
      ...ENV,
      PATH: process.env.PATH,
      HOME: root,
      GIT_CONFIG_NOSYSTEM: '1',
      // No detached `maintenance run --auto` after a commit: its `objects/maintenance.lock` comes
      // and goes under `load()`'s walk (ENOENT). Command-scope only; `config --local` unchanged.
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'maintenance.auto',
      GIT_CONFIG_VALUE_0: 'false',
      LC_ALL: 'C',
      // After 2 s of work (a loaded machine) `reset --hard` tells "Updating files" on stderr.
      GIT_PROGRESS_DELAY: '100000',
      GIT_CEILING_DIRECTORIES: root,
      ...env,
    },
  }) as const;
export function native(cwd: string, args: string[], env: Env = {}) {
  const run = spawnSync('git', args, hosted(cwd, env));
  return { code: run.status, out: run.stdout, err: run.stderr };
}
/** Lines that only read, four at a time in one repository. */
export async function nativeReads(cwd: string, lines: readonly string[][]) {
  const said: { code: number; out: string; err: string }[] = [];
  const left = lines.entries();
  const lane = async () => {
    for (const [at, line] of left)
      await new Promise<void>((done) => {
        execFile('git', line, hosted(cwd, { GIT_OPTIONAL_LOCKS: '0' }), (error, out, err) => {
          said[at] = { code: error ? Number(error.code) : 0, out, err };
          done();
        });
      });
  };
  await Promise.all([lane(), lane(), lane(), lane()]);
  return said;
}

const [, major, minor] = /(\d+)\.(\d+)/.exec(native('/', ['--version']).out) ?? [];
/** The host's git is older than 2.56, whose answers rifty gives where the two differ. */
export const older = Number(major) === 2 && Number(minor) < 56;
/** Newer than any git rifty's list of verbs was read from. */
export const newer = Number(major) > 2 || Number(minor) > 56;

/** Host-side setup in a repository copy. */
export class Repo {
  constructor(readonly dir: string) {}
  git(...args: string[]): this {
    const run = native(this.dir, args);
    if (run.code !== 0) throw new Error(`git ${args.join(' ')}: ${run.err}`);
    return this;
  }
  fails(...args: string[]): this {
    if (native(this.dir, args).code === 0) throw new Error(`git ${args.join(' ')} passed`);
    return this;
  }
  write(path: string, text: string): this {
    mkdirSync(join(this.dir, path, '..'), { recursive: true });
    writeFileSync(join(this.dir, path), text);
    return this;
  }
  rm(path: string): this {
    rmSync(join(this.dir, path), { recursive: true });
    return this;
  }
  move(from: string, to: string): this {
    renameSync(join(this.dir, from), join(this.dir, to));
    return this;
  }
  link(target: string, path: string): this {
    symlinkSync(target, join(this.dir, path));
    return this;
  }
  chmod(path: string, mode: number): this {
    chmodSync(join(this.dir, path), mode);
    return this;
  }
  mkdir(path: string): this {
    mkdirSync(join(this.dir, path), { recursive: true });
    return this;
  }
}

afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => resetSyncMirror());

/** Host directory → rifty's memory files, and back for git to read. */
export function load(from: string, to: string): void {
  const fs = syncMirror();
  fs.mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    const [host, guest] = [join(from, name), `${to}/${name}`];
    const stat = lstatSync(host);
    if (stat.isSymbolicLink()) fs.symlinkSync(readlinkSync(host), guest);
    else if (stat.isDirectory()) load(host, guest);
    else {
      fs.writeFileSync(guest, readFileSync(host));
      fs.chmodSync(guest, stat.mode & 0o777);
    }
  }
}
export function save(from: string, to: string): void {
  const fs = syncMirror();
  mkdirSync(to, { recursive: true });
  for (const { name, isSymbolicLink } of fs.readdirSync(from)) {
    const [guest, host] = [`${from}/${name}`, join(to, name)];
    const stat = fs.lstatSync(guest);
    if (isSymbolicLink) symlinkSync(fs.readlinkSync(guest), host);
    else if (stat.isDirectory) save(guest, host);
    else {
      writeFileSync(host, fs.readFileBytesSync(guest));
      chmodSync(host, (stat.mode ?? 0o644) & 0o777);
    }
  }
}

/** Everything a user can lose, as git and the host's files show it. */
export function state(dir: string) {
  const files: string[] = [];
  const walk = (at: string): void => {
    for (const name of readdirSync(join(dir, at)).sort()) {
      const path = at ? `${at}/${name}` : name;
      if (path === '.git') continue;
      const stat = lstatSync(join(dir, path));
      if (stat.isSymbolicLink()) files.push(`${path} -> ${readlinkSync(join(dir, path))}`);
      else if (stat.isDirectory()) {
        files.push(`${path}/`);
        walk(path);
      } else {
        const x = stat.mode & 0o100 ? '*' : '';
        files.push(`${path}${x} ${readFileSync(join(dir, path), 'utf8')}`);
      }
    }
  };
  walk('');
  const read = (...args: string[]) => native(dir, args).out;
  return {
    head: readFileSync(join(dir, '.git/HEAD'), 'utf8'),
    config: read('config', '--local', '--list'),
    refs: read('for-each-ref', '--format=%(refname) %(objectname) %(upstream)'),
    // A merge by its parents: rifty's message can name the branch merged into.
    tip: read('log', '-1', '--format=%T %P'),
    index: read('ls-files', '-s'),
    status: read('status', '--short', '-uall', '--ignored'),
    files,
  };
}

let serial = 0;
/** The line of git's own words as one types it: a word with `(` in quotes. */
export const typed = (line: string): string =>
  line.replace(/\S*[()]\S*/g, (word) => (/['"]/.test(word) ? word : `'${word}'`));

export async function both(setup: (repo: Repo) => void, args: string, cwd = '') {
  const dir = join(root, `c${serial++}`);
  const [host, back] = [join(dir, 'host'), join(dir, 'back')];
  cpSync(base, host, { recursive: true, verbatimSymlinks: true });
  setup(new Repo(host));
  installMemoryFs();
  load(host, '/r');
  const shell = new Shell({ cwd: join('/r', cwd), env: ENV });
  const res = await shell.run(`git ${typed(args)}`);
  const git = native(join(host, cwd), args.split(' '));
  save('/r', back);
  const pair = {
    git: { ...git, ...state(host) },
    rifty: { code: res.exitCode, out: res.stdout, err: res.stderr, ...state(back) },
  };
  rmSync(dir, { recursive: true, force: true });
  return pair;
}

export const quote = (arg: string): string => `'${arg.replaceAll("'", "'\\''")}'`;
/**
 * Each line on the same repository, by the host's git and by rifty. `cols`: rifty's terminal; git
 * answers `COLUMNS` as it does a terminal of that width.
 */
export async function session(
  setup: (r: Repo) => unknown,
  lines: readonly string[][],
  cwd = '',
  env: Env = {},
  cols?: number,
) {
  const dir = join(root, `m${serial++}`);
  const [host, back] = [join(dir, 'host'), join(dir, 'back')];
  cpSync(base, host, { recursive: true, verbatimSymlinks: true });
  setup(new Repo(host));
  installMemoryFs();
  load(host, '/r');
  const shell = new Shell({
    cwd: join('/r', cwd),
    env: { ...ENV, ...env } as Record<string, string>,
  });
  const said: Record<'git' | 'rifty', unknown[]> = { git: [], rifty: [] };
  for (const line of lines) {
    const run = native(join(host, cwd), line, cols ? { ...env, COLUMNS: `${cols}` } : env);
    // The usage under an error went to stdout before git 2.56.
    const late = run.code === 129 && run.err !== '' && run.out.startsWith('usage: ');
    const { code } = run;
    const [out, err] = late ? ['', run.err + run.out] : [run.out, run.err];
    // git prints its whole option table after the synopsis.
    const [table, none] = [/\n\n {4}-[\s\S]*$/, '\n'];
    said.git.push({
      line,
      code,
      out: out.replace(table, none),
      err: err.replace(table, none).replaceAll(host, '/r'),
    });
    const mine = await shell.run(
      `git ${line.map(quote).join(' ')}`,
      cols ? { isTTY: true, cols } : {},
    );
    said.rifty.push({ line, code: mine.exitCode, out: mine.stdout, err: mine.stderr });
  }
  save('/r', back);
  const pair = {
    git: { said: said.git, ...state(host) },
    rifty: { said: said.rifty, ...state(back) },
  };
  rmSync(dir, { recursive: true, force: true });
  return pair;
}
