import type { ParityCase } from '../../src/types.ts';

/** Repeated stars, distinct requests for one module and CJS stars share a barrel. */
const c: ParityCase = {
  kind: 'esm',
  setup: {
    files: {
      'order.cjs': 'module.exports = [];',
      'z.mjs': `
        import order from './order.cjs';
        order.push('first');
        export let count = 0;
        export function bump() { count++; }
        export const conflict = 1;
      `,
      'a.mjs': `
        import order from './order.cjs';
        order.push('last');
        export const conflict = 2;
      `,
      'middle.cjs': "require('./order.cjs').push('middle'); exports.middle = 42;",
      'all.mjs': `
        export * from './z.mjs';
        export * from './middle.cjs';
        export * from './z.mjs';
        export * from '././z.mjs';
        export * as first from './z.mjs';
        export * from './a.mjs';
      `,
    },
  },
  code: `
    import * as all from './all.mjs';
    import order from './order.cjs';
    all.bump();
    console.log(order.join(','), all.count, all.first.count, all.middle, 'conflict' in all);
  `,
  expected: 'first,middle,last 1 1 42 false\n',
};

export default c;
