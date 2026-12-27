import type { ParityCase } from '../../src/types.ts';

// Which arguments `node:vm` refuses, and in what words.
export default {
  code: `
    const vm = require('node:vm');
    const context = vm.createContext({});
    const values = [undefined, null, 5, 'x', true, 1n, [], {}, Object.create(null), () => 1, new Date(0), Symbol('q')];
    const show = (value) => (typeof value === 'object' && value !== null ? Object.prototype.toString.call(value) + (Object.getPrototypeOf(value) ? '' : ' of null') : String(value));
    const row = (name, run) => {
      try { console.log(name, show(run())); }
      catch (e) { console.log(name, 'throws', e.name, e.code, e.message, e instanceof TypeError); }
    };
    for (const value of values) {
      const r = (name, run) => row(name + ' ' + show(value), run);
      if (typeof value !== 'symbol' && show(value) !== '[object Object] of null') {
        r('code of Script', () => new vm.Script(value).runInThisContext());
        r('code', () => vm.runInContext(value, context));
        r('code in this context', () => vm.runInThisContext(value));
      }
      r('context', () => vm.runInContext('1', value));
      r('context of a Script', () => new vm.Script('1').runInContext(value));
      r('new context', () => vm.runInNewContext('1', value));
      r('new context of a Script', () => new vm.Script('1').runInNewContext(value));
      r('createContext', () => vm.createContext(value));
      r('options of Script', () => new vm.Script('1', value).runInThisContext());
      r('options', () => vm.runInContext('1', context, value));
      r('options in this context', () => vm.runInThisContext('1', value));
      r('options of a run', () => new vm.Script('1').runInContext(context, value));
      r('options of a run in this context', () => new vm.Script('1').runInThisContext(value));
      r('isContext', () => vm.isContext(value));
      r('options of createContext', () => vm.createContext({}, value));
      for (const name of ['filename', 'lineOffset', 'columnOffset', 'displayErrors', ...(value === true ? [] : ['breakOnSigint', 'produceCachedData'])])
        r(name, () => vm.runInContext('1', context, { [name]: value }));
      for (const name of ['filename', 'lineOffset', 'columnOffset'])
        r(name + ' of Script', () => new vm.Script('1', { [name]: value }).runInThisContext());
      for (const name of ['name', 'codeGeneration'])
        r(name, () => vm.createContext({}, { [name]: value }));
      for (const name of ['strings', 'wasm'])
        r(name, () => vm.createContext({}, { codeGeneration: { [name]: value } }));
      if (value !== undefined) r('microtaskMode', () => vm.createContext({}, { microtaskMode: value }));
      if (typeof value !== 'string' && value !== undefined) r('origin', () => vm.createContext({}, { origin: value }));
      if (value !== true) {
        r('breakOnSigint of a run', () => new vm.Script('1').runInContext(context, { breakOnSigint: value }));
        r('produceCachedData of Script', () => new vm.Script('1', { produceCachedData: value }).runInThisContext());
      }
      if (typeof value !== 'function')
        r('importModuleDynamically of createContext', () => vm.createContext({}, { importModuleDynamically: value }));
      if (value !== undefined && typeof value !== 'function')
        r('importModuleDynamically', () => new vm.Script('1', { importModuleDynamically: value }));
    }
    const wrong = { filename: 1, lineOffset: 'a', columnOffset: 'b', displayErrors: 5, importModuleDynamically: 5 };
    row('the first', () => vm.runInContext('1', context, wrong));
    row('the first of createContext', () => vm.createContext({}, { importModuleDynamically: 1, microtaskMode: 1, codeGeneration: { strings: 2 } }));
    row('the object before the options', () => vm.createContext(5, { name: 5 }));
    const heir = Object.create(context);
    row('isContext of an heir', () => vm.isContext(heir));
    row('an heir as the context', () => vm.runInContext('1', heir));
    row('an heir as parsingContext', () => vm.compileFunction('return 1', [], { parsingContext: heir })());
    row('createContext of an heir', () => vm.isContext(vm.createContext(heir)));
    row('the second of createContext', () => vm.createContext({}, { importModuleDynamically: 1, microtaskMode: 1 }));
    row('the first of a run', () => new vm.Script('1').runInContext(context, { breakOnSigint: 1, displayErrors: 5 }));
    row('the first of Script', () => new vm.Script('1', wrong));
    row('the first in this context', () => vm.runInThisContext('1', { ...wrong, filename: 'a' }));
    for (const lineOffset of [1.5, 2 ** 31, -(2 ** 31) - 1, NaN, -1]) row('lineOffset ' + lineOffset, () => vm.runInContext('1', context, { lineOffset }));
  `,
} satisfies ParityCase;
