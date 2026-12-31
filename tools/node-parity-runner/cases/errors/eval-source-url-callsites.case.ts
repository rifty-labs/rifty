import type { ParityCase } from '../../src/types.ts';

// Code given to `eval` / `Function` with its own `//# sourceURL` names its frames by it, whatever the
// scheme: `http:`, `https:` and `blob:` are rifty's own addresses in a browser, not the program's (F10).
export default {
  code: String.raw`
    const vm = require('node:vm');
    const main = (text) => String(text).replace(/[^\s(]*main\.js/g, 'main.js');
    const site = (s) =>
      [s.getFileName(), s.getScriptNameOrSourceURL(), s.isEval(), s.getEvalOrigin(), s.getLineNumber(),
        s.getColumnNumber(), s.getFunctionName(), String(s)].map(main).join(' | ');
    const show = (label, make) => {
      let error;
      try { error = make(); } catch (thrown) { error = thrown; }
      console.log(label, main(error.stack.split('\n')[1].trim()));
      const hook = Error.prepareStackTrace;
      Error.prepareStackTrace = (_, sites) => sites;
      let sites;
      try { sites = make().stack; } catch (thrown) { sites = thrown.stack; }
      Error.prepareStackTrace = hook;
      console.log('  ', site(sites[0]));
    };
    const own = (url) => '\n//# sourceURL=' + url;
    for (const url of ['https://cdn.example.test/lib.js', 'http://localhost:3000/lib.js', 'blob:example',
      'blob:https://cdn.example.test/0a1b', 'webpack-internal:///./src/index.js', 'file:///app/gen.js', 'gen.js',
      '/app/gen.js']) {
      console.log(url);
      show('direct', function outer() { return eval("new Error('x')" + own(url)); });
      show('indirect', () => (0, eval)("new Error('x')" + own(url)));
      show('Function', () => new Function("return new Error('x')" + own(url))());
      show('nested', function outer() { return eval('eval("new Error(\'x\')' + own(url).replace('\n', '\\n') + '")'); });
      show('called later', () => (0, eval)("(function lib() { return new Error('x') })" + own(url))());
      show('thrown', () => (0, eval)("function lib() { throw new TypeError('bad') }\nlib()" + own(url)));
      show('runInThisContext', () => vm.runInThisContext("new Error('x')", { filename: url }));
      show('Script', () => new vm.Script("(function f() { return new Error('x') })", { filename: url }).runInThisContext()());
    }
  `,
} satisfies ParityCase;
