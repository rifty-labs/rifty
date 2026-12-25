import { realmRecord } from '@riftydev/io';
import { afterEach, expect, it } from 'vitest';
import { resolveVmEngineName } from './engine-name.ts';

afterEach(() => {
  Reflect.deleteProperty(realmRecord, 'browserGlobals');
});

it("reads the host's `__RIFTY_VM_ENGINE` where a program's realm keeps it (ADR-0675)", () => {
  expect(resolveVmEngineName()).toBe('quickjs');
  realmRecord.browserGlobals = { __RIFTY_VM_ENGINE: 'rewrite' };
  expect(resolveVmEngineName()).toBe('rewrite');
});
