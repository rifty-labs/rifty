/**
 * Opt-in: ordinary install sequences (`fixtures/npm-sequences.ts`) by npm 11.21.3, by another
 * checkout of rifty and by this one, over one snapshot of the live registry. Judges any change of
 * the installer: this checkout must do nothing worse than the other.
 *
 *     RIFTY_NPM_SEQUENCES=<work dir> RIFTY_NPM_BASE=<checkout of main, installed> \
 *       pnpm vitest run npm-sequences.opt-in
 *
 * Each run works for about a minute and keeps its results by commit in the work dir: repeat it
 * until none are left (`RIFTY_NPM_PART=1/2` and `2/2` run side by side). The numbers and both
 * lists go to `<work dir>/report.md`. All run with `--ignore-scripts`: npm's scripts would build
 * native code on the host.
 */
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { NPMJS, serveSnapshot } from './fixtures/npm-registry-snapshot.ts';
import { SEQUENCES, type Sequence } from './fixtures/npm-sequences.ts';

const { RIFTY_NPM_SEQUENCES: WORK = '', RIFTY_NPM_BASE = '' } = process.env;
const [PART, PARTS] = (process.env.RIFTY_NPM_PART ?? '1/1').split('/').map(Number) as [
  number,
  number,
];
const BUDGET_MS = 50_000;

type Engine = 'npm' | 'base' | 'here';
/** The lock the project comes with. */
const STARTS = ['no lock', "npm's lock", "main's lock"] as const;
type Start = (typeof STARTS)[number];
interface Task {
  readonly engine: Engine;
  readonly sequence: Sequence;
  readonly start: Start;
}
/** `path → name@version` of what is there; a package for one platform only is left out. */
type Tree = Record<string, string>;
interface State {
  readonly step: string;
  readonly ok: boolean;
  readonly output: string;
  /** The ranges in package.json. */
  readonly saved: Tree;
  readonly tree: Tree;
  readonly bins: Record<string, string>;
  readonly lockTree: Tree;
}
interface Result {
  readonly states: readonly State[];
  readonly firstLock: string | null;
  /** What real `npm ci` says of the last lock: '' takes it. */
  readonly npmCi: string;
}
/** The project as each engine keeps it. */
interface Project {
  read(path: string): Promise<string | null>;
  write(path: string, text: string): Promise<void>;
  list(path: string): Promise<readonly string[]>;
  /** The package a launcher in `.bin` runs. */
  owner(name: string): Promise<string>;
  run(line: string): Promise<{ ok: boolean; output: string }>;
  dispose(): Promise<void>;
}

/** By a twin: the packages it stands beside. */
const TWINS: Readonly<Record<string, readonly string[]>> = {
  'esbuild-wasm': ['esbuild'],
  'lightningcss-wasm': ['lightningcss'],
  sass: ['sass-embedded'],
  bcryptjs: ['bcrypt'],
  '@rollup/wasm-node': ['rollup'],
};
const TWIN = new RegExp(`^(.*node_modules/)(${Object.keys(TWINS).join('|')})(?:/|$)`, 'u');
const BIN_OWNER = /\.\.\/((?:@[^/]+\/)?[^/]+)\//u;
const isForPlatform = ({ os, cpu, libc }: { os?: unknown; cpu?: unknown; libc?: unknown }) =>
  Boolean(os ?? cpu ?? libc);

let scratch = '';
let origin = '';

async function npmProject(): Promise<Project> {
  const cwd = await mkdtemp(join(scratch, 'npm-'));
  const at = (path: string) => join(cwd, path);
  const env = {
    PATH: process.env.PATH,
    HOME: scratch,
    npm_config_registry: origin,
    npm_config_cache: join(WORK, 'npm-cache'),
    npm_config_update_notifier: 'false',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
  };
  return {
    read: (path) => readFile(at(path), 'utf8').catch(() => null),
    write: (path, text) => writeFile(at(path), text),
    list: (path) => readdir(at(path)).catch(() => []),
    owner: async (name) =>
      BIN_OWNER.exec(await readlink(at(`node_modules/.bin/${name}`)))?.[1] ?? '?',
    run: (line) =>
      new Promise((done) =>
        execFile('/bin/sh', ['-c', line], { cwd, env, timeout: 120_000 }, (error, out, err) =>
          done({ ok: error === null, output: `${out}${err}` }),
        ),
      ),
    dispose: () => rm(cwd, { recursive: true, force: true }),
  };
}

async function riftyProject(checkout: string, tier: 'coi' | 'no-coi'): Promise<Project> {
  const load = (path: string) => import(/* @vite-ignore */ join(checkout, 'packages', path));
  const [{ RegistryClient }, { Shell }, { MemoryVfs }, glue, fixture] = await Promise.all([
    load('npm-client/src/index.ts'),
    load('shell/src/index.ts'),
    load('vfs/src/index.ts'),
    load('workbench/src/glue/npm-shell-command.ts'),
    load('workbench/src/glue/npm-shell-command.test-fixture.ts'),
  ]);
  const vfs = new MemoryVfs();
  await vfs.mkdir('/app', { recursive: true });
  const deps = { vfs, registry: new RegistryClient({ baseUrl: origin }), runtimeTier: tier };
  const packageAcquisitionAuthority = fixture.createTestNpmPackageAcquisitionAuthority(deps);
  const shell = new Shell({ cwd: '/app' });
  shell.registerCommand(
    'npm',
    glue.createNpmShellCommand({ ...deps, packageAcquisitionAuthority }),
  );
  const at = (path: string) => `/app/${path}`;
  const read = async (path: string): Promise<string | null> =>
    (await vfs.exists(at(path))) ? await vfs.readFileText(at(path)) : null;
  return {
    read,
    write: (path, text) => vfs.writeFile(at(path), text),
    list: async (path) =>
      (await vfs.exists(at(path)))
        ? (await vfs.readdir(at(path))).map((entry: string | { name: string }) =>
            typeof entry === 'string' ? entry : entry.name,
          )
        : [],
    owner: async (name) =>
      BIN_OWNER.exec(await vfs.readlink(at(`node_modules/.bin/${name}`)))?.[1] ?? '?',
    run: async (line) => {
      const { exitCode, stdout, stderr } = await shell.run(line);
      await packageAcquisitionAuthority.quiesce();
      return { ok: exitCode === 0, output: `${stdout}${stderr}` };
    },
    dispose: () => shell.dispose(),
  };
}

async function treeOf(project: Project, dir = 'node_modules', tree: Tree = {}): Promise<Tree> {
  const names = await project.list(dir);
  const scoped = await Promise.all(
    names
      .filter((name) => !name.startsWith('.'))
      .map(async (name) =>
        name.startsWith('@')
          ? (await project.list(`${dir}/${name}`)).map((inner) => `${name}/${inner}`)
          : [name],
      ),
  );
  await Promise.all(
    scoped.flat().map(async (name) => {
      const path = `${dir}/${name}`;
      const manifest = JSON.parse((await project.read(`${path}/package.json`)) ?? '{}');
      if (isForPlatform(manifest)) return;
      tree[path] = `${manifest.name}@${manifest.version}`;
      await treeOf(project, `${path}/node_modules`, tree);
    }),
  );
  return tree;
}

const lockTreeOf = (lock: string | null): Tree =>
  Object.fromEntries(
    Object.entries<{ version?: string }>(lock === null ? {} : JSON.parse(lock).packages)
      .filter(([path, entry]) => path !== '' && !isForPlatform(entry as object))
      .map(([path, entry]) => [path, String(entry.version)]),
  );

async function follow({ engine, sequence, start }: Task): Promise<Result> {
  const { dependencies, devDependencies, steps, tier = 'coi' } = sequence;
  const project = await (engine === 'npm'
    ? npmProject()
    : riftyProject(engine === 'base' ? RIFTY_NPM_BASE : resolve('.'), tier));
  try {
    await project.write(
      'package.json',
      JSON.stringify({ name: 'app', version: '1.0.0', dependencies, devDependencies }, null, 2),
    );
    if (start !== 'no lock') {
      const from = start === "npm's lock" ? 'npm' : 'base';
      const { firstLock } = await resultOf({ engine: from, sequence, start: 'no lock' });
      if (firstLock) await project.write('package-lock.json', firstLock.replaceAll(NPMJS, origin));
    }
    let firstLock: string | null = null;
    const states: State[] = [];
    for (const step of ['npm install', ...steps, 'npm install']) {
      if (step.startsWith('- ')) {
        const manifest = JSON.parse((await project.read('package.json')) as string);
        for (const map of [manifest.dependencies, manifest.devDependencies])
          delete map?.[step.slice(2)];
        await project.write('package.json', JSON.stringify(manifest, null, 2));
      }
      const { ok, output } = await project.run(
        `${step.startsWith('- ') ? 'npm install' : step} --ignore-scripts`,
      );
      const lock = (await project.read('package-lock.json'))?.replaceAll(origin, NPMJS) ?? null;
      firstLock ??= states.length === 0 ? lock : null;
      const bins: Record<string, string> = {};
      for (const name of await project.list('node_modules/.bin'))
        bins[name] = await project.owner(name);
      const tree = await treeOf(project);
      const after = JSON.parse((await project.read('package.json')) as string);
      states.push({
        step,
        ok,
        output: ok ? '' : output.replaceAll(origin, NPMJS).slice(-600),
        saved: { ...after.dependencies, ...after.devDependencies, ...after.optionalDependencies },
        tree,
        bins,
        lockTree: lockTreeOf(lock),
      });
    }
    return { states, firstLock, npmCi: await npmTakes(project) };
  } finally {
    await project.dispose();
  }
}

async function npmTakes(project: Project): Promise<string> {
  const npm = await npmProject();
  try {
    for (const file of ['package.json', 'package-lock.json']) {
      const text = await project.read(file);
      if (text === null) return `no ${file}`;
      await npm.write(file, text);
    }
    const { ok, output } = await npm.run('npm ci --dry-run');
    return ok ? '' : (/(?:Missing|Invalid): .*/u.exec(output)?.[0] ?? output.slice(0, 200));
  } finally {
    await npm.dispose();
  }
}

/** A result belongs to the commit that gave it. */
function labelOf(engine: Engine): string {
  if (engine === 'npm') return 'npm';
  const cwd = engine === 'base' ? RIFTY_NPM_BASE : '.';
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  if (git('status', '--porcelain', 'packages')) throw new Error(`${cwd}: commit packages first`);
  return git('rev-parse', '--short=12', 'HEAD');
}
const labels = new Map<Engine, string>();
const fileOf = ({ engine, sequence, start }: Task) => {
  if (!labels.has(engine)) labels.set(engine, labelOf(engine));
  const name = `${sequence.name} ${start}`.replace(/[^\w.-]+/gu, '-');
  return join(WORK, labels.get(engine)!, `${name}.json`);
};
const running = new Map<string, Promise<Result>>();
async function resultOf(task: Task): Promise<Result> {
  const file = fileOf(task);
  if (existsSync(file)) return JSON.parse(await readFile(file, 'utf8'));
  if (!running.has(file)) running.set(file, record(task, file));
  return await running.get(file)!;
}
async function record(task: Task, file: string): Promise<Result> {
  const result = await follow(task);
  await mkdir(join(file, '..'), { recursive: true });
  const partial = `${file}.${process.pid}`;
  await writeFile(partial, JSON.stringify(result));
  await rename(partial, file);
  return result;
}

/** npm's entries `mine` lacks or has otherwise. */
const lacks = (npm: Tree, mine: Tree) =>
  Object.keys(npm).filter((path) => !Object.hasOwn(mine, path) || mine[path] !== npm[path]);
/** What `mine` has beside npm's and beside the packages a twin of rifty's stands in for. */
const extras = (npm: Tree, mine: Tree) =>
  Object.keys(mine).filter((path) => {
    const [, dir = '', name = ''] = TWIN.exec(path) ?? [];
    return (
      !Object.hasOwn(npm, path) &&
      !(TWINS[name] ?? []).some(
        (of) => dir.endsWith(`/${of}/node_modules/`) || Object.hasOwn(npm, `${dir}${of}`),
      )
    );
  });
const some = (label: string, paths: readonly string[], tree: Tree) =>
  paths.length
    ? [
        `${label}: ${paths.slice(0, 4).map((path) => `${path} ${tree[path] ?? ''}`)} (${paths.length})`,
      ]
    : [];

/** Where `here` fails or is further from npm than `base` is. Once the base fails a step it goes on
 * from another project than npm, so the rest is not compared. */
function worse(npm: Result, base: Result, here: Result): string[] {
  const fails = base.states.findIndex(({ ok }) => !ok);
  const failed = fails === -1 ? npm.states.length : fails;
  const found = npm.states
    .slice(0, failed)
    .flatMap(({ saved, tree, bins, lockTree, ...at }, index) => {
      const [was, is] = [base.states[index]!, here.states[index]!];
      if (!at.ok) return is.ok && !was.ok ? [`${index + 1} ${at.step}: npm fails`] : [];
      const step = `${index + 1} ${at.step}`;
      if (!is.ok) return [`${step}: fails: ${is.output}`];
      const more = (list: typeof lacks, theirs: Tree, before: Tree, now: Tree) => {
        const known = new Set(list(theirs, before));
        return list(theirs, now).filter((path) => !known.has(path));
      };
      return [
        ...some('saves another range', more(lacks, saved, was.saved, is.saved), is.saved),
        ...some('tree lacks', more(lacks, tree, was.tree, is.tree), tree),
        ...some('tree has extra', more(extras, tree, was.tree, is.tree), is.tree),
        ...some('command differs', more(lacks, bins, was.bins, is.bins), bins),
        ...some('extra command', more(extras, bins, was.bins, is.bins), is.bins),
        ...some('lock lacks', more(lacks, lockTree, was.lockTree, is.lockTree), lockTree),
      ].map((text) => `${step}: ${text}`);
    });
  const refused =
    fails === -1 && base.npmCi === '' && here.npmCi !== '' ? [`npm ci refuses: ${here.npmCi}`] : [];
  return [...found, ...refused];
}

/** Paths `node_modules` and the lock say differently of. */
const undescribed = ({ tree, lockTree }: State) =>
  [...new Set([...Object.keys(tree), ...Object.keys(lockTree)])].filter(
    (path) => tree[path]?.slice(tree[path].lastIndexOf('@') + 1) !== lockTree[path],
  );

/** Where the lock does not say what is in `node_modules`, and npm's does. */
const misdescribed = (npm: Result, here: Result): string[] =>
  here.states.flatMap((state, index) => {
    if (!state.ok) return [];
    const theirs = new Set(undescribed(npm.states[index]!));
    return some(
      `${index + 1} ${state.step}: the lock and node_modules differ`,
      undescribed(state).filter((path) => !theirs.has(path)),
      state.tree,
    );
  });

/** The first thing in which a result is not npm's; '' if none. Extra copies are not counted. */
function unlike(npm: Result, mine: Result): string {
  for (const [index, theirs] of npm.states.entries()) {
    const state = mine.states[index]!;
    const at = `${index + 1} ${theirs.step}: `;
    if (state.ok !== theirs.ok) return `${at}${state.ok ? 'npm fails' : state.output}`;
    const [first] = [
      ...some('saves another range', lacks(theirs.saved, state.saved), state.saved),
      ...some('tree lacks', lacks(theirs.tree, state.tree), theirs.tree),
      ...some('command differs', lacks(theirs.bins, state.bins), theirs.bins),
    ];
    if (first) return `${at}${first}`;
  }
  return '';
}

const tasksOf = (sequence: Sequence): Task[] => [
  { engine: 'npm', sequence, start: 'no lock' },
  ...(['base', 'here'] as const).flatMap((engine) =>
    STARTS.map((start) => ({ engine, sequence, start })),
  ),
];

async function report(): Promise<string[]> {
  const bad: string[] = [];
  const differs: string[] = [];
  const like = { base: 0, here: 0 };
  const taken = { base: 0, here: 0 };
  const through = { base: 0, here: 0 };
  let count = 0;
  for (const sequence of SEQUENCES) {
    const npm = await resultOf({ engine: 'npm', sequence, start: 'no lock' });
    for (const start of STARTS) {
      const base = await resultOf({ engine: 'base', sequence, start });
      const here = await resultOf({ engine: 'here', sequence, start });
      const name = `${sequence.name} (${start})`;
      count += 1;
      for (const [engine, result] of Object.entries({ base, here }) as ['base', Result][]) {
        const difference = unlike(npm, result);
        if (difference === '') like[engine] += 1;
        else if ((engine as Engine) === 'here') differs.push(`${name}: ${difference}`);
        if (result.npmCi === '') taken[engine] += 1;
        if (result.states.every(({ ok }, index) => ok || !npm.states[index]!.ok))
          through[engine] += 1;
      }
      const found = [...worse(npm, base, here), ...misdescribed(npm, here)];
      bad.push(...found.map((text) => `${name}: ${text}`));
    }
  }
  const line = (text: string) => `- ${text.replace(/\s+/gu, ' ')}`;
  const text = [
    `Sequences: ${count} (${SEQUENCES.length} projects × ${STARTS.join(', ')})`,
    `No step fails that npm does: base ${through.base}, here ${through.here}`,
    `As npm at every step: base ${like.base}, here ${like.here}`,
    `Real npm ci takes the last lock: base ${taken.base}, here ${taken.here}`,
    `## Worse than the base (${bad.length})`,
    ...bad.map(line),
    `## Not as npm here (${differs.length})`,
    ...differs.map(line),
  ];
  writeFileSync(join(WORK, 'report.md'), `${text.join('\n')}\n`);
  return bad;
}

it.runIf(WORK)(
  'no sequence ends worse than on the base',
  async () => {
    expect(execFileSync('npm', ['-v'], { encoding: 'utf8' }).trim()).toBe('11.21.3');
    process.umask(0o022);
    scratch = await mkdtemp(join(tmpdir(), 'npm-sequences-'));
    const registry = await serveSnapshot(join(WORK, 'registry'));
    origin = registry.origin;
    try {
      const all = SEQUENCES.flatMap(tasksOf);
      const mine = SEQUENCES.filter((_, index) => index % PARTS === PART - 1).flatMap(tasksOf);
      // What a new commit here leaves valid comes first.
      mine.sort((a, b) => Number(a.engine === 'here') - Number(b.engine === 'here'));
      const until = Date.now() + BUDGET_MS;
      const queue = mine.values();
      const worker = async () => {
        for (const task of queue) {
          if (Date.now() > until) break;
          await resultOf(task);
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      const left = all.filter((task) => !existsSync(fileOf(task))).length;
      expect(left, 'results left: run again').toBe(0);
      expect(await report()).toEqual([]);
    } finally {
      registry.close();
      await rm(scratch, { recursive: true, force: true });
    }
  },
  600_000,
);
