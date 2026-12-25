import type { ParityCase } from '../../src/types.ts';

/** A bound function is of no kind to V8, whatever its prototype (every zod 3 schema holds some). */
const c: ParityCase = {
  code: `
    const { inspect, types } = require('node:util');
    const o = { async m() {}, *g() {}, async *a() {} };
    for (const f of [async () => {}, async function named() {}, function* gen() {}, async function* both() {}, o.m, o.g, o.a, () => 1, class K {},
      async function noted() { // [native code]
      }]) {
      const bound = f.bind(null);
      for (const each of [f, bound, bound.bind(1)])
        console.log(inspect(each), inspect({ each }), types.isAsyncFunction(each), types.isGeneratorFunction(each));
    }
  `,
};

export default c;
