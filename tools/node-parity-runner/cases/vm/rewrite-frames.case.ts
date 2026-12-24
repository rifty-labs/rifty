import type { ParityCase } from '../../src/types.ts';

// ADR-0654: a context script runs through `eval`, where V8 names every nameless function `eval`.
// Under vitest the stack text is vitest's, so the text itself is compared here.
export default {
  code: `
    globalThis.__RIFTY_VM_ENGINE = 'rewrite';
    const vm = require('node:vm');
    const code = [
      'const at = (f, self) => { try { f.call(self) } catch (e) { return e } };',
      'const fail = async () => { await 0; nope };',
      'Promise.all([',
      '  at(() => { nope }, {}), at(() => { nope }), at(function () { nope }, {}),',
      '  at(function () { nope }), at(() => { nope }, new Map()), at(function () { nope }, this),',
      '  at(() => new (class { constructor() { nope } })()), at(() => new (function () { nope })()),',
      '  at(() => { const o = {}; o.k = (0, () => { nope }); o.k() }), at(() => [() => { nope }][0]()),',
      '  (async () => { await fail() }).call({}), (async () => { await fail() })(),',
      '  (async function named() { await fail() })(), ({ async m() { await fail() } }).m(),',
      '  at(() => { [1].map(() => { nope }) }),',
      '].map((p) => Promise.resolve(p).catch((e) => e)))',
    ].join('\\n');
    vm.runInNewContext(code, {}, { filename: '/a.js' }).then((errors) => {
      for (const e of errors)
        console.log(e.stack.split('\\n').filter((line) => line.includes('/a.js:')).join('\\n'));
    });
  `,
} satisfies ParityCase;
