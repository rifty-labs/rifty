/** Which version `npm install` typed in the shell takes, against npm 11.21.3 over one registry. */
import { expect, it } from 'vitest';
import { manifest } from '../browser-unit/fixtures/npm-express/oracle.ts';
import { compare, registryOf } from './fixtures/npm-pick-compare.ts';

const STUB = [['1.0.0', '1.1.0!'], '1.1.0'] as const;
const RC = [['1.0.0', '1.1.0-rc.1', '1.1.0-rc.2'], '1.0.0'] as const;
it.each([
  ['pkg', ...STUB, '^1.0.0'],
  ['pkg@', ...STUB, '^1.0.0'],
  ['pkg@latest', ...STUB, '^1.1.0'],
  ['@s/pkg', ...STUB, '^1.0.0'],
  ['@s/pkg@', ...STUB, '^1.0.0'],
  ['pkg@1.1.0-rc.1', ...RC, '^1.1.0-rc.1'],
  ['pkg@^1.1.0-rc.1', ...RC, '^1.1.0-rc.2'],
  ['pkg', ['1.0.0', '2.0.0-rc.1'], '2.0.0-rc.1', '^2.0.0-rc.1'],
  ['pkg', ['1.0.0', '1.1.0'], undefined, '^1.1.0'],
  ['pkg@latest', ['1.0.0', '1.1.0'], undefined, null],
  ['pkg@latest', ['1.0.0', '1.1.0'], '1.2.0', null],
] as const)('npm install %s of %j, latest %s', async (spec, versions, latest, saved) => {
  const name = spec.startsWith('@s/') ? '@s/pkg' : 'pkg';
  const { expected, actual } = await compare(registryOf(name, versions, latest), spec, manifest);
  expect(expected?.saved[name] ?? null).toBe(saved);
  expect(actual).toEqual(expected);
});

// No fresh pick for `*` or `latest`, and npm keeps the one the project already has.
const ONLY_RC = ['1.1.0-rc.1', '1.1.0-rc.2'] as const;
const RC_WITHDRAWN = ['1.1.0-rc.1', '1.1.0-rc.2!'] as const;
it.each([
  ['1.1.0-rc.1', '*', RC_WITHDRAWN, '1.1.0-rc.2'],
  ['latest', '*', RC_WITHDRAWN, '1.1.0-rc.2'],
  ['^1.1.0-rc.1', '*', ONLY_RC, undefined],
  ['1.1.0-rc.1', 'latest', ONLY_RC, undefined],
  ['1.1.0-rc.1', ' * ', ONLY_RC, undefined],
  ['1.1.0-rc.1', ' latest ', ONLY_RC, undefined],
  ['1.1.0-rc.1', ' * ', ['1.0.0', '1.1.0-rc.1'], '1.1.0-rc.1'],
] as const)(
  'pkg@%s in the project, a dependency asks %s of %j, latest %s',
  async (range, asks, versions, latest) => {
    const project = JSON.stringify({ name: 'app', private: true, dependencies: { pkg: range } });
    const { expected, actual } = await compare(
      registryOf('pkg', versions, latest, asks),
      'parent',
      project,
    );
    expect(Object.keys(expected?.versions ?? {})).toEqual([
      'node_modules/parent',
      'node_modules/pkg',
    ]);
    expect(actual).toEqual(expected);
  },
);
