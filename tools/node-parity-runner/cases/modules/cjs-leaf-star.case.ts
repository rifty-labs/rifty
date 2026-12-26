import type { ParityCase } from '../../src/types.ts';

const count = 512;
const c: ParityCase = {
  kind: 'esm',
  setup: {
    files: {
      'icons.cjs': Array.from({ length: count }, (_, i) => `exports.icon${i} = ${i};`).join('\n'),
      'bridge.mjs': `
        export * from './icons.cjs';
        export let icon0 = -1;
        export function bump() { icon0++; }
      `,
    },
  },
  code: `
    import * as icons from './bridge.mjs';
    import outer from './icons.cjs';
    console.log(Object.keys(icons).length, 'default' in icons, icons['module.exports'] === outer);
    console.log(icons.icon0);
    icons.bump();
    outer.icon1 = -1;
    console.log(Array.from({ length: ${count} }, (_, i) => icons['icon' + i] === i).every(Boolean));
  `,
};

export default c;
