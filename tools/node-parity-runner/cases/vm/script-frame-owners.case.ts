import type { ParityCase } from '../../src/types.ts';

// Whose a frame is, and what of the program's stays its own: `eval` code named as its script, a hook
// the script itself assigns, V8's own CallSite, an accessor on `Error.prepareStackTrace`. Own realm:
// no case before it touched the slot.
export default {
  patchesSharedRealm: true,
  code: `
    const vm = require('node:vm');
    const { value: native } = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace') ?? {};
    const raw = (e, trace) => trace;
    const told = (site) => [site.isEval(), site.getFileName(), site.getScriptNameOrSourceURL(), site.getFunctionName()].join();

    // First of all: nothing has touched the slot yet.
    const assigned = vm.runInThisContext('Error.prepareStackTrace = (e, trace) => trace; new Error()', { filename: '/v/hook.js' }).stack;
    console.log('assigned by the script', told(assigned[0]), assigned[0].getEvalOrigin());

    const sources = { plain: 'new Error()', again: ' new Error()', own: 'new Error()\\n//# sourceURL=/own.js', nested: '(0, eval)("new Error(ID)")', 'nested, own': '(0, eval)("new Error(ID)")\\n//# sourceURL=/own.js' };
    let id = 0; // V8 keeps the origin of an \`eval\` text it has compiled.
    for (const filename of ['/v/a.js', '/v/a b.js', '', undefined])
      for (const [name, source] of Object.entries(sources)) {
        Error.prepareStackTrace = raw;
        const [site] = vm.runInThisContext(source.replace('ID', id++), { filename }).stack;
        const proto = Object.getPrototypeOf(site);
        let clone;
        try { clone = JSON.stringify(structuredClone(site)); } catch (e) { clone = e.name; }
        console.log(JSON.stringify(filename), name, told(site), String(site.getEvalOrigin()).replace(/:\\d+:\\d+\\)$/, ')'), clone, proto.getLineNumber.call(site), Object.keys(site).length);
      }

    const nested = vm.runInThisContext('eval("new Error()\\\\n//# sourceURL=/v/n.js")', { filename: '/v/n.js' }).stack;
    console.log('eval of the script name', told(nested[0]), nested[0].getEvalOrigin(), '|', told(nested[1]));
    Error.prepareStackTrace = native;

    const slot = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace');
    let reads = 0;
    const get = () => { reads++; throw new Error('read'); };
    for (const filename of [undefined, '', '/v/g.js', '/v/g g.js']) {
      Object.defineProperty(Error, 'prepareStackTrace', { get, configurable: true });
      const values = ['42', '43', '44\\n//# sourceURL=/v/own.js'].map((code) => { try { return vm.runInThisContext(code, { filename }) } catch (e) { return 'threw' } });
      const kept = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace').get === get;
      Object.defineProperty(Error, 'prepareStackTrace', slot);
      console.log('accessor', JSON.stringify(filename), values.join(), kept, reads);
    }
  `,
} satisfies ParityCase;
