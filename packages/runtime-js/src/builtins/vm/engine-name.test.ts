import { afterEach, describe, expect, it, vi } from 'vitest';
import { vmEngineWorkerName } from '../../internal/worker-vm-engine.ts';
import { loadSelectedVmEngine, setVmEngineOverride } from './engine-name.ts';
import * as vm from './index.ts';

afterEach(() => {
  setVmEngineOverride(undefined);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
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

  it('an empty variable selects nothing', () => {
    vi.stubEnv('__RIFTY_VM_ENGINE', '');
    expect(vm.runInNewContext('1 + 1')).toBe(2);
  });
});
