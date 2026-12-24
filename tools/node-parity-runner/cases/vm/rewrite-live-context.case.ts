import type { ParityCase } from '../../src/types.ts';

// The `rewrite` engine (ADR-0649) the way jest and jsdom use a context: modules called with the
// host's `module`, a window that is its own property, code built at run time, stacks and source text.
export default {
  code: `
    globalThis.__RIFTY_VM_ENGINE = 'rewrite';
    const vm = require('node:vm');

    const window = { console, seen: [] };
    window.window = window;
    vm.createContext(window);
    const load = (source, filename) => {
      const script = new vm.Script('({"wrapper":function(module,exports,require){' + source + '\\n}});', {
        filename, displayErrors: true, columnOffset: -42,
      });
      const module = { exports: {} };
      script.runInContext(window).wrapper.call(module.exports, module, module.exports, load);
      return module.exports;
    };
    const dep = load('exports.add = (a, b) => a + b; window.loaded = 1;', '/app/dep.js');
    const main = load('"use strict";\\nmodule.exports = class Main {\\n  fail(){ return 1 + missing.x }\\n};', '/app/main.js');
    console.log(dep.add(1, 2), window.loaded, main.name, main.toString());
    try { new main().fail(); } catch (e) {
      console.log(e.message, e.stack.split('\\n')[1].trim());
    }

    vm.runInContext(\`
      seen.push(window === globalThis, typeof process, typeof require);
      (0, eval)('var made = 1'); eval('seen.push(made)');
      seen.push(new Function('return this === window')(), (function(){}).constructor('leak = 1')());
      Date.now = () => 7; seen.push(Date.now());
    \`, window);
    console.log(window.seen.join(), window.made, window.leak, typeof leak, Date.now() !== 7);

    try { vm.runInContext('window.nothing.here()', window, '/app/x.js'); } catch (e) { console.log(e.message); }
    try { vm.runInContext('seen.nothing()', window); } catch (e) { console.log(e.message); }
    vm.runInContext('import("x")', window).catch((e) => console.log(String(e)));
  `,
} satisfies ParityCase;
