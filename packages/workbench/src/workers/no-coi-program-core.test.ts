import { type BuiltinGroup, fetchAbsent, netAbsent, zlibAbsent } from '@riftydev/io';
import type { NoCoiChildComposition } from '@riftydev/runtime-js/internal';
import { describe, expect, it } from 'vitest';
import { composition } from './no-coi-child-entry.ts';
import {
  type NoCoiCapability,
  type NoCoiOwnerComposition,
  compositionError,
  mismatch,
} from './no-coi-owner-composition.ts';
import { list } from './no-coi-owner-program.ts';
import { type NoCoiOwnerProgramList, check } from './no-coi-program-core.ts';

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
  builtins: list.builtins.flatMap(change),
});
const noGroup = (id: NoCoiCapability) =>
  groups((group) => (group.capability === id ? [] : [group]));
const absence = (id: NoCoiCapability, absent: BuiltinGroup) =>
  groups((group) => [group.capability === id ? absent : group]);

/** The stock lists, one thing changed: what every program fails with, `undefined` where they agree. */
function landed(
  capabilities: readonly NoCoiCapability[],
  program: Partial<Record<keyof NoCoiOwnerProgramList, unknown>> = {},
  child: Partial<Record<keyof NoCoiChildComposition, unknown>> = {},
): string | undefined {
  const found = check(capabilities, { ...list, ...program } as NoCoiOwnerProgramList, {
    composition: { ...composition, ...child } as NoCoiChildComposition,
  });
  return found && mismatch(...found).message;
}
const NEITHER = 'lists neither its part nor its absence';

describe('the program and child modules against the capabilities (ADR-0622)', () => {
  it('passes the stock lists, and lists that agree on an absence', () => {
    expect(landed(STOCK)).toBeUndefined();
    const zlib = absence('zlib', zlibAbsent);
    expect(landed(without('zlib'), zlib, zlib)).toBeUndefined();
    const net = absence('net', netAbsent);
    expect(
      landed(
        without('net'),
        { ...net, net: undefined },
        { ...net, installRegistry: undefined, portsHoldLoop: undefined, watchPorts: undefined },
      ),
    ).toBeUndefined();
  });

  it('a group left out is named though the field beside it agrees', () => {
    expect(landed(without('net'), { ...noGroup('net'), net: undefined })).toBe(
      `capability 'net' is not in the composition, but the program module ${NEITHER}: add its absence`,
    );
    expect(landed(STOCK, {}, noGroup('net'))).toBe(
      `capability 'net' is in the composition, but the child module ${NEITHER}: add its part`,
    );
  });

  it.each(
    list.builtins.flatMap(({ capability }) => (capability ? [capability as NoCoiCapability] : [])),
  )('a group left out is named: %s', (id) => {
    const why = `capability '${id}' is in the composition, but the`;
    expect(landed(STOCK, noGroup(id))).toBe(`${why} program module ${NEITHER}: add its part`);
    expect(landed(STOCK, {}, noGroup(id))).toBe(`${why} child module ${NEITHER}: add its part`);
    // As a JS host's group read off a module that has no such export.
    const hole = groups((group) => [group.capability === id ? (undefined as never) : group]);
    expect(landed(STOCK, hole)).toBe(`${why} program module ${NEITHER}: add its part`);
  });

  it("each of net's fields is read, and named: its group agrees, so the realm does list the part", () => {
    const why = "capability 'net' is in the composition, but the";
    const absent = 'lists its absence: add its part';
    expect(landed(STOCK, { net: undefined })).toBe(`${why} program module's net ${absent}`);
    for (const field of ['installRegistry', 'portsHoldLoop', 'watchPorts'])
      expect(landed(STOCK, {}, { [field]: undefined })).toBe(
        `${why} child module's ${field} ${absent}`,
      );
    expect(landed(without('net'), absence('net', netAbsent))).toBe(
      "capability 'net' is not in the composition, but the program module's net lists its part: add it to the composition",
    );
  });

  it("`undefined` is no absence where the capability's refusal is the absence's own", () => {
    expect(landed(without('native-twins'), {}, { prepareTwins: undefined })).toBe(
      `capability 'native-twins' is not in the composition, but the child module ${NEITHER}: add its absence`,
    );
    for (const [id, field] of [
      ['fetch', 'fetch'],
      ['shell', 'installShell'],
    ] as const)
      expect(landed(without(id), { [field]: undefined })).toBe(
        `capability '${id}' is not in the composition, but the program module ${NEITHER}: add its absence`,
      );
  });

  it('a module without its export is named, a child module that did not load is not checked', () => {
    expect(check(STOCK, list, {})).toEqual(['child-process', true, 'the child module', 0]);
    expect(check(STOCK, undefined, {})).toEqual(['child-process', true, 'the program module', 0]);
    expect(check(STOCK, list, undefined)).toEqual(check(STOCK, list, {}));
    expect(check(STOCK, list, null)).toBeUndefined();
  });

  it('a part beside its absence, and a group of no listed capability', () => {
    expect(landed(STOCK, { builtins: [...list.builtins, zlibAbsent] })).toBe(
      "capability 'zlib' is in the composition, but the program module lists its part and its absence",
    );
    const own: BuiltinGroup = { capability: 'own', builtins: {} };
    expect(landed(STOCK, { builtins: [...list.builtins, own] })).toBe(
      "capability 'own' is not in the composition, but the program module lists its part: add it to the composition",
    );
    expect(landed(STOCK, { fetch: fetchAbsent })).toBe(
      "capability 'fetch' is in the composition, but the program module lists its absence: add its part",
    );
  });

  it('no capabilities at all (a JS host): the first part is named', () => {
    expect(landed(undefined as unknown as NoCoiCapability[])).toBe(
      "capability 'child-process' is not in the composition, but the program module lists its part: add it to the composition",
    );
  });
});

describe("the owner's own parts against the capabilities (ADR-0622)", () => {
  const part = () => Promise.reject(new Error('not loaded before ready'));
  const stock = {
    capabilities: STOCK,
    program: part,
    childEntry: part,
    install: { installer: part, claims: part },
    projectCommand: part,
    twins: part,
    opfs: {},
  } as unknown as NoCoiOwnerComposition;
  const absent = { twins: Object.assign(() => part(), { absent: true }) };

  it.each([
    ['npm-install', { install: undefined }, ['npm-install']],
    ['shell', { projectCommand: undefined }, ['shell', 'git']],
    ['native-twins', absent, ['native-twins']],
    ['opfs', { opfs: undefined }, ['opfs']],
  ] as [NoCoiCapability, Partial<NoCoiOwnerComposition>, NoCoiCapability[]][])(
    '%s: its absence where listed, its part where not',
    (id, change, left) => {
      expect(compositionError(stock)).toBeUndefined();
      expect(compositionError({ ...stock, ...change, capabilities: without(...left) })).toBe(
        undefined,
      );
      expect(compositionError({ ...stock, ...change })?.message).toBe(
        `capability '${id}' is in the composition, but the owner lists its absence: add its part`,
      );
      expect(compositionError({ ...stock, capabilities: without(...left) })?.message).toBe(
        `capability '${id}' is not in the composition, but the owner lists its part: add it to the composition`,
      );
    },
  );
});
