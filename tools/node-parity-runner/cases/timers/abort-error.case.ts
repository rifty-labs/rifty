/** `timers/promises`: an abort rejects with Node's `AbortError`, `cause` the signal's reason. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  code: `
    const { promisify } = require('node:util');
    const timers = require('node:timers/promises');
    const show = (label, promise) => promise.then(
      (v) => console.log(label, 'resolved', v),
      (e) => console.log(label, e instanceof Error, e.name, e.code, e.message, Object.keys(e).join(),
        e.cause === 'why' ? 'why' : e.cause?.name),
    );
    const later = (start, reason) => {
      const ac = new AbortController();
      const pending = start(ac.signal);
      ac.abort(...reason);
      return pending;
    };
    const loop = async (signal) => { for await (const _ of timers.setInterval(1, 'i', { signal })); };
    (async () => {
      for (const reason of [[], ['why']]) {
        const signal = AbortSignal.abort(...reason);
        await show('setTimeout', timers.setTimeout(5, 'v', { signal }));
        await show('setImmediate', timers.setImmediate('v', { signal }));
        await show('setInterval', loop(signal));
        await show('wait', timers.scheduler.wait(5, { signal }));
        await show('setTimeout later', later((s) => promisify(setTimeout)(60_000, 'v', { signal: s }), reason));
        await show('setImmediate later', later((s) => promisify(setImmediate)('v', { signal: s }), reason));
        await show('setInterval later', later(loop, reason));
      }
      for (const name of ['setTimeout', 'setImmediate', 'setInterval'])
        console.log(timers[name].name, timers[name].length, promisify(globalThis[name]).name);
    })();
  `,
};

export default c;
