import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it } from 'vitest';
import { HostFunction } from '../internal/host-function.ts';
import { createModuleLoader } from './loader.ts';
import { installRealmFunction } from './realm-function.ts';

// Guest-visible behaviour against live Node: parity modules/global-function-access. Here: which
// realms get rifty's `Function`, and that rifty itself never runs a guest's.

function load(source: string): unknown {
  const vfs = new MemoryFsSync();
  vfs.loadFixture({ '/a.cjs': source });
  return createModuleLoader(vfs).require('/a.cjs', '/entry.cjs');
}

describe('realm Function (ADR-0630)', () => {
  // First: this file's worker is one realm and the swap is for good.
  it("a loader alone leaves an embedder's realm its own", () => {
    const own = globalThis.Function;
    expect(load('module.exports = [Function, new Function("return 1")()];')).toEqual([own, 1]);
    expect([globalThis.Function, (() => {}).constructor]).toEqual([own, own]);
    expect(own).toBe(HostFunction);
  });

  describe('installed', () => {
    afterEach(() => {
      globalThis.Function = (() => {}).constructor as FunctionConstructor;
    });

    it('is one value, installed once', () => {
      installRealmFunction();
      const shared = globalThis.Function;
      installRealmFunction();
      expect(globalThis.Function).toBe(shared);
      expect(shared).not.toBe(HostFunction);
      expect(load('module.exports = [Function, (() => {}).constructor];')).toEqual([
        shared,
        shared,
      ]);
    });

    it("rifty compiles a module with the engine's after a guest replaced or deleted it", () => {
      installRealmFunction();
      const guest = (() => {
        throw new Error('guest constructor called');
      }) as unknown as FunctionConstructor;
      globalThis.Function = guest;
      expect(load('module.exports = [Function === globalThis.Function, 1];')).toEqual([true, 1]);
      Reflect.deleteProperty(globalThis, 'Function');
      expect(load('module.exports = typeof Function;')).toBe('undefined');
    });
  });
});
