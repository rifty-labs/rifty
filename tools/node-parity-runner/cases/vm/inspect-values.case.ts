import type { ParityCase } from '../../src/types.ts';

/** `util.inspect` and `%s` of values a `node:vm` context returns. */
export const inspectVmValues = (sources: string): string => `
    const vm = require('node:vm');
    const util = require('node:util');
    for (const src of [${sources}]) {
      const value = vm.runInNewContext(src);
      const cell = (f) => { try { return f(); } catch (e) { return 'throw ' + e.message; } };
      console.log(src, '|', cell(() => util.inspect(value)), '|', cell(() => util.format('%s', value)), '|', cell(() => util.inspect({ value }, { depth: 0 })));
    }
  `;
export const PLAIN = `
      '[]', '[1, [2, "a"]]', '({})', '({ a: 1, b: { c: [1] } })', 'Object.create(null)',
      'Object.assign(Object.create(null), { a: 1 })', 'class A { constructor() { this.x = 1 } }; new A()',
      'class B extends Array {}; B.from([1])',
      'new Date(0)', 'new Date(NaN)', 'new TypeError("m").message', '/a/g', 'new Uint8Array([1, 2])',
      'new Error("m").message', 'Object.prototype',
      '({ get a() { return 1 } })', 'Symbol("s")', '({ [Symbol("s")]: 1 })',
      '({ e: new Error("m") }).e instanceof Error', 'JSON',
`;
/** What QuickJS's membrane hides (`quickjs-inspect-values-declared`). */
export const HIDDEN = `
      '(function f() {})', '(class K {})', '() => 1', 'new Map([[1, { a: 1 }]])', 'new Set([1])',
      'Object.assign([1], { k: 1 })', 'Array.prototype', 'Object', 'new Number(3)', 'new Array(3)',
      'new (class D extends Date {})(0)', 'Object.assign(new Date(0), { x: 1 })',
`;
const c: ParityCase = { code: inspectVmValues(`${PLAIN}${HIDDEN}`) };

export default c;
