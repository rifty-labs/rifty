/** `process.kill` checks its arguments and names a gone pid as Node 24.16.0 does. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  code: `
    const process = require('node:process');
    const GONE = 2147483600;
    const row = (name, run) => {
      try {
        console.log(name, run());
      } catch (error) {
        console.log(name, error.name, error.code, error.errno, error.syscall, error.message,
          Object.keys(error).join());
      }
    };
    row('shape', () => process.kill.name + process.kill.length);
    row('self 0', () => process.kill(process.pid, 0));
    row('self 0, pid as text', () => process.kill(String(process.pid), 0));
    row('gone 0', () => process.kill(GONE, 0));
    row('gone default', () => process.kill(GONE));
    row('gone SIGKILL', () => process.kill(GONE, 'SIGKILL'));
    row('gone null', () => process.kill(GONE, null));
    row('gone empty', () => process.kill(GONE, ''));
    row('gone group', () => process.kill(-GONE, 0));
    row('gone 64', () => process.kill(GONE, 64));
    for (const signal of ['SIGFOO', 'sigterm', '0', 1.5, {}, 'toString'])
      row('signal ' + String(signal), () => process.kill(process.pid, signal));
    for (const signal of [999, 65, -1]) row('signal ' + signal, () => process.kill(process.pid, signal));
    for (const pid of ['abc', undefined, null, NaN, 1.5, {}, 2 ** 31])
      row('pid ' + String(pid), () => process.kill(pid, 0));
  `,
};

export default c;
