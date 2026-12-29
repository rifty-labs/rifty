import { type BuiltinGroup, fetchAbsent, netAbsent, zlibAbsent } from '@riftydev/io';
import type { NoCoiChildComposition } from '@riftydev/runtime-js/internal';
import { describe, expect, it } from 'vitest';
import { composition } from './no-coi-child-entry.ts';
import {
  type NoCoiCapability,
  type NoCoiOwnerComposition,
  compositionError,
  composedCapabilities,
  mismatch,
} from './no-coi-owner-composition.ts';
import { check } from './no-coi-program-core.ts';
import { noCoiShellAbsent } from './no-coi-shell-absent.ts';
import { nativeTwinsAbsentOwner } from './no-coi-twins-absent-owner.ts';
import { nativeTwinsAbsent } from './no-coi-twins-absent-part.ts';
import { nativeTwins } from './no-coi-twins-part.ts';

const STOCK: readonly NoCoiCapability[] = [
  'child-process',
  'worker-threads',
  'readline',
  'web-streams',
  'vm',
  'wasi',
  'zlib',
  'net',
  'fetch',
  'shell',
  'git',
  'npm-install',
  'native-twins',
  'opfs',
];
const without = (...left: NoCoiCapability[]) => STOCK.filter((id) => !left.includes(id));
const groups = (change: (group: BuiltinGroup) => BuiltinGroup[]) => ({
  builtins: composition.builtins.flatMap(change),
});
const noGroup = (id: NoCoiCapability) =>
  groups((group) => (group.capability === id ? [] : [group]));
const absence = (id: NoCoiCapability, absent: BuiltinGroup) =>
  groups((group) => [group.capability === id ? absent : group]);

/** The stock Node list, one thing changed: what every program fails with, `undefined` where it agrees. */
function landed(
  capabilities: readonly NoCoiCapability[],
  change: Partial<Record<keyof NoCoiChildComposition, unknown>> = {},
): string | undefined {
  const found = check(capabilities, {
    composition: { ...composition, ...change } as NoCoiChildComposition,
  });
  return found && mismatch(...found).message;
}
const NEITHER = 'lists neither its part nor its absence';

describe('the Node list against the capabilities (ADR-0622)', () => {
  it('passes the stock list, and lists that agree on an absence', () => {
    expect(landed(STOCK)).toBeUndefined();
    expect(landed(without('zlib'), absence('zlib', zlibAbsent))).toBeUndefined();
    expect(landed(without('net'), { ...absence('net', netAbsent), net: undefined })).toBeUndefined();
    expect(landed(without('shell', 'git'), { shell: noCoiShellAbsent })).toBeUndefined();
    expect(landed(without('native-twins'), { twins: nativeTwinsAbsent })).toBeUndefined();
  });

  it.each(
    composition.builtins.flatMap(({ capability }) =>
      capability ? [capability as NoCoiCapability] : [],
    ),
  )('a group left out is named: %s', (id) => {
    expect(landed(STOCK, noGroup(id))).toBe(
      `capability '${id}' is in the composition, but the child module ${NEITHER}: add its part`,
    );
  });

  it("net's value is read beside its group", () => {
    expect(landed(STOCK, { net: undefined })).toBe(
      "capability 'net' is in the composition, but the child module's net lists its absence: add its part",
    );
    expect(landed(without('net'), absence('net', netAbsent))).toBe(
      "capability 'net' is not in the composition, but the child module's net lists its part: add it to the composition",
    );
  });

  it('a shipped value carries its own id and absence: none is labelled by the host', () => {
    expect(landed(STOCK, { shell: noCoiShellAbsent })).toBe(
      "capability 'shell' is in the composition, but the child module lists its absence: add its part",
    );
    expect(landed(without('native-twins'), { twins: nativeTwins })).toBe(
      "capability 'native-twins' is not in the composition, but the child module lists its part: add it to the composition",
    );
    // Another capability's value in a field lists neither.
    expect(landed(STOCK, { twins: noCoiShellAbsent })).toBe(
      `capability 'native-twins' is in the composition, but the child module ${NEITHER}: add its part`,
    );
    expect(landed(STOCK, { fetch: fetchAbsent })).toBe(
      "capability 'fetch' is in the composition, but the child module lists its absence: add its part",
    );
  });

  it('a module without its export is named', () => {
    expect(check(STOCK, {})).toEqual(['child-process', true, 'the child module', 0]);
    expect(check(STOCK, undefined)).toEqual(check(STOCK, {}));
  });
});

describe("the owner's own parts state their capabilities (ADR-0622)", () => {
  const part = () => Promise.reject(new Error('not loaded before ready'));
  const stock = {
    capabilities: without('npm-install', 'shell', 'git', 'native-twins', 'opfs'),
    install: { installer: part, claims: part },
    projectCommand: part,
    twins: part,
    opfs: {},
  } as unknown as NoCoiOwnerComposition;

  it('the composed list is the listed ones and the stated ones', () => {
    expect(compositionError(stock)).toBeUndefined();
    expect([...composedCapabilities(stock)].sort()).toEqual([...STOCK].sort());
    expect(composedCapabilities({ ...stock, projectCommand: undefined })).not.toContain('git');
    expect(
      composedCapabilities({ ...stock, twins: nativeTwinsAbsentOwner }),
    ).not.toContain('native-twins');
  });

  it.each([
    ['npm-install', 'install'],
    ['shell', 'projectCommand'],
    ['git', 'projectCommand'],
    ['native-twins', 'twins'],
    ['opfs', 'opfs'],
  ] as const)('%s in the list is refused: its part states it', (id, field) => {
    expect(
      compositionError({ ...stock, capabilities: [...stock.capabilities, id] as never })?.message,
    ).toBe(`capability '${id}' is stated by the owner's '${field}': leave it out of the list`);
  });
});
