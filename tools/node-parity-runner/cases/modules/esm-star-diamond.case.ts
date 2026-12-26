import type { ParityCase } from '../../src/types.ts';

// Two paths share a cycle and a live binding. The same module supplies distinct bindings for clash.
const c: ParityCase = {
  kind: 'esm',
  setup: {
    files: {
      'root.mjs': "export * from './left.mjs'; export * from './right.mjs';",
      // A query and an export name can both follow a NUL in a concatenated lookup key.
      'left.mjs': `
        export * from './shared.mjs';
        export { x as clash } from './leaf.mjs';
        export { '?q\\0x' as odd } from './query.mjs';
      `,
      'right.mjs': `
        export * from './shared.mjs';
        export { y as clash } from './leaf.mjs';
        export { x as odd } from './query.mjs?q';
      `,
      'query.mjs': "const a = 1; export { a as '?q\\0x' }; export const x = 2;",
      'shared.mjs': "export * from './leaf.mjs'; export * from './left.mjs';",
      'leaf.mjs': 'export let x = 1; export const y = 2; export function inc() { x++; }',
      'bad.mjs': "import { clash } from './root.mjs'; console.log(clash);",
    },
  },
  code: `
    import { registerHooks } from 'node:module';
    const events = [];
    const hooks = registerHooks({
      resolve(s, ctx, next) { events.push('resolve ' + s); return next(s, ctx); },
      load(url, ctx, next) { events.push('load ' + url.split('/').pop()); return next(url, ctx); },
    });
    try {
      const root = await import('./root.mjs');
      console.log(Object.keys(root).join(','), root.x);
      root.inc();
      console.log(root.x, root.y);
      await import('./bad.mjs').catch(e => console.log(e.name));
      console.log(events.join(' '));
    } finally {
      hooks.deregister();
    }
  `,
};

export default c;
