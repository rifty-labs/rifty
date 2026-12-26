import { realmRecord } from '@riftydev/io';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { vmEngineFromWorkerName, vmEngineWorkerName } from '../../internal/worker-vm-engine.ts';
import { loadSelectedVmEngine, resolveVmEngineName, setVmEngineOverride } from './engine-name.ts';
import * as vm from './index.ts';

afterEach(() => {
  setVmEngineOverride(undefined);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("reads the host's `__RIFTY_VM_ENGINE` where a program's realm keeps it (ADR-0675)", () => {
  expect(resolveVmEngineName()).toBe('host');
  realmRecord.browserGlobals = { __RIFTY_VM_ENGINE: 'quickjs' };
  try {
    expect(resolveVmEngineName()).toBe('quickjs');
  } finally {
    Reflect.deleteProperty(realmRecord, 'browserGlobals');
  }
});

describe('an engine name rifty does not know (ADR-0674)', () => {
  const refusal = {
    name: 'TypeError',
    message: "Unsupported node:vm engine 'rewrite': use 'host' (default) or 'quickjs'",
  };

  it.each([
    ['process.env', () => vi.stubEnv('__RIFTY_VM_ENGINE', 'rewrite')],
    ['globalThis', () => vi.stubGlobal('__RIFTY_VM_ENGINE', 'rewrite')],
    ['a parent process', () => setVmEngineOverride('rewrite')],
  ])('from %s: contexts and `Script` refuse it, the rest runs', (_from, select) => {
    select();
    expect(loadSelectedVmEngine()).toBeUndefined();
    expect(vm.runInThisContext('1 + 1')).toBe(2);
    expect(() => new vm.Script('1')).toThrow(expect.objectContaining(refusal));
    expect(() => vm.createContext({})).toThrow(expect.objectContaining(refusal));
    expect(() => vm.runInNewContext('1')).toThrow(expect.objectContaining(refusal));
  });

  it('as the option: refused before a Worker starts', () => {
    expect(() => vmEngineWorkerName('rewrite' as 'host')).toThrow(expect.objectContaining(refusal));
  });

  it('in the environment under an option or a parent that chose `host`: refused too', () => {
    vi.stubEnv('__RIFTY_VM_ENGINE', 'rewrite');
    setVmEngineOverride('host');
    expect(() => vm.runInNewContext('1')).toThrow(expect.objectContaining(refusal));
  });

  it('a refused `createContext` leaves no context behind', () => {
    const sandbox = {};
    vi.stubEnv('__RIFTY_VM_ENGINE', 'rewrite');
    expect(() => vm.createContext(sandbox)).toThrow(expect.objectContaining(refusal));
    expect(vm.isContext(sandbox)).toBe(false);
  });

  it('as the name of a Worker made by hand', () => {
    expect(() => vmEngineFromWorkerName('rifty-vm-engine=rewrite')).toThrow(
      expect.objectContaining(refusal),
    );
    expect(vmEngineFromWorkerName('my-worker')).toBeUndefined();
  });

  it('an empty variable selects nothing', () => {
    vi.stubEnv('__RIFTY_VM_ENGINE', '');
    expect(vm.runInNewContext('1 + 1')).toBe(2);
  });
});
