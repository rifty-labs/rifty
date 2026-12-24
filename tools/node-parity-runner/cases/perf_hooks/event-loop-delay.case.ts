import type { ParityCase } from '../../src/types.ts';

// A blocked loop is seen as delay; the monitor left on holds no process open. Readings are the host's own
// timer, so only bounds that a 60 ms block forces are compared.
const c: ParityCase = {
  code: `
    const { monitorEventLoopDelay } = require('node:perf_hooks');
    const attempt = (label, run) => {
      try {
        console.log(label, run());
      } catch (error) {
        console.log(label, error.name, error.code, error.message);
      }
    };
    attempt('resolution', () => monitorEventLoopDelay({ resolution: 0 }));
    attempt('options', () => monitorEventLoopDelay(1));
    const h = monitorEventLoopDelay({ resolution: 5 });
    console.log(h.constructor.name, h.count, typeof h.record, h.min === 2 ** 63);
    attempt('construct', () => new h.constructor());
    console.log(h.enable(), h.enable());
    // A loaded machine runs timers late and merges readings: wait for them in turns, not for a time.
    const until = (ready, then, turns = 50) => {
      if (ready()) then();
      else if (turns === 0) console.log('no reading in 50 turns');
      else setTimeout(until, 5, ready, then, turns - 1);
    };
    until(() => h.count >= 2, () => {
      const before = h.count;
      const end = performance.now() + 60;
      while (performance.now() < end);
      until(() => h.count > before && h.max >= 60e6, () => {
        console.log(h.percentile(100) === h.max, h.min > 0);
        console.log(h.disable(), h.disable());
        const { count } = h;
        setTimeout(() => {
          console.log(h.count === count);
          h.reset();
          console.log(h.count, h.max);
          console.log(h.enable());
        }, 20);
      });
    });
  `,
};

export default c;
