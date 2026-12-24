import { afterEach, describe, expect, it, vi } from 'vitest';
import { NodeProcess } from '../../../packages/runtime-js/src/builtins/process.ts';

/** A rifty process has `versions.node` and `getBuiltinModule`: the engine must not take it for Node. */
describe('sqlite engine loaded under a rifty process', () => {
  const savedProcess = globalThis.process;

  afterEach(() => {
    globalThis.process = savedProcess;
  });

  it("does not read the guest's getBuiltinModule", async () => {
    vi.resetModules();
    const guest = new NodeProcess();
    expect(typeof guest.getBuiltinModule).toBe('function');
    let read = 0;
    Object.defineProperty(guest, 'getBuiltinModule', {
      get: () => {
        read++;
        return undefined;
      },
    });
    globalThis.process = guest as unknown as NodeJS.Process;
    await import('../../../packages/net/src/sqlite/engine.ts');
    expect(read).toBe(0);
  });
});
