import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { matchesRange, pickBestVersion } from '@riftydev/npm-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { extractNpm } from '../../browser-unit/fixtures/npm-express/oracle.ts';

interface Semver {
  satisfies(version: string, range: string, options: { loose: true }): boolean;
  maxSatisfying(
    versions: readonly string[],
    range: string,
    options: { loose: true },
  ): string | null;
}

// npm 11.21.3's own semver: the npm beside the running Node may be older and read `1.x.3` as `1.x`.
let npmSemver: Semver;
const dir = mkdtempSync(join(tmpdir(), 'rifty-npm-semver-'));
beforeAll(() => {
  extractNpm(dir);
  npmSemver = createRequire(join(dir, 'package/package.json'))('semver');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const loose = { loose: true } as const;

const VERSIONS = [
  '0.0.0',
  '0.0.1',
  '0.0.3',
  '0.0.4',
  '0.1.0',
  '0.2.3',
  '0.2.9',
  '0.3.0',
  '0.1.6-no-external-plugins',
  '1.0.0-alpha.1',
  '1.0.0-experimental',
  '1.0.0-next.1',
  '1.0.0-rc.1',
  '1.0.0',
  '1.0.1',
  '1.2.0',
  '1.2.3-beta.2',
  '1.2.3-beta.10',
  '1.2.3',
  '1.2.4',
  '1.9.9',
  '2.0.0-0',
  '2.0.0-rc.1',
  '2.0.0',
  '2.0.3',
  '2.3.4',
  '2.9.9',
  '3.0.0-beta.1',
  '3.0.0',
  '3.1.0',
  '7.9.9',
  '8.0.0',
  '8.0.16',
  '8.3.0',
  '9.0.0',
];

const RANGES: Record<string, readonly string[]> = {
  hyphen: [
    '1 - 2',
    '1.2 - 2',
    '1.2.3 - 2',
    '1.2.3 - 2.3',
    '1.2.3 - 2.3.4',
    '1.2 - 2.3.4',
    '1.x - 2.x',
    '* - 2',
    '1 - *',
    '1.2.3-beta.2 - 2.0.0-rc.1',
    'v1.0.0 - v2.0.0',
    '1  -  2',
    '0.2 - 0.3',
    '1.2.3-2.3.4',
    '1 - 2 || 8',
  ],
  union: ['||', '^1 ||', '|| ^1', '^1||^2', '^1 || ^2 || 8.0.0', '1.x || >=2.5.0 || 5.0.0 - 7.2.3'],
  xRange: [
    'x',
    'X',
    'x.x',
    'x.x.x',
    '1',
    '1.x',
    '1.X.x',
    '1.*',
    '1.2.*',
    '1.2.x',
    '8.0.x-beta',
    '=1',
    '>1.x',
    '>x',
    '<x',
    '>=x',
    '<=*',
    '1.x.3',
    '^1.x',
    '~1.x',
    '^0.0.x',
    '^0.x',
    '~0.0.x',
    '^x',
    '~x',
  ],
  partialBounds: [
    '>1',
    '>=1',
    '<2',
    '<=2',
    '<=8',
    '>1.2',
    '>=1.2',
    '<1.2',
    '<=1.2',
    '>0',
    '<0',
    '>=14',
    '>=1 <=2',
  ],
  caretTilde: [
    '^1',
    '^1.2',
    '^1.2.3',
    '^0',
    '^0.0',
    '^0.2',
    '^0.0.3',
    '^0.2.3',
    '~1',
    '~1.2',
    '~1.2.3',
    '~0.0.3',
    '~>8.0',
    '~> 1.2',
    '~>1.2.3',
    '~ 1.2.3',
    '^ 1.2.3',
    '~=1.2',
    '^v1.2.3',
  ],
  prerelease: [
    // An `x` in the tag is no x-range (`@babel/preset-env` 7 pins the first one).
    '0.1.6-no-external-plugins',
    '1.0.0-next.1',
    '1.0.0-experimental',
    '^1.0.0-next.1',
    '1.2.3-beta.2',
    '>=1.2.3-beta.2',
    '^1.2.3-beta.2',
    '~1.2.3-beta.2',
    '>1.2.3-beta.2 <2',
    '<2.0.0',
    '<2.0.0-rc.1',
    '>=2.0.0-0',
    '^2.0.0-0',
    '>=1.0.0-alpha.1 <1.0.0',
    '^3.0.0-beta',
    '1.0.0-rc.1 || ^2.0.0-rc',
    '>=0.0.0-0',
    '<=3.0.0-beta.1',
    '^1.0.0-alpha.1 <1.2.3-beta.5',
  ],
  loose: [
    'v1.2.3',
    '=1.2.3',
    '= 1.2.3',
    '==1.2.3',
    '>= 1.2.3',
    '>=1.2.3  <2.0.0',
    '>=1.2.3<2.0.0',
    ' ^1.2.3 ',
    '1.2.3beta.2',
    '1.2.3 foo',
    'foo',
    'foo || 8',
    '>1.2.3, <2',
    '01.02.03',
    '1.2.3+build.5',
    '^1.2.3+b',
    '> = 1.2.3',
    '\t^1\n',
    '1.2.3 1.2.3',
    '1.2.3 1.2.4',
    '^1.2 ^1',
    '-',
    '1 -2',
    '1- 2',
    '1.2.3.4',
  ],
};

describe('npm version ranges against npm 11.21.3', () => {
  for (const [family, ranges] of Object.entries(RANGES)) {
    it.each(ranges.map((range) => [range]))(`${family}: %j`, (range) => {
      expect(VERSIONS.filter((version) => matchesRange(version, range))).toEqual(
        VERSIONS.filter((version) => npmSemver.satisfies(version, range, loose)),
      );
      expect(pickBestVersion(VERSIONS, range)).toBe(
        npmSemver.maxSatisfying(VERSIONS, range, loose),
      );
    });
  }
});
