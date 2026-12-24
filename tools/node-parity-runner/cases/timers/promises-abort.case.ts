/**
 * An abort of `timers/promises`: the error of an already aborted signal is made in the call itself, so
 * the caller's frame follows it (Node: before any `new Promise`), and an earlier listener's
 * `stopImmediatePropagation()` does not hide the abort (Node: `kResistStopPropagation`).
 */
import type { ParityCase } from '../../src/types.ts';

const code = `
    const timers = require('node:timers/promises');
    const starts = {
      setTimeout: (signal) => timers.setTimeout(20, 'ok', { signal }),
      setImmediate: (signal) => timers.setImmediate('ok', { signal }),
      setInterval: (signal) => timers.setInterval(20, 'ok', { signal }).next(),
      'scheduler.wait': (signal) => timers.scheduler.wait(20, { signal }),
    };
    (async () => {
      Error.stackTraceLimit = 2;
      const signal = AbortSignal.abort('stop');
      function guestTimeout() { return timers.setTimeout(10, 0, { signal }); }
      function guestImmediate() { return timers.setImmediate(0, { signal }); }
      for (const guest of [guestTimeout, guestImmediate]) {
        const { stack } = await guest().catch((e) => e);
        console.log(guest.name, stack.split('\\n').length, stack.includes('at ' + guest.name));
      }
      Error.stackTraceLimit = 10;
      for (const [name, start] of Object.entries(starts)) {
        const controller = new AbortController();
        controller.signal.addEventListener('abort', (e) => e.stopImmediatePropagation());
        const settled = start(controller.signal).then((v) => v, (e) => [e.name, e.code, e.cause].join());
        controller.abort('stop');
        console.log(name, await settled);
      }
    })();
`;
const c: ParityCase = {
  kind: 'node-cli-eval', // a Worker of rifty's own: a host signal honours Node's option there
  code: '',
  cwd: '/',
  nodeCliEval: { sequential: [{ label: 'aborts', nodeArgv: ['-e', code] }] },
  expectedPhysicalWorkers: 1,
};

export default c;
