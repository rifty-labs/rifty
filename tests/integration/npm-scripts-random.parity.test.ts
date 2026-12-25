/**
 * Random sequences of installs whose scripts write, look at the commands beside them and fail: npm
 * 11.21.3 and rifty, with and without COI, step by step in one project each. Compared after every
 * step: exit code, every file below node_modules, whose each command is, npm's record of the tree,
 * what the lock has where, and package.json.
 *
 * `RIFTY_NPM_SCRIPTS_SEEDS=100-300` takes other projects.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  type NpmBesideRifty,
  type Outcome,
  type Published,
  npmBesideRifty,
} from './fixtures/npm-beside-rifty.ts';
import { VERSIONS, nameOf, random, text } from './fixtures/npm-random.ts';

const [FIRST, LAST] = (process.env.RIFTY_NPM_SCRIPTS_SEEDS ?? '1-16').split('-').map(Number) as [
  number,
  number,
];
const STEPS = 7;
// Hang guard: a project is up to nine npm processes.
vi.setConfig({ testTimeout: 90_000 });

/**
 * The project has each of them in one of `VERSIONS`. The first three may need some of the next three
 * in one of `INSIDE`, and then have it inside: npm has one place for everything. A command has one
 * owner at a time (ADR-0633 tells where rifty differs for more); it may go to a new dependency.
 */
const PACKAGES = 7;
const NEEDY = 3;
const NEEDED = [3, 4, 5];
const INSIDE = ['3.0.0', '3.1.0'];
const heirOf = (seed: number, at: number) => `s${seed}-heir${at}`;

function publish(seed: number): Published {
  const { chance, pick } = random(seed);
  const published: Record<string, Record<string, object>> = {};
  const scriptsOf = (name: string, mayFail: boolean) => ({
    ...(chance(0.5) && {
      preinstall: `ls -A ${name.startsWith('@') ? '../../.bin' : '../.bin'} > seen.txt 2>&1 || true`,
    }),
    ...(chance(0.4) && { install: mayFail && chance(0.5) ? 'exit 6' : 'true' }),
    ...(chance(0.3) && { postinstall: 'echo built >> index.js' }),
  });
  for (let at = 0; at < PACKAGES; at++) {
    const name = nameOf(seed, at);
    const command = { [`run${at}`]: 'index.js' };
    const ofVersion = (version: string) => {
      const dependencies: Record<string, string> = {};
      if (at < NEEDY)
        for (const other of NEEDED)
          if (chance(0.5)) dependencies[nameOf(seed, other)] = pick(INSIDE);
      const gives = at < NEEDY && version !== '1.0.0' && chance(0.4);
      if (gives) dependencies[heirOf(seed, at)] = '1.0.0';
      return {
        dependencies,
        ...(!gives && chance(0.8) && { bin: command }),
        scripts: scriptsOf(name, version !== '1.0.0'),
      };
    };
    const versions = NEEDED.includes(at) ? [...INSIDE, ...VERSIONS] : VERSIONS;
    published[name] = Object.fromEntries(versions.map((version) => [version, ofVersion(version)]));
    const heir = heirOf(seed, at);
    published[heir] = { '1.0.0': { bin: command, scripts: scriptsOf(heir, false) } };
  }
  return published;
}

type Tree = { packages: Record<string, { version?: string; integrity?: string }> };
/** What is where. The other fields of a lock are no matter of scripts. */
const packagesOf = (lock: unknown) =>
  Object.fromEntries(
    Object.entries((lock as Tree | null)?.packages ?? {})
      .filter(([path]) => path !== '')
      .map(([path, { version, integrity }]) => [path, `${version} ${integrity}`]),
  );

/** What scripts saw: names moved aside carry a hash, `.tool-Jx0dK3aP`. */
const seen = (files: Outcome['installed']) =>
  Object.fromEntries(
    Object.entries(files).map(([path, content]) => [
      path,
      path.endsWith('/seen.txt') ? content.replace(/^(\..+)-\w{8}$/gm, '$1-#') : content,
    ]),
  );

const withoutCommands = (files: Outcome['installed']) =>
  Object.fromEntries(Object.entries(files).filter(([path]) => !path.includes('/.bin/')));

const stateOf = ({ code, own, installed, commands, record }: Outcome) => ({
  code,
  packageJson: own['package.json'],
  lock: packagesOf(JSON.parse(own['package-lock.json'] ?? 'null')),
  installed: seen(installed),
  commands,
  record: packagesOf(record),
});

let beside: NpmBesideRifty;
const seeds = Array.from({ length: LAST - FIRST + 1 }, (_, at) => FIRST + at);
// The failed install takes away a command inside a replaced package.
if (process.env.RIFTY_NPM_SCRIPTS_SEEDS === undefined) seeds.push(25);

beforeAll(async () => {
  beside = await npmBesideRifty(Object.assign({}, ...seeds.map(publish)));
});
afterAll(() => beside.close());

it.each(seeds)('project %i', async (seed) => {
  const { chance, pick } = random(seed + 0.5);
  const npm = await beside.npmProject();
  const rifty = await beside.riftyProject(seed % 2 ? 'coi' : 'no-coi');
  const write = (files: Record<string, string>) =>
    Promise.all([npm.write(files), rifty.write(files)]);
  const names = Array.from({ length: PACKAGES }, (_, at) => nameOf(seed, at));
  const dependencies = Object.fromEntries(names.map((name) => [name, '1.0.0']));
  await write({ 'package.json': text({ name: 'app', version: '1.0.0', dependencies }) });
  const done: string[] = [];
  let files: string[] = [];
  let commands: Outcome['commands'] = {};
  for (let step = 0; step < STEPS; step++) {
    const entries = files.filter((path) => path.endsWith('/index.js'));
    if (entries.length > 0 && chance(0.3)) {
      const edited = `${pick(entries).slice(0, -'index.js'.length)}by-hand.txt`;
      await write({ [edited]: `${step}\n` });
      done.push(`edit ${edited}`);
    }
    if (chance(0.3)) {
      await rifty.reopen();
      done.push('reload');
    }
    const line =
      step > 0 && chance(0.2)
        ? `npm uninstall ${pick(names.filter((_, at) => !NEEDED.includes(at)))}`
        : step === 0 || chance(0.1)
          ? 'npm install'
          : `npm install ${pick(names)}@${pick(VERSIONS)}${chance(0.2) ? ` ${pick(names)}@${pick(VERSIONS)}` : ''}`;
    done.push(line);
    const putBack = await npm.keep();
    const [real, ours] = [await npm.run(line), await rifty.run(line)];
    const about = `${done.join('\n')}\nrifty: ${ours.output.slice(-600)}`;
    const [theirs, state] = [stateOf(real), stateOf(ours)];
    if (real.code !== 0) {
      // npm's rollback leaves a new command as a link to nothing and loses those of packages inside
      // the failed one. rifty has the commands of before; both go on from there.
      await putBack();
      Object.assign(theirs, { commands });
      theirs.installed = withoutCommands(theirs.installed);
      state.installed = withoutCommands(state.installed);
    }
    expect(state, about).toEqual(theirs);
    ({ commands } = state);
    files = Object.keys(real.installed);
  }
});
