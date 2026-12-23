/** The engine's error for an awaited or yielded value it cannot use: its text and place in the stack. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'cjs',
  patchesSharedRealm: true,
  code: `
    const of = (error) => { const [head, frame] = error.stack.split('\\n'); return head + ' @' + /:(\\d+)\\)?$/.exec(frame)?.[1]; };
    const none = undefined, one = 1, some = { x: 1, deep: {} };
    const quoted = async () => { await 1; };
    const rows = {
      async 'a function quoted, extends'() { class A extends quoted {} },
      async 'a function quoted, construct'() { Reflect.construct(quoted, []) },
      async 'a function quoted, receiver'() { Map.prototype.get.call(quoted, 1) },
      async call() { (await one)() },
      async 'method of a value'() { (await some).missing() },
      async 'method, computed'() { (await some)['x']() },
      async deep() { (await some).deep.missing() },
      async optional() { (await some)?.x() },
      async construct() { new (await one)() },
      async 'construct a member'() { new (await some).K() },
      async tag() { (await one)\`x\` },
      async 'object pattern'() { const { a } = await none },
      async 'nested pattern'() { const { a: { b } } = await some },
      async 'pattern of a member'() { const { a } = (await some).y },
      async 'array pattern'() { const [a] = await none },
      async 'array pattern, number'() { const [a] = await one },
      async 'for of'() { for (const x of await one); },
      async spread() { [...await one] },
      async 'spread argument'() { of(...await one) },
      async property() { (await none).x },
      async 'property of a member'() { (await some).y.z },
      async assignment() { (await none).x = 1 },
      async operators() { ((await one) + 1)() },
      async 'an operand'() { (1 && await one)() },
      async key() { some[await 'k']() },
      async instance() { 1 instanceof await one },
      async 'in'() { 'a' in await one },
      async superclass() { class A extends (await one) {} },
      async 'a call in the operand'() { await one() },
      async 'a member in the operand'() { await none.x },
      async *'yielded'() { (yield 1)() },
      async *'yielded member'() { (yield 1).x },
      async 'returned member'() { return none.x },
      async 'this of the callee'() { return (await function () { 'use strict'; return this })() },
      async 'this of a tag'() { return (await function () { 'use strict'; return this })\`\` },
    };
    (async () => {
      for (const [name, row] of Object.entries(rows)) {
        try {
          const result = row();
          if (result.next) { await result.next(); await result.next(); } else console.log(name, await result);
        } catch (error) { console.log(name, of(error)); }
      }
    })();
  `,
};

export default c;
