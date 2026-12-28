import { describe, expect, it } from 'vitest';
import { withoutInsertions } from '../internal/async-context-text.ts';
import { transformEsm } from './esm-ast.ts';
import { rewriteScript } from './script-rewrite.ts';

const FORMS: Record<string, string> = {
  await: 'async function f(a) { await a; await (a, 1); await/**/a }',
  'async arrows': 'const f = async (a) => await a, g = async a => a, h = async () => ({ a: 1 });',
  returns: 'async function f(a) { if (a) return a, { a }; return (a) } async () => { return a\n}',
  'try, catch, finally':
    'async function f() { try { await 1 } catch {} try { await 1 } catch ({ a }) { a } finally { 1 } }',
  'try, catch, finally, each awaits':
    'async function f(g) { try { await 1 } catch ({ a }) { await a } finally { await 2 } try { try { await 1 } catch (e) { } } finally { return } try { await using a = g } catch ([a]) { } try{for await(a of g)a}catch({}){}finally{} }',
  'try, minified':
    'async()=>{f();try{await 1}catch(e){}finally{}f();try{await 1}catch({a}){}f();try{await using a=b}finally{}f();try{for await(a of b);}catch({a}){}finally{}};async function f(){try{}catch{}}',
  'returns a finally may overrule':
    'async function f(p, q) { try { await 0; return p } finally { if (q) return } } async (p) => { while (1) try { await 0; return p } finally { try { return p } finally { p() } break } }',
  'returns an iterator or a disposer may overrule':
    'async (p) => { await 0; try { for (const x of p) return x } catch {} try { using y = p; return y } catch ({ a }) { a } finally { p() // a\n} try { return p } catch (e) {} finally { } }; async(p)=>{try{return p}catch{f()}finally{f()}await 1}',
  "a catch's name of the rewrite's letter":
    'async (p) => { try { await p } catch (ª) { ª } try { return p } catch (ªq) { ªq } finally { p() } }',
  'returns, minified':
    'async function f(){return(1)}async function g(){await 1;return(a)}async()=>(await 1,a);async()=>{return(await 1)};async()=>(1);x={async m(){return[1]},async n(){return`1`},async o(){return/1/},async*p(){return(1)}};async()=>{return/*a*/(1);}',
  'catch without a name, empty but for a comment':
    'async function f() { try { await 1 } catch { /* a */ } try { await 1 } catch { // b\n } }',
  'for await':
    'async function f(x) { l: for await (const a of x) if (a) continue l; for await (a of x); }',
  'async generator': 'async function* f(x) { const a = yield; yield x; yield* x; return x }',
  'await using': 'async function f(x) { { await using a = x; a } await using b = x; }',
  'await using, several':
    'async (x) => { await using a = x, b = (x) , c = x } /* , */; async(x)=>{{await using a=x,b=x;a}};async (x) => {\n  await using a = x /* , */, // ,\n    b = x // ,\n    , /* , */ c = x\n  a }',
  'await using, several, HTML comments':
    'async (x) => { await using a = x\n--> ,\n, b = x <!-- ,\n, c = x }',
  'its names in the source': 'async function f(ª, ªª) { const ªc = "1ª"; await ªc; return ª }',
  'for await, sequence, yield* call':
    'async function* f(x) { for await (const a of (1, x)); yield* (1, x); yield* x.y("\\""); for await (await using a of x) a; for (await using a of x) { } }',
  'awaited callees':
    'async function f(a) { (await a)(); (await a)`x`; (0,await a)(); (await a).b(); new (await a)() }',
  'minified try':
    'async()=>{try{await 1}catch(e){try{f()}catch{}}finally{try{g()}finally{}}for await(a of b){try{a()}finally{}}}',
  minified: 'x={async f(){await 1;g()},h:async()=>{await g()},i:async()=>(0,await g())}',
  eval: 'async function f(x) { eval(x); eval(g(x)); eval((0, x)); eval((0, g(x)), 1); return await eval("1") }',
  labels:
    'async function f(x) { l: for (;;) for await (const a of x) { if (a) break l; else continue l } l: { for await (const a of x) break l } }',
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

  it("runs a catch whose name has the rewrite's letter", async () => {
    const names = ['ª', 'ªe', 'ªc', 'ªq'];
    for (const name of names) {
      const source = `(async () => { try { await 0; throw 1 } catch (${name}) { return ${name} } finally { 1 } })()`;
      expect(await new Function(`return ${rewriteScript(source).source}`)()).toBe(1);
    }
  });

  it('leaves alone text without a suspension, or that does not parse', () => {
    for (const source of [
      'function f() { return 1 }',
      '// await',
      'async function f( {',
      // Only an async one that is left alone ends the notes by reason (`ª.u`).
      'function f() { function g() {} function g() {} } /* await */',
    ])
      expect(rewriteScript(source)).toEqual({ source, shifts: [] });
  });

  it('says of a body it leaves alone that it runs', () => {
    for (const body of [
      'await x; { for (await using a = x; ;) break }',
      'await x; function g() {} function g() {}',
      "'use strict'; for (await using a = x, b = x; ;) break",
    ]) {
      const source = `async function f(x) {${body}}`;
      const { source: rewritten } = rewriteScript(source);
      expect(rewritten.replace(/;?ª\.u;/, '')).toBe(source);
      expect(rewritten).not.toBe(source);
      expect(withoutInsertions(rewritten)).toBe(source);
    }
  });

  it('gives a module whose top level alone names the cell its name', () => {
    transformEsm('await 0; const s = "ªªªª"; for (await using a = null; ;) break;', '/a.mjs');
    expect(Object.hasOwn(globalThis, 'ªªªªª')).toBe(true);
  });

  it('adds one global, not enumerable; a source holding its name gets a longer one', () => {
    rewriteScript('async () => { await 1 }');
    expect(Object.getOwnPropertyDescriptor(globalThis, 'ª')).toMatchObject({
      configurable: false,
      enumerable: false,
      writable: false,
    });
    expect(rewriteScript('async (ª) => { await ª }').source).toContain(
      'new(ªª?.a)(await new(ªª.w)(',
    );
  });
});
