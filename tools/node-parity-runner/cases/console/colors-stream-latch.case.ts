import type { ParityCase } from '../../src/types.ts';

/**
 * The global console reads `process.stdout` / `process.stderr` at its first line on each, one
 * string included (Node v24.16.0 `kBindStreamsLazy`, read by `kWriteToConsole`), and decides
 * colours by that stream from then on. Pipes: a TTY-shaped stream put in afterwards colours nothing.
 */
const c: ParityCase = {
  stdin: [],
  stderr: true,
  code: `
    const process = require('node:process');
    const { Writable } = require('node:stream');
    const tty = (original) =>
      Object.assign(
        new Writable({ write(chunk, _encoding, done) { original.write(chunk); done(); } }),
        { isTTY: true },
      );
    delete process.env.FORCE_COLOR;
    console.log('first');
    console.error('first');
    for (const name of ['stdout', 'stderr']) {
      const original = process[name];
      Object.defineProperty(process, name, { value: tty(original), configurable: true, writable: true });
    }
    console.log(42, { a: 1 });
    console.error(42, [true]);
  `,
};

export default c;
