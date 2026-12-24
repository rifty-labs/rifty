import { expect, it } from 'vitest';
import * as npmClientRoot from './index.ts';
import { type PackageBinClaim, type PackageBinSource, groupPackageBinClaims } from './linker.ts';

it('keeps settlement private', () =>
  expect(npmClientRoot).not.toHaveProperty('groupPackageBinClaims'));

const nestedDir = 'node_modules/host/node_modules';

function source(
  name: string,
  bin: string | Record<string, string>,
  nodeModulesDir = 'node_modules',
): PackageBinSource {
  return { package: { name, bin }, nodeModulesDir };
}

function claim(
  owner: string,
  command: string,
  target: string,
  nodeModulesDir = 'node_modules',
): PackageBinClaim {
  return { nodeModulesDir, command, owner, target };
}

it('[fault: observable-order][fault: lossy-aggregate] gives every launcher its own group, per node_modules', () => {
  expect(
    groupPackageBinClaims([
      source('middle', { middle: './bin/middle.js', shared: './bin/root.js' }),
      source('zeta', { shared: './bin/nested.js' }, nestedDir),
      source('@scope/new-cli', './bin/new.js'),
    ]),
  ).toEqual([
    [claim('middle', 'middle', 'bin/middle.js')],
    [claim('middle', 'shared', 'bin/root.js')],
    [claim('zeta', 'shared', 'bin/nested.js', nestedDir)],
    [claim('@scope/new-cli', 'new-cli', 'bin/new.js')],
  ]);
});

// Fresh-install winners of npm 11: docs/backlog/npm-client/reference/npm-11-bin-collision-probe.md.
it.each([
  ['jest', 'jest-cli'],
  ['a_a', 'a-a'],
  ['@scope/a_a', '@scope/a-a'],
  ['@zz/provider', 'a-a'],
])(
  '[fault: frozen-assumption][fault: observable-order] links %s before %s, whatever the order they came in',
  (first, second) => {
    for (const dir of ['node_modules', nestedDir]) {
      const sources = [first, second].map((name) => source(name, { shared: './bin.js' }, dir));
      const expected = [[first, second].map((name) => claim(name, 'shared', 'bin.js', dir))];
      expect(groupPackageBinClaims(sources)).toEqual(expected);
      expect(groupPackageBinClaims(sources.toReversed())).toEqual(expected);
    }
  },
);
