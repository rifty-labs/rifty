import type { ParityCase } from '../../src/types.ts';

// Code a context script gives to `eval` is placed by the script's own name, not rifty's identity of it.
// V8 keeps no position of the call there (compat, "`eval` / `new Function` called inside …").
export default {
  code: `
    globalThis.__RIFTY_VM_ENGINE = 'rewrite';
    const vm = require('node:vm');
    const show = (e) => {
      const line = e.stack.split('\\n').find((text) => text.includes('eval at'));
      console.log(line.replace(/(\\/a\\.js):\\d+:\\d+/, '$1'));
    };
    for (const code of ['eval("nope")', '(function f(){ eval("\\\\n nope") })()'])
      try { vm.runInNewContext(code, {}, { filename: '/a.js' }) } catch (e) { show(e) }
  `,
} satisfies ParityCase;
