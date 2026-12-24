/**
 * Opt-in: the version `npm install` takes when a prerelease is about, rifty against npm 11.21.3.
 * 264 cases: six registries, what the project asks of `pkg`, what a dependency asks of it, and the
 * named installs. Judges any change of the version pick or of the installer behind the shell:
 *
 *     RIFTY_NPM_PICK_TABLE=1 pnpm vitest run npm-pick-table.opt-in
 *
 * `KNOWN` holds the cases that differ today. A case gone from it is an improvement: take it out.
 */
import { isDeepStrictEqual } from 'node:util';
import { expect, it } from 'vitest';
import { compare, registryOf } from './fixtures/npm-pick-compare.ts';

const RC = '1.1.0-rc.1';
/** Published versions (`!` deprecated) and the `latest` tag. */
const REGISTRIES = {
  'latest a release': [['1.0.0', RC, '1.1.0-rc.2'], '1.0.0'],
  'latest a prerelease': [['1.0.0', RC, '1.1.0-rc.2'], '1.1.0-rc.2'],
  'prereleases only': [[RC, '1.1.0-rc.2'], '1.1.0-rc.2'],
  'prereleases only, latest deprecated': [[RC, '1.1.0-rc.2!'], '1.1.0-rc.2'],
  'prereleases only, all deprecated': [[`${RC}!`, '1.1.0-rc.2!'], '1.1.0-rc.2'],
  'prereleases only, no latest': [[RC, '1.1.0-rc.2'], undefined],
} as const;
const PROJECT = [RC, `^${RC}`, `~${RC}`, '*', 'latest', 'x', '>=1.0.0-0', undefined];
const DEPENDENCY = [undefined, '*', 'latest', '^1', `^${RC}`];
const NAMED = ['pkg', 'pkg@latest', `pkg@${RC}`, `pkg@^${RC}`, 'pkg@*'];

// All a second copy, or its version: backlog npm-client/compatible-root-transitive-reuse.
const KNOWN: readonly string[] = [
  'latest a prerelease: project 1.1.0-rc.1, dependency *',
  'latest a prerelease: project 1.1.0-rc.1, dependency ^1.1.0-rc.1',
  'latest a prerelease: project 1.1.0-rc.1, dependency latest',
  'latest a prerelease: project >=1.0.0-0, dependency *',
  'latest a prerelease: project >=1.0.0-0, dependency latest',
  'latest a prerelease: project x, dependency *',
  'latest a prerelease: project x, dependency latest',
  'latest a release: project *, dependency ^1.1.0-rc.1',
  'latest a release: project 1.1.0-rc.1, dependency *',
  'latest a release: project 1.1.0-rc.1, dependency ^1.1.0-rc.1',
  'latest a release: project 1.1.0-rc.1, dependency latest',
  'latest a release: project ^1.1.0-rc.1, dependency *',
  'latest a release: project ^1.1.0-rc.1, dependency latest',
  'latest a release: project latest, dependency ^1.1.0-rc.1',
  'latest a release: project ~1.1.0-rc.1, dependency *',
  'latest a release: project ~1.1.0-rc.1, dependency latest',
  'prereleases only, all deprecated: project 1.1.0-rc.1, dependency ^1.1.0-rc.1',
  'prereleases only, all deprecated: project 1.1.0-rc.1, dependency latest',
  'prereleases only, latest deprecated: project 1.1.0-rc.1, dependency latest',
  'prereleases only, latest deprecated: project ^1.1.0-rc.1, dependency latest',
  'prereleases only, latest deprecated: project latest, dependency ^1.1.0-rc.1',
  'prereleases only, latest deprecated: project ~1.1.0-rc.1, dependency latest',
  'prereleases only, no latest: project 1.1.0-rc.1, dependency ^1.1.0-rc.1',
  'prereleases only: project 1.1.0-rc.1, dependency *',
  'prereleases only: project 1.1.0-rc.1, dependency ^1.1.0-rc.1',
  'prereleases only: project 1.1.0-rc.1, dependency latest',
];

it.runIf(process.env.RIFTY_NPM_PICK_TABLE)(
  'the prerelease table differs from npm only where recorded',
  async () => {
    const cases = Object.entries(REGISTRIES).flatMap(([label, [versions, latest]]) => [
      ...PROJECT.flatMap((project) =>
        DEPENDENCY.filter((asks) => project ?? asks).map((asks) => ({
          name: `${label}: project ${project ?? '-'}, dependency ${asks ?? '-'}`,
          registry: registryOf('pkg', versions, latest, asks),
          spec: '',
          dependencies: { ...(project && { pkg: project }), ...(asks && { parent: '*' }) },
        })),
      ),
      ...NAMED.map((spec) => ({
        name: `${label}: npm install ${spec}`,
        registry: registryOf('pkg', versions, latest),
        spec,
        dependencies: {},
      })),
    ]);
    expect(cases).toHaveLength(264);
    const differing: string[] = [];
    const queue = cases.values();
    const worker = async () => {
      for (const { name, registry, spec, dependencies } of queue) {
        const project = JSON.stringify({ name: 'app', private: true, dependencies });
        const { expected, actual } = await compare(registry, spec, project);
        if (isDeepStrictEqual(actual, expected)) continue;
        differing.push(name);
        console.log(
          `${name}\n  npm   ${JSON.stringify(expected)}\n  rifty ${JSON.stringify(actual)}`,
        );
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    expect(differing.sort()).toEqual([...KNOWN].sort());
  },
  600_000,
);
