/**
 * Random trees with `file:` directories that need other versions than the root, commands to files a
 * package has or lacks and install scripts; between installs a command or what it runs goes, a
 * version changes, rifty reloads. npm 11.21.3 and rifty, with and without COI, step by step in one
 * project each: every file, whose each command is, npm's record, and that record against the disk.
 *
 * `RIFTY_NPM_LINKS_SEEDS=100-300` takes other projects.
 */
import { posix } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  type NpmBesideRifty,
  type Published,
  npmBesideRifty,
} from './fixtures/npm-beside-rifty.ts';
import { random, text } from './fixtures/npm-random.ts';
import { recordMatchesDisk, stateOf } from './fixtures/npm-tree-state.ts';

const [FIRST, LAST] = (process.env.RIFTY_NPM_LINKS_SEEDS ?? '1-12').split('-').map(Number) as [
  number,
  number,
];
const STEPS = 5;
const PACKAGES = 4;
const VERSIONS = ['1.0.0', '2.0.0'];
const DIRS = ['a', 'b'];
// Hang guard: a project is up to ten npm processes.
vi.setConfig({ testTimeout: 90_000 });

const nameOf = (seed: number, at: number) => `l${seed}-q${at}`;

function publish(seed: number): Published {
  const { chance, pick } = random(seed);
  const published: Record<string, Record<string, object>> = {};
  for (let at = 0; at < PACKAGES; at++) {
    const ofVersion = () => ({
      ...(chance(0.7) && { bin: { [`c${at}`]: pick(['index.js', 'missing.js']) } }),
      ...(chance(0.3) && { scripts: { postinstall: 'echo built >> index.js' } }),
      // One may need the last one: then it is nested where versions differ.
      ...(at < PACKAGES - 1 &&
        chance(0.3) && { dependencies: { [nameOf(seed, PACKAGES - 1)]: pick(VERSIONS) } }),
    });
    published[nameOf(seed, at)] = Object.fromEntries(VERSIONS.map((v) => [v, ofVersion()]));
  }
  return published;
}

let beside: NpmBesideRifty;
const seeds = Array.from({ length: LAST - FIRST + 1 }, (_, at) => FIRST + at);
beforeAll(async () => {
  beside = await npmBesideRifty(Object.assign({}, ...seeds.map(publish)));
});
afterAll(() => beside?.close());

it.each(seeds)('project %i', async (seed) => {
  const { chance, pick } = random(seed + 0.5);
  const names = Array.from({ length: PACKAGES }, (_, at) => nameOf(seed, at));
  const someOf = () =>
    Object.fromEntries(names.filter(() => chance(0.5)).map((name) => [name, pick(VERSIONS)]));
  const manifests: Record<string, Record<string, unknown>> = {
    'package.json': { name: 'app', version: '1.0.0', dependencies: {} },
  };
  for (const dir of DIRS)
    if (dir === 'a' || chance(0.5)) {
      manifests[`libs/${dir}/package.json`] = {
        name: dir,
        version: '1.0.0',
        dependencies: someOf(),
      };
      Object.assign(manifests['package.json']!.dependencies!, { [dir]: `file:libs/${dir}` });
    }
  Object.assign(manifests['package.json']!.dependencies!, someOf());
  const npm = await beside.npmProject();
  const rifty = await beside.riftyProject(seed % 2 ? 'coi' : 'no-coi');
  const write = (files: Record<string, string>) =>
    Promise.all([npm.write(files), rifty.write(files)]);
  const both = (line: string) => Promise.all([npm.run(line), rifty.run(line)]);
  const writeManifests = () =>
    write(Object.fromEntries(Object.entries(manifests).map(([path, json]) => [path, text(json)])));
  await writeManifests();
  const done: string[] = [];
  /** Launcher → the file it runs, of the last step. */
  let launchers: [string, string][] = [];
  for (let step = 0; step < STEPS; step++) {
    if (step > 0 && launchers.length > 0 && chance(0.5)) {
      const [launcher] = pick(launchers);
      await both(`rm ${launcher}`);
      done.push(`rm ${launcher}`);
    }
    if (step > 0 && launchers.length > 0 && chance(0.4)) {
      const [, target] = pick(launchers);
      await both(`rm -f ${target}`);
      done.push(`rm -f ${target}`);
    }
    if (step > 0 && chance(0.4)) {
      const path = pick(Object.keys(manifests));
      const dependencies = manifests[path]!.dependencies as Record<string, string>;
      const name = pick(names);
      dependencies[name] = pick(VERSIONS);
      await writeManifests();
      done.push(`${path}: ${name}@${dependencies[name]}`);
    }
    if (chance(0.3)) {
      await rifty.reopen();
      done.push('reload');
    }
    done.push('npm install');
    const [real, ours] = await both('npm install');
    const about = `${done.join('\n')}\nrifty: ${ours.output.slice(-600)}`;
    expect(real.code, real.output).toBe(0);
    expect(stateOf(ours), about).toEqual(stateOf(real));
    expect(recordMatchesDisk(ours), about).toEqual([]);
    const files = { ...real.own, ...real.installed };
    launchers = Object.entries(real.commands).map(([path, owner]) => {
      const dir = `${posix.dirname(posix.dirname(path))}/${owner}`;
      const { bin } = JSON.parse(files[`${dir}/package.json`]!) as { bin: Record<string, string> };
      return [path, posix.join(dir, bin[posix.basename(path)]!)];
    });
  }
});
