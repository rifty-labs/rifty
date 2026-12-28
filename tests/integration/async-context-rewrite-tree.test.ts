import { describe, expect, it } from 'vitest';
import { rewriteScript } from '../../packages/runtime-js/src/module-loader/script-rewrite.ts';
import type { Options } from './async-context-rewrite/acorn.ts';
import { treeDifference } from './async-context-rewrite/tree.ts';

const options: Options = { ecmaVersion: 'latest' };
const rewritten = (source: string): string => rewriteScript(source).source;

// The comparison behind `async-context-rewrite.opt-in.test.ts` finds what is no insertion.
describe('the tree of a rewritten text', () => {
  it.each([
    '(async () => { await 1; (0, await 2, 3); (0, await 4); await (await f)(); })()',
    '(async () => { for await (const x of [1]) ; for await (const x of [1]) { f(x); } })()',
    '(async () => { { await using a = b; f(a); } l: for await (const x of y) continue l; })()',
    '(async function* () { yield\n[1].map(f); const a = yield\n(f)(); return yield\n+1 })()',
    'async (a) => ({ a: await a })',
    '(async function* () { return 0, yield })()',
    'async () => (0, await 1)',
    '(async () => { "use strict"; f(); })()',
    'async () => f()',
    '(async () => { try { await 1; } catch (e) { f(e); } })()',
    '(async () => { try { await 1; } catch { f(); } try { await 1; } catch {} })()',
  ])('is that of its source: %s', (source) => {
    expect(rewritten(source)).not.toBe(source);
    expect(treeDifference(source, rewritten(source), options)).toBeUndefined();
  });

  it.each([
    ['a statement after the guard', '}finally{ªc.x}', '}finally{ªc.x}return 2'],
    ['a catch', 'throw ªc.o(ªe)', 'return 2'],
    ['a catch that throws another', 'throw ªc.o(ªe)', 'throw ªc.o(f)'],
    ['another operand', 'return new', 'return 0,2,new'],
    ['a statement in a loop', 'f(x);}', 'f(x);}return 2'],
    ['a statement beside a loop', '}/*ª*/finally{ªc.r}', '}/*ª*/finally{ªc.r;f()}'],
  ])('is not with %s', (_, from, to) => {
    const source = '(async () => { for await (const x of [1]) {f(x);} return await 1 })()';
    const text = rewritten(source);
    expect(text).toContain(from);
    expect(treeDifference(source, text.replace(from, to), options)).toBeTypeOf('string');
  });
});
