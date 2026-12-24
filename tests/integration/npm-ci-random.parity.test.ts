/**
 * `npm ci` over random projects: npm 11.21.3 and rifty install one lock over one local registry, as
 * npm wrote it and with parts of it gone. Compared: exit code, every file. rifty has more only by
 * its substitutes, and asks the registry only for them and for addresses the lock lacks.
 *
 * `RIFTY_NPM_CI_SEEDS=100-300` takes other projects.
 */
import { readFile } from 'node:fs/promises';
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
/** What stands in for `bcrypt` and `sass-embedded`, and all it needs. */
const SUBSTITUTES: Readonly<Record<string, string>> = {
  bcryptjs: '3.0.3',
  sass: '1.100.0',
  chokidar: '5.0.0',
  immutable: '5.1.9',
  readdirp: '5.1.1',
  'source-map-js': '1.2.2',
};
const REPLACED = ['bcrypt', 'sass-embedded'];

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
const manifestOf = ({ installed }: Outcome, file: string) => {
  const name = packageAt(file)!;
  return JSON.parse(
    installed[`${file.slice(0, file.lastIndexOf(`${name}/`))}${name}/package.json`] ?? '{}',
  );
};

/** What rifty left otherwise than npm; a substitute, where something is replaced, is not that. */
function differences(real: Outcome, ours: Outcome): string[] {
  const isReplacing = Object.keys(real.installed).some((file) =>
    REPLACED.includes(packageAt(file)!),
  );
  const found =
    real.code === ours.code
      ? []
      : [`exit code ${real.code}, rifty's ${ours.code}: ${ours.output.slice(-400)}`];
  for (const file of new Set([...Object.keys(real.installed), ...Object.keys(ours.installed)])) {
    const [npms, own] = [real.installed[file], ours.installed[file]];
    const name = packageAt(file);
    if (npms === own) continue;
    if (npms !== undefined && own !== undefined) {
      const isReplaced =
        REPLACED.includes(name!) &&
        manifestOf(ours, file).version === manifestOf(real, file).version;
      if (!isReplaced) found.push(`${file} differs`);
    } else if (npms !== undefined) {
      if (!REPLACED.includes(name!)) found.push(`${file} is missing`);
    } else if (isReplacing && name === undefined && /\.bin\/(?:sass|bcrypt)$/.test(file)) {
    } else if (isReplacing && REPLACED.includes(name!)) {
    } else if (
      !isReplacing ||
      SUBSTITUTES[name!] === undefined ||
      manifestOf(ours, file).version !== SUBSTITUTES[name!]
    )
      found.push(`${file} is not npm's`);
  }
  for (const file of ['package.json', 'package-lock.json'])
    if (ours.own[file] !== real.own[file]) found.push(`${file} is written`);
  return found;
}

/** Names whose metadata rifty may ask for. */
function askedBeyond(files: Files, urls: readonly string[]): string[] {
  const { packages } = JSON.parse(files['package-lock.json']!) as Lock;
  const isReplacing = Object.keys(packages).some((path) =>
    REPLACED.includes(packageAt(`${path}/`)!),
  );
  const lacking = Object.entries(packages)
    .filter(([, { resolved }]) => !resolved)
    .map(([path, { name }]) => name ?? packageAt(`${path}/`));
  return urls.filter(
    (url) => !url.includes('/-/') && !lacking.includes(url) && !(isReplacing && url in SUBSTITUTES),
  );
}

let beside: NpmBesideRifty;
const seeds = Array.from({ length: LAST - FIRST + 1 }, (_, at) => FIRST + at);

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
      const urls: string[] = [];
      const [real, ours] = [
        await beside.npm(files, 'npm ci'),
        await beside.riftyOn('coi', urls)(files, 'npm ci'),
      ];
      const project = `${cut}\n${files['package.json']}`;
      expect(differences(real, ours), `${project}${real.output.slice(0, 600)}`).toEqual([]);
      if (real.code === 0) expect(askedBeyond(files, urls), project).toEqual([]);
    }),
  );
});
