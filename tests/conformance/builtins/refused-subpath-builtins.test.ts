// `inspector/promises` (Node 24.16.0 builtin id, parity `modules/builtin-subpath-ids`): Node's member names link as
// imports, in the order of its module object, and every use but that of `Session` (parity `inspector/*`), a call or
// an object member's method, throws `NotImplementedError`.
import { createModuleLoader } from '@riftydev/runtime-js/loader';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';

it('named imports link and every use names the gap', async () => {
  const vfs = new MemoryFsSync();
  vfs.loadFixture({
    '/app/main.mjs': `
      import inspector, { Session } from 'node:inspector/promises';
      import * as ns from 'node:inspector/promises';
      const named = (run) => { try { run(); } catch (e) { return e.name + ' ' + e.feature; } };
      export const keys = Object.keys(ns).filter((k) => k !== 'default');
      export const uses = [
        typeof Session,
        named(() => inspector.open()),
        named(() => inspector.console.log('x')),
      ];
    `,
  });
  const ns = await createModuleLoader(vfs).import('/app/main.mjs', '/app/__entry__.mjs');
  expect(ns.keys).toEqual([
    'open',
    'close',
    'url',
    'waitForDebugger',
    'console',
    'Session',
    'Network',
    'NetworkResources',
    'DOMStorage',
  ]);
  expect(ns.uses).toEqual([
    'function',
    'NotImplementedError inspector/promises.open',
    'NotImplementedError inspector/promises.console.log',
  ]);
});
