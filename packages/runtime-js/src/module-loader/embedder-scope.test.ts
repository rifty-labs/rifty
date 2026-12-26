import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { createModuleLoader } from './loader.ts';

// This realm, as the isolate host's, has no browser's `XMLHttpRequest` to hide.
it.each(['/app.cjs', '/app.mjs'])(
  '%s: an absent XMLHttpRequest is a ReferenceError',
  async (path) => {
    const vfs = new MemoryFsSync();
    vfs.writeFileSync(
      path,
      `const read = (run) => { try { return run(); } catch (e) { return String(e); } };
globalThis.seen = [typeof XMLHttpRequest, read(() => new XMLHttpRequest()), read(() => XMLHttpRequest)];`,
    );
    const absent = 'ReferenceError: XMLHttpRequest is not defined';
    try {
      await createModuleLoader(vfs).import(path, '/');
      expect(Reflect.get(globalThis, 'seen')).toEqual(['undefined', absent, absent]);
    } finally {
      Reflect.deleteProperty(globalThis, 'seen');
    }
  },
);
