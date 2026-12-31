import type { ParityCase } from '../../src/types.ts';

// The first script of the program assigns the hook itself. Its text is put together, and no other code
// here names the slot: the loader readies the slot for a module whose text assigns it. Own realm: first
// in it, and the hook it leaves dies with it.
export default {
  patchesSharedRealm: true,
  code: `
    const vm = require('node:vm');
    const code = ['Error.prepare', 'StackTrace = (e, trace) => trace; new Error()'].join('');
    const [site] = vm.runInThisContext(code, { filename: '/v/hook.js' }).stack;
    console.log([site.isEval(), site.getFileName(), site.getFunctionName(), site.getEvalOrigin(), site].join());
  `,
} satisfies ParityCase;
