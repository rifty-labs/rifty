/** `util.promisify(setTimeout)` (the `sleep` idiom) and `promisify(setImmediate)` are `timers/promises`'. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  code: `
    const { promisify } = require('node:util');
    const timers = require('node:timers');
    const promises = require('node:timers/promises');
    const shape = (fn) => {
      const d = Object.getOwnPropertyDescriptor(fn, promisify.custom);
      return d && [typeof d.get, typeof d.set, d.enumerable, d.configurable];
    };
    console.log(shape(setTimeout), shape(setImmediate), shape(setInterval));
    const sleep = promisify(setTimeout);
    console.log(sleep === promises.setTimeout, promisify(timers.setTimeout) === promises.setTimeout);
    console.log(promisify(setImmediate) === promises.setImmediate);
    for (const name of ['setTimeout', 'setImmediate', 'setInterval'])
      console.log(promises[name].name, promises[name].length);
    (async () => {
      console.log(await sleep(1), await sleep(1, 'value'), await promisify(setImmediate)('now'));
      const ac = new AbortController();
      const waiting = sleep(60_000, null, { signal: ac.signal });
      ac.abort();
      await waiting.catch((e) => console.log(e.name));
    })();
  `,
};

export default c;
