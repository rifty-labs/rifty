/** `require('timers').promises` is `timers/promises`; `ref: false` still settles while the process lives. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  code: `
    const timers = require('timers');
    console.log(timers.promises === require('timers/promises'));
    const { get, set, ...flags } = Object.getOwnPropertyDescriptor(timers, 'promises') ?? {};
    console.log(typeof get, typeof set, flags);
    console.log(Object.keys(timers).includes('promises'));
    setTimeout(() => console.log('timer'), 30);
    timers.promises?.setImmediate('value', { ref: false }).then(console.log);
  `,
};

export default c;
