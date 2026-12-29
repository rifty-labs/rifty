import { invalidArgTypeMessage, outOfRange } from '../internal/node-received.ts';

const now = performance.now.bind(performance);

/** `process.hrtime` of one process: what a program puts on it is its own. */
export function ownHrtime() {
  function hrtime(time?: [number, number]): [number, number] {
    const ms = now();
    const secs = Math.floor(ms / 1000);
    const ns = Math.floor((ms - secs * 1000) * 1e6);
    if (time === undefined) return [secs, ns];
    if (!Array.isArray(time))
      throw Object.assign(new TypeError(invalidArgTypeMessage('time', 'Array', time)), {
        code: 'ERR_INVALID_ARG_TYPE',
      });
    if (time.length !== 2) throw outOfRange('time', '2', (time as unknown[]).length);
    const passed = secs - time[0];
    const rest = ns - time[1];
    return rest < 0 ? [passed - 1, rest + 1e9] : [passed, rest];
  }
  hrtime.bigint = (): bigint => BigInt(Math.floor(now() * 1e6));
  return hrtime;
}
