import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'esm',
  setup: {
    files: {
      'one.mjs': 'export const one = 1;',
      'two.mjs': 'export const two = 2;',
      'both.mjs': "export {one} from './one.mjs'; export {two} from './two.mjs';",
    },
  },
  code: `
    Object.defineProperty(Object.prototype, 'dependencyBySpecifier', {
      value: new Map(), configurable: true,
    });
    try {
      const both = await import('./both.mjs');
      console.log(both.one, both.two);
    } finally {
      delete Object.prototype.dependencyBySpecifier;
    }
  `,
  expected: '1 2\n',
};

export default c;
