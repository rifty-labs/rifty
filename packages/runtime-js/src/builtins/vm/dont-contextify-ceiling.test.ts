/**
 * Rifty ceiling contract of the QuickJS engine, not Node parity: it contextifies a given object only
 * (ADR-0142, ADR-0464), so every entry that would build a `DONT_CONTEXTIFY` context throws
 * `NotImplementedError('vm.createContext.DONT_CONTEXTIFY')`. The `host` engine gives what Node gives
 * (`tools/node-parity-runner/cases/vm/dont-contextify.case.ts`); here, its same entries against Node's `vm`.
 */
import * as nodeVm from 'node:vm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setVmEngineOverride } from './engine-config.ts';
import vm from './index.ts';

afterEach(() => setVmEngineOverride(undefined));

function thrownBy(call: () => unknown): unknown {
  try {
    call();
  } catch (error) {
    return error;
  }
  return undefined;
}

function expectCeiling(call: () => unknown): void {
  const error = thrownBy(call);
  expect(error).toBeInstanceOf(Error);
  expect(error).toMatchObject({
    name: 'NotImplementedError',
    feature: 'vm.createContext.DONT_CONTEXTIFY',
  });
  expect((error as Error).message).toMatch(/^Not implemented: vm\.createContext\.DONT_CONTEXTIFY/u);
}

describe('quickjs: vm.constants.DONT_CONTEXTIFY is a named ceiling', () => {
  const { DONT_CONTEXTIFY } = vm.constants;
  beforeEach(() => setVmEngineOverride('quickjs'));

  it('createContext(DONT_CONTEXTIFY) throws, with or without valid options', () => {
    expectCeiling(() => vm.createContext(DONT_CONTEXTIFY));
    expectCeiling(() => vm.createContext(DONT_CONTEXTIFY, { name: 'jsdom' }));
  });

  it('runInNewContext and Script.runInNewContext with DONT_CONTEXTIFY throw the same ceiling', () => {
    expectCeiling(() => vm.runInNewContext('1 + 1', DONT_CONTEXTIFY));
    expectCeiling(() => new vm.Script('1 + 1').runInNewContext(DONT_CONTEXTIFY));
  });

  it('a symbol that is not DONT_CONTEXTIFY is not the ceiling', () => {
    const error = thrownBy(() => vm.createContext(Symbol('vm_context_no_contextify')));
    expect(error).not.toMatchObject({ name: 'NotImplementedError' });
  });
});

describe('host: the same entries as in Node', () => {
  beforeEach(() => setVmEngineOverride('host'));
  const both = (row: (api: typeof nodeVm) => unknown) =>
    expect(row(vm as unknown as typeof nodeVm)).toEqual(row(nodeVm));

  it('createContext(DONT_CONTEXTIFY), with or without valid options', () => {
    both(({ createContext, constants, isContext, runInContext }) =>
      [undefined, { name: 'jsdom' }].map((options) => {
        const made = createContext(constants.DONT_CONTEXTIFY, options);
        return [isContext(made), runInContext('globalThis', made) === made, Object.keys(made)];
      }),
    );
  });

  it('runInNewContext and Script.runInNewContext with DONT_CONTEXTIFY', () => {
    both(({ runInNewContext, Script, constants }) => [
      runInNewContext('1 + 1', constants.DONT_CONTEXTIFY),
      new Script('1 + 1').runInNewContext(constants.DONT_CONTEXTIFY),
    ]);
  });
});
