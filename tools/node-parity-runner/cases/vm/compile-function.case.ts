import type { ParityCase } from '../../src/types.ts';

// `vm.compileFunction` as jest 30 calls it: in a context or in the program's own, with a file name and
// offsets. A program that asks for a parameter Node's own assertion refuses dies there: not a row.
export default {
  code: `
    const vm = require('node:vm');
    const show = (value) => {
      if (typeof value === 'function') return String(value);
      if (typeof value !== 'object' || value === null) return Object.is(value, undefined) ? 'undefined' : value;
      return JSON.stringify(value, (key, v) => (v === undefined ? 'undefined' : typeof v === 'function' ? String(v) : v));
    };
    const place = (stack) => stack.split('\\n').filter((line) => /[/]z[/]t[.]js|evalmachine|<anonymous>:-?\\d/.test(line)).join('|');
    const row = (name, run) => {
      try { console.log(name, show(run())); }
      catch (e) { console.log(name, 'throws', e.name, e.code, e.message, e.name === 'SyntaxError' ? e.stack.split('\\n\\n')[0] : place(e.stack)); }
    };
    const context = vm.createContext({ x: 1, log: [] });
    for (const parsingContext of [undefined, context]) {
      const where = parsingContext ? 'context' : 'main';
      const global = parsingContext ? vm.runInContext('this', context) : globalThis;
      const compile = (code, params, options) => vm.compileFunction(code, params, { parsingContext, ...options });
      const at = { filename: '/z/t.js', lineOffset: 10, columnOffset: 4 };
      const r = (name, run) => row(where + ' ' + name, run);

      r('names', () => compile('return [a, typeof b, this === undefined, typeof require, typeof Array, typeof x]', ['a', 'b'])(5));
      r('text', () => compile('return a + b', ['a', 'b']));
      r('text of a rewritten body', () => compile(' /* x */ x = q => this.y + typeof z;\\n  if (a) { eval("1"); import(a) }', ['a']));
      r('text of a hashbang', () => compile('#!/bin/node\\nreturn 1'));
      r('text of async code', () => compile('return async () => { await a; }', ['a']));
      r('shape', () => { const f = compile('', ['a', 'b']); return [f.name, f.length, Object.getOwnPropertyNames(f), typeof f.prototype]; });
      r('constructor', () => { const f = compile(''); const F = parsingContext ? vm.runInContext('Function', context) : Function; return [f instanceof F, parsingContext ? 'shared' : f.constructor === F]; });
      r('this', () => compile('return this')() === global);
      r('this of strict code', () => compile('"use strict"; return this')());
      r('this given', () => compile('return this.q').call({ q: 3 }));
      r('new', () => { const F = compile('this.k = new.target === F', ['F']); return [new F(F).k]; });
      r('arguments', () => compile('arguments[0] = 9; return [a, arguments.length]', ['a'])(1, 2, 3));
      r('strict arguments', () => compile('"use strict"; arguments[0] = 9; return [a, arguments.length]', ['a'])(1, 2, 3));
      r('declares', () => { compile('var v1 = 1; let v2; function v3() {} v4 = v1;')(); const made = Object.keys(global).filter((k) => /^v\\d/.test(k)); delete global.v4; return made; });
      r('eval', () => compile('var l = 2; return [eval("l + a"), (0, eval)("typeof l")]', ['a'])(1));
      r('a parameter named as a global', () => compile('return Array + JSON', ['Array', 'JSON'])(1, 2));
      r('a parameter twice', () => compile('return a', ['a', 'a'])(1, 2));
      r('a comment at the end', () => compile('return 1 // x')());
      r('an html comment', () => compile('<!-- x\\nreturn 5')());
      r('its own name', () => { try { compile('null.x //# sourceURL=/z/t.js', [], { ...at, filename: '/q.js' })(); } catch (e) { return place(e.stack); } });
      r('a hashbang', () => compile('#!/usr/bin/env node\\nreturn 7')());
      r('code is kept apart', () => [compile('return a', ['a']), compile('return a', ['b', 'a'])].map((f) => f(1, 2)));
      r('a new one each time', () => compile('return 1') === compile('return 1'));

      for (const code of [
        '}); evil(function () {', '}', '} {', '/*', 'let a = 1; return a', '\\nlet x = ;', 'let = = 1;', 'import b from "b"',
        'super.x', 'return "b', 'if (1) {', '\\n  f(1, [\\n', 'return \`b', 'f(1', 'const c = 1;\\n\\tconst c = 2;', 'return )', 'await b', 'import.meta',
        '"use strict"; with (a) {}', 'break', 'return /(/', 'f(1 2)', 'f("a" b)', '/* a', 'return {a: 1', 'let x = 1;\\n\\n  }\\n', 'x = = "b"',
        'f(1\\n}', '\\ntest("a", () => {\\n  expect(1).toBe(1\\n});\\n', '\\ntest("a", () => {\\n  expect(f()).toBe(1);\\n  expect(f()\\n});', '\\nconst answer\\nexpect(answer).toBe(1)', 'test("a" () => {\\n})',
        'test("a", () => {\\n  f(1);\\n', 'const a: string = 1', 'const a', 'break foo', 'return 3a', 'a ?? b || c', 'a.#b', 'f({ a: 1 b: 2 })', 'const [a, b = c;', 'if (a {', 'throw', 'x = a b'])
        r('refuses ' + JSON.stringify(code), () => compile(code, ['a'], at));

      r('frame', () => compile('\\n  throw new Error("e")', [], at)());
      r('frame of the first line', () => compile(' throw new Error("e")', ['a', 'b'], at)());
      r('frame below zero', () => compile(' throw new Error("e")', [], { filename: '/z/t.js', lineOffset: -3, columnOffset: -1 })());
      r('frame beside await', () => compile('throw new Error("m");async()=>{await 1;await 2;await 3}', [], at)());
      r('frame of an inner function', () => compile(' return function inner() { missing.y }', ['a'], at)()());
      r('frame after a rewrite', () => compile('q = x => 1; log = typeof q; missing.y', ['x', 'log'], at)());
      r('call sites', () => {
        const { prepareStackTrace } = Error;
        Error.prepareStackTrace = (e, sites) => { const s = sites[0]; return [s.getFileName(), s.getLineNumber(), s.getColumnNumber(), s.getFunctionName(), s.isEval(), s.isNative()]; };
        try { return compile('return new Error("e").stack', [], at)(); } finally { Error.prepareStackTrace = prepareStackTrace; }
      });
    }

    const rows = [
      [5], [undefined], ['', 5], ['', null], ['', ['a', 5]], ['', undefined], ['', [], null], ['', [], 'x'], ['', [], []], [5, 5, 5], ['', 5, 5], ['', [5], { filename: 5 }],
      ...[
        { parsingContext: 5 }, { parsingContext: null }, { parsingContext: {} }, { filename: 5 }, { filename: null }, { columnOffset: 'a', lineOffset: 'b' },
        { lineOffset: 1.5 }, { lineOffset: 2 ** 31 }, { cachedData: 5 }, { produceCachedData: 1 }, { produceCachedData: false }, { contextExtensions: 5 }, { contextExtensions: [5] },
        { contextExtensions: [] }, { importModuleDynamically: 5 }, { importModuleDynamically: null }, { importModuleDynamically: Symbol('q') }, { filename: 5, columnOffset: 'a' }, { parsingContext: 5, filename: 5 },
        { importModuleDynamically: 5, parsingContext: 5 }, { cachedData: 5, importModuleDynamically: 5 }, { parsingContext: 5, produceCachedData: 1 },
        { contextExtensions: 5, importModuleDynamically: 5 }, { timeout: 'x', displayErrors: 5, breakOnSigint: 1, microtaskMode: 1 },
      ].map((options) => ['return 1', [], options]),
      ['}', [], { importModuleDynamically: 5 }],
    ];
    for (const args of rows) row('takes ' + show(args), () => vm.compileFunction(...args)());
    console.log(vm.compileFunction.name, vm.compileFunction.length);
  `,
} satisfies ParityCase;
