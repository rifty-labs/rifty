import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it, vi } from 'vitest';
import { createModuleLoader } from './loader.ts';

// This realm, as the isolate host's, has no browser's `XMLHttpRequest` to hide.
it.each(['/app.cjs', '/app.mjs'])(
  '%s: an absent XMLHttpRequest is a ReferenceError',
  async (path) => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      [path]: `const read = (run) => { try { return run(); } catch (e) { return String(e); } };
globalThis.seen = [typeof XMLHttpRequest, read(() => new XMLHttpRequest()), read(() => XMLHttpRequest)];`,
    });
    const absent = 'ReferenceError: XMLHttpRequest is not defined';
    try {
      await createModuleLoader(vfs).import(path, '/');
      expect(Reflect.get(globalThis, 'seen')).toEqual(['undefined', absent, absent]);
    } finally {
      Reflect.deleteProperty(globalThis, 'seen');
    }
  },
);

it('a polyfill put on the global before the loader is read', async () => {
  class Polyfill {}
  vi.stubGlobal('XMLHttpRequest', Polyfill);
  vi.resetModules();
  try {
    const { embedderScope } = await import('./embedder-scope.ts');
    expect(embedderScope('typeof XMLHttpRequest')).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it('only a module that tests for the name pays for the lookups: sql.js, which makes one, does not', async () => {
  vi.stubGlobal('WorkerGlobalScope', class {});
  vi.stubGlobal('XMLHttpRequest', class {});
  vi.resetModules();
  try {
    const { embedderScope } = await import('./embedder-scope.ts');
    expect(embedderScope('typeof XMLHttpRequest')).toBeDefined();
    expect(embedderScope('new XMLHttpRequest()')).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});
