/**
 * `npm ci` over random projects: npm 11.21.3 and rifty, with and without COI, install one lock over
 * one local registry, as npm wrote it and with parts of it gone. Compared: exit code, every file,
 * npm's record of the tree. rifty has more only by its substitutes, and asks the registry only for
 * them, for addresses the lock lacks and as npm does.
 *
 * `RIFTY_NPM_CI_SEEDS=100-300` takes other projects.
 */
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import type { VersionManifest } from '@riftydev/npm-client';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  type Files,
  type NpmBesideRifty,
  type Outcome,
  type Published,
  npmBesideRifty,
} from './fixtures/npm-beside-rifty.ts';

const [FIRST, LAST] = (process.env.RIFTY_NPM_CI_SEEDS ?? '1-16').split('-').map(Number) as [
  number,
  number,
];
// Hang guard: a project is up to eight npm processes.
vi.setConfig({ testTimeout: 90_000 });

const SHADOW = new URL('../../tools/shadow-registry/src/fixtures/', import.meta.url);
/** What stands in for each, and all it needs. */
const SUBSTITUTES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  bcrypt: { bcryptjs: '3.0.3' },
  'sass-embedded': {
    sass: '1.100.0',
    chokidar: '5.0.0',
    immutable: '5.1.9',
    readdirp: '5.1.1',
    'source-map-js': '1.2.2',
  },
};
const REPLACED = Object.keys(SUBSTITUTES);

function random(seed: number) {
  let state = seed * 0x9e3779b1;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let bits = Math.imul(state ^ (state >>> 15), 1 | state);
    bits = (bits + Math.imul(bits ^ (bits >>> 7), 61 | bits)) ^ bits;
    return ((bits ^ (bits >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (share: number) => next() < share,
    pick: <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)]!,
  };
}
type Random = ReturnType<typeof random>;

const VERSIONS = ['1.0.0', '1.1.0', '2.0.0'];
const RANGES = ['1.0.0', '^1.0.0', '~1.0.0', '1.x', '>=1', '*', '^2.0.0', '1 || 2'];
/** Packages the substitutes bring too, in other versions: both have to find their place. */
const SHARED: Readonly<Record<string, readonly string[]>> = {
  bcryptjs: ['2.4.3', '>=2', '*', '^3.0.0'],
  immutable: ['4.3.7', '>=4', '*', '^5.0.0'],
  chokidar: ['3.6.0', '>=3', '^5.0.0'],
};
const nameOf = (seed: number, at: number) =>
  at % 4 === 3 ? `@s${seed}/p${at}` : `s${seed}-p${at}`;
const PACKAGES = 9;
/** For another system: only an optional dependency on it leaves a project npm installs here. */
const foreign = (seed: number, at: number) => at > 5 && random(seed + at / 100).chance(0.3);

/** Packages of one project: any may need any later one, a few an earlier one too. */
function publish(seed: number): Published {
  const { chance, pick } = random(seed);
  const published: Record<string, Record<string, object>> = {};
  const versions = Array.from({ length: PACKAGES }, () =>
    VERSIONS.filter((version) => version === '1.0.0' || chance(0.6)),
  );
  const rangeOf = (at: number) =>
    pick(RANGES.filter((range) => range !== '^2.0.0' || versions[at]!.includes('2.0.0')));
  const isForeign = versions.map((_, at) => foreign(seed, at));
  for (let at = 0; at < PACKAGES; at++) {
    published[nameOf(seed, at)] = Object.fromEntries(
      versions[at]!.map((version) => {
        const fields: Record<string, Record<string, unknown>> = {};
        const add = (section: string, name: string, range: unknown) => {
          fields[section] = { ...fields[section], [name]: range };
        };
        for (let other = 0; other < PACKAGES; other++) {
          if (other === at || !chance(other > at ? 0.25 : 0.04)) continue;
          const name = nameOf(seed, other);
          const section = isForeign[other]
            ? 'optionalDependencies'
            : pick([
                'dependencies',
                'dependencies',
                'dependencies',
                'optionalDependencies',
                'peerDependencies',
              ]);
          if (section === 'peerDependencies') {
            add(section, name, pick(['*', '>=1', '1 || 2']));
            if (chance(0.5)) add('peerDependenciesMeta', name, { optional: true });
          } else if (chance(0.12)) add(section, `alias-${other}`, `npm:${name}@${rangeOf(other)}`);
          else add(section, name, rangeOf(other));
        }
        for (const [name, ranges] of Object.entries(SHARED))
          if (chance(0.1)) add('dependencies', name, pick(ranges));
        if (chance(0.08)) add('dependencies', pick(REPLACED), '*');
        const inside = `s${seed}-inside${at}`;
        const isBundling = chance(0.2);
        if (isBundling) {
          add('dependencies', inside, '1.0.0');
          const other = (at + 1) % PACKAGES;
          const needs = {
            [isForeign[other] ? 'optionalDependencies' : 'dependencies']: {
              [nameOf(seed, other)]: rangeOf(other),
            },
          };
          add('bundled', inside, chance(0.4) ? needs : {});
        }
        return [
          version,
          {
            ...fields,
            ...(isBundling && { bundleDependencies: [inside] }),
            ...(chance(0.2) && { bin: { [`run${at}`]: 'index.js' } }),
            ...(isForeign[at] && { os: ['aix'] }),
          },
        ];
      }),
    );
    published[`s${seed}-inside${at}`] = { '1.0.0': {}, '1.0.1': {} };
  }
  return published;
}

const text = (fields: object) => `${JSON.stringify(fields, null, 2)}\n`;

/** package.json, made with exact versions here and there and then loosened: a lock some time later. */
function projectOf(seed: number, published: Published) {
  const { chance, pick } = random(seed + 0.5);
  const exact: Record<string, Record<string, string>> = {};
  const loose: Record<string, Record<string, string>> = {};
  const add = (name: string, range: string, version?: string, isOptional = false) => {
    const section = isOptional
      ? 'optionalDependencies'
      : pick(['dependencies', 'dependencies', 'devDependencies', 'optionalDependencies']);
    exact[section] = { ...exact[section], [name]: version ?? range };
    loose[section] = { ...loose[section], [name]: range };
  };
  for (let at = 0; at < PACKAGES; at++) {
    if (!chance(0.4)) continue;
    const name = nameOf(seed, at);
    const version = pick(Object.keys(published[name]!));
    const isOptional = foreign(seed, at);
    if (chance(0.5)) add(name, '>=1', version, isOptional);
    else add(name, version, undefined, isOptional);
  }
  for (const name of REPLACED) if (chance(0.45)) add(name, '*');
  if (chance(0.3)) add('bcryptjs', '>=2', '2.4.3');
  if (chance(0.3)) add('immutable', '>=4', '4.3.7');
  return { exact, loose };
}

type Lock = { packages: Record<string, Record<string, unknown>> };
/** The lock as npm wrote it, and as it is without something. */
const CUTS: Readonly<Record<string, (lock: Lock, random: Random) => void>> = {
  whole: () => {},
  'without addresses': ({ packages }) => strip(packages, ['resolved']),
  'without integrity': ({ packages }) => strip(packages, ['integrity']),
  'without both': ({ packages }) => strip(packages, ['resolved', 'integrity']),
  'without one entry': ({ packages }, { pick }) => {
    const paths = Object.keys(packages).filter(Boolean);
    if (paths.length > 0) Reflect.deleteProperty(packages, pick(paths));
  },
  'without edges and both': ({ packages }, { pick }) => {
    strip(packages, ['resolved', 'integrity']);
    const paths = Object.keys(packages).filter((path) => packages[path]!.dependencies && path);
    if (paths.length > 0) Reflect.deleteProperty(packages[pick(paths)]!, 'dependencies');
  },
};
function strip(packages: Lock['packages'], fields: readonly string[]): void {
  for (const [path, entry] of Object.entries(packages))
    if (path && !entry.inBundle) for (const field of fields) Reflect.deleteProperty(entry, field);
}

const packageAt = (file: string) =>
  /^(?:.*\/)?node_modules\/((?:@[^/]+\/)?[^/@.][^/]*)\//.exec(file)?.[1];
/** The version of the package a file is of. */
const versionOf = ({ installed }: Outcome, file: string): string | undefined => {
  const name = packageAt(file);
  if (name === undefined) return undefined;
  const at = `${file.slice(0, file.lastIndexOf(`node_modules/${name}/`))}node_modules/${name}`;
  return JSON.parse(installed[`${at}/package.json`] ?? '{}').version;
};
/** What stands in for the replaced packages among these. */
const standIns = (files: readonly string[]): Readonly<Record<string, string>> =>
  Object.assign({}, ...new Set(files.map((file) => SUBSTITUTES[packageAt(file)!])));

/**
 * The record of the tree, but for an address and an integrity the lock lacks, which rifty adds
 * (ADR-0665), and for what is bundled: npm takes that from the tarball, rifty from a cut lock.
 */
const packagesOf = ({ record }: Outcome) =>
  Object.fromEntries(
    Object.entries((record ?? { packages: {} }).packages as Lock['packages'])
      .filter(([, { inBundle }]) => !inBundle)
      .map(([path, { resolved, integrity, ...entry }]) => [path, entry]),
  );

/**
 * What rifty left otherwise than npm. A replaced package has files of its own and is where npm has
 * it, in that version; what stands in for it is there besides.
 */
function differences(real: Outcome, ours: Outcome): string[] {
  const extra = standIns(Object.keys(real.installed));
  const found =
    real.code === ours.code
      ? []
      : [`exit code ${real.code}, rifty's ${ours.code}: ${ours.output.slice(-400)}`];
  for (const file of new Set([...Object.keys(real.installed), ...Object.keys(ours.installed)])) {
    const [npms, own] = [real.installed[file], ours.installed[file]];
    if (npms === own) continue;
    const name = packageAt(file);
    const version = versionOf(ours, file);
    const isReplaced = REPLACED.includes(name!) && version === versionOf(real, file);
    const isExtra =
      npms === undefined &&
      (name === undefined
        ? /\.bin\/(?:sass|bcrypt)$/.test(file) && Object.keys(extra).length > 0
        : extra[name] !== undefined && extra[name] === version);
    if (!isReplaced && !isExtra) found.push(`${file}: npm ${npms}, rifty ${own}`);
  }
  if (Object.keys(extra).length === 0 && !isDeepStrictEqual(packagesOf(ours), packagesOf(real)))
    found.push("node_modules/.package-lock.json is not npm's");
  // Each finds what stands in for it, as Node looks for a package.
  for (const file of Object.keys(ours.installed)) {
    const twin = { bcrypt: 'bcryptjs', 'sass-embedded': 'sass' }[packageAt(file)!];
    if (!twin || !file.endsWith(`node_modules/${packageAt(file)}/package.json`)) continue;
    const seen = file
      .slice(0, -'package.json'.length)
      .split('node_modules/')
      .map(
        (_, at, parts) =>
          `${parts.slice(0, at + 1).join('node_modules/')}node_modules/${twin}/package.json`,
      )
      .findLast((place) => ours.installed[place] !== undefined);
    if (!seen || versionOf(ours, seen) !== standIns([file])[twin])
      found.push(`${file} has no ${twin} of its own`);
  }
  for (const file of ['package.json', 'package-lock.json'])
    if (ours.own[file] !== real.own[file]) found.push(`${file} is written`);
  return found;
}

/** Names whose metadata rifty asks for, npm does not, and neither the lock nor a substitute wants. */
function askedBeyond(files: Files, npms: readonly string[], urls: readonly string[]): string[] {
  const { packages } = JSON.parse(files['package-lock.json']!) as Lock;
  const lacking = Object.entries(packages)
    .filter(([, { resolved }]) => !resolved)
    .map(([path, { name }]) => name ?? packageAt(`${path}/`));
  const extra = standIns(Object.keys(packages).map((path) => `${path}/`));
  return urls.filter(
    (url) => !url.includes('/-/') && ![...npms, ...lacking].includes(url) && !(url in extra),
  );
}

let beside: NpmBesideRifty;
const seeds = Array.from({ length: LAST - FIRST + 1 }, (_, at) => FIRST + at);
// npm asks for an optional package its lock lacks.
if (process.env.RIFTY_NPM_CI_SEEDS === undefined) seeds.push(447);

beforeAll(async () => {
  const archives: Record<string, Uint8Array> = {};
  const published: Record<string, Record<string, object>> = {
    bcrypt: { '6.0.0': {} },
    'sass-embedded': { '1.100.0': { bin: { sass: 'index.js' } } },
    bcryptjs: { '2.4.3': {}, '3.0.3': {} },
    immutable: { '4.3.7': {} },
    chokidar: { '3.6.0': {} },
  };
  const json = async (file: string) => JSON.parse(await readFile(new URL(file, SHADOW), 'utf8'));
  const { packages } = await json('sass-1.100.0-closure.json');
  const real: readonly VersionManifest[] = [await json('sass-1.100.0-registry.json'), ...packages];
  for (const { name, version, dependencies, optionalDependencies, bin } of real) {
    archives[`${name}@${version}`] = new Uint8Array(
      await readFile(new URL(`${name}-${version}.tgz`, SHADOW)),
    );
    published[name] = {
      ...published[name],
      [version]: { dependencies, optionalDependencies, bin },
    };
  }
  for (const seed of seeds) Object.assign(published, publish(seed));
  beside = await npmBesideRifty(published, archives);
});

afterAll(() => beside.close());

it.each(seeds)('project %i', async (seed) => {
  const { exact, loose } = projectOf(seed, publish(seed));
  const app = { name: 'app', version: '1.0.0' };
  const made = await beside.npm(
    { 'package.json': text({ ...app, ...exact }) },
    'npm install --ignore-scripts --package-lock-only',
  );
  expect(made.code, made.output).toBe(0);
  await Promise.all(
    Object.entries(CUTS).map(async ([cut, apply]) => {
      const lock = JSON.parse(made.own['package-lock.json']!);
      Object.assign(lock.packages[''], loose);
      apply(lock, random(seed + 0.25));
      const files = { 'package.json': text({ ...app, ...loose }), 'package-lock.json': text(lock) };
      const [npms, urls]: string[][] = [[], []];
      const [real, ours] = [
        await beside.npmAsking(npms)(files, 'npm ci'),
        await beside.riftyOn(seed % 2 ? 'coi' : 'no-coi', urls)(files, 'npm ci'),
      ];
      const project = `${cut}\n${files['package.json']}`;
      expect(differences(real, ours), `${project}${real.output.slice(0, 600)}`).toEqual([]);
      if (real.code === 0) expect(askedBeyond(files, npms, urls), project).toEqual([]);
    }),
  );
});
