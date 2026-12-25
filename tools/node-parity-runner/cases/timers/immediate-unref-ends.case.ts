/** Unref'd immediates that queue the next one forever do not hold the process. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  code: `
    (function next() { setImmediate(next).unref(); })();
    (function next() { require('timers').promises.setImmediate(0, { ref: false }).then(next); })();
    console.log('main ends');
  `,
};

export default c;
