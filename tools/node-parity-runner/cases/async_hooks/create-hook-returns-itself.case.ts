import type { ParityCase } from '../../src/types.ts';

/** `createHook(…).enable()` and `.disable()` give the hook back: programs keep what the chain gives. */
const c: ParityCase = {
  code: `
    const { createHook } = require('node:async_hooks');
    const hook = createHook({});
    console.log(hook.enable() === hook, hook.disable() === hook);
    const kept = createHook({ destroy() {} }).enable();
    console.log(typeof kept.disable, kept.disable() === kept);
  `,
};

export default c;
