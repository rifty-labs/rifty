import type { ParityCase } from '../../src/types.ts';

// A script's own `sourceURL` names its frames; `getFileName()` stays the `filename`.
export default {
  code: `
    const vm = require('node:vm');
    const hook = Error.prepareStackTrace;
    Error.prepareStackTrace = (_, [site]) => [site.getFileName(), site.getScriptNameOrSourceURL(), site.getLineNumber(), String(site)];
    for (const options of [{ filename: 'file.js' }, {}, undefined])
      for (const own of ['', '\\n//# sourceURL=x.js']) {
        console.log(vm.compileFunction('return new Error().stack' + own, [], options)());
        console.log(vm.runInNewContext('new Error().stack' + own, { Error }, options));
      }
    Error.prepareStackTrace = hook;
  `,
} satisfies ParityCase;
