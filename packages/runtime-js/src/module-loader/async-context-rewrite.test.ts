import { describe, expect, it } from 'vitest';
import { withoutInsertions } from '../internal/async-context-text.ts';
import { rewriteScript } from './async-context-rewrite.ts';

const FORMS: Record<string, string> = {
  await: 'async function f(a) { await a; await (a, 1); await/**/a }',
  'async arrows': 'const f = async (a) => await a, g = async a => a, h = async () => ({ a: 1 });',
  returns: 'async function f(a) { if (a) return a, { a }; return (a) } async () => { return a\n}',
  'try, catch, finally':
    'async function f() { try { await 1 } catch {} try { await 1 } catch ({ a }) { a } finally { 1 } }',
  'for await':
    'async function f(x) { l: for await (const a of x) if (a) continue l; for await (a of x); }',
  'async generator': 'async function* f(x) { const a = yield; yield x; yield* x; return x }',
  'await using': 'async function f(x) { { await using a = x; a } await using b = x; }',
  'its names in the source': 'async function f(ª, ªª) { const ªc = "1ª"; await ªc; return ª }',
  'for await, sequence, yield* call':
    'async function* f(x) { for await (const a of (1, x)); yield* (1, x); yield* x.y("\\""); for await (await using a of x) a; for (await using a of x) { } for (await using a = x; ;) break }',
  'awaited callees':
    'async function f(a) { (await a)(); (await a)`x`; (0,await a)(); (await a).b(); new (await a)() }',
  'minified try':
    'async()=>{try{await 1}catch(e){try{f()}catch{}}finally{try{g()}finally{}}for await(a of b){try{a()}finally{}}}',
  minified: 'x={async f(){await 1;g()},h:async()=>{await g()},i:async()=>(0,await g())}',
  directives:
    'async function f() { "use strict"; await 1 } async function g() { "use strict"\n await 1 }',
  'comments at the end': 'async function f() { await 1 // x\n } async () => await 1 // y',
  nested: 'async function f() { return async () => { await (async () => { await 1 })() } }',
};

describe('the async context rewrite', () => {
  it.each(Object.entries(FORMS))(
    '%s: compiles, moves no line, its text reads back',
    (_, source) => {
      const { source: rewritten } = rewriteScript(source);
      expect(rewritten).not.toBe(source);
      expect(() => new Function(rewritten)).not.toThrow();
      expect(rewritten.split('\n').length).toBe(source.split('\n').length);
      expect(withoutInsertions(rewritten)).toBe(source);
    },
  );

  it('leaves text without a suspension, or that does not parse, alone', () => {
    for (const source of ['function f() { return 1 }', '// await', 'async function f( {'])
      expect(rewriteScript(source)).toEqual({ source, shifts: [] });
  });

  it('adds one global, not enumerable; a source holding its name gets a longer one', () => {
    rewriteScript('async () => { await 1 }');
    expect(Object.getOwnPropertyDescriptor(globalThis, 'ª')).toMatchObject({
      configurable: false,
      enumerable: false,
      writable: false,
    });
    expect(rewriteScript('async (ª) => { await ª }').source).toContain(
      'new(ªª.a)(await new(ªª.w)(',
    );
  });
});
