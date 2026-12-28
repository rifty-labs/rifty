import type { ParityCase } from '../../src/types.ts';

const body = `
  import * as self from './self.mjs';
  console.log(self.z);
  try { console.log(self.a); } catch (e) { console.log(e.name); }
  export var z = 'last'
  export let a = 1, b = 2
  export const Object = 3
  export function bump() { a++; }
  console.log(self.z, self.a, self.b, self.Object);
`;

export default {
  setup: {
    files: {
      'sync/self.mjs': body,
      'async/self.mjs': `await 0;\n${body}`,
      'other.mjs': 'export const b = 0; export const c = 4;',
      'barrel.mjs': "export * from './async/self.mjs'; export * from './other.mjs';",
    },
  },
  code: `
    function inspect(ns) {
      ns.bump();
      console.log(Object.keys(ns).join(','), ns.a, ns.b, ns.z);
    }
    inspect(require('./sync/self.mjs'));
    import('./barrel.mjs').then(inspect);
  `,
} satisfies ParityCase;
