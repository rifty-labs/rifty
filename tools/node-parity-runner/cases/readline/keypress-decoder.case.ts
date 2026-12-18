import type { ParityCase } from '../../src/types.ts';

/**
 * `readline.emitKeypressEvents(stream)`: Node's escape decoder over terminal byte sequences —
 * control keys, CSI and SS3 arrows/function keys with modifiers, meta, paste brackets, UTF-8
 * split across chunks, surrogate pairs — as the `(str, key)` of each `'keypress'`.
 */
const c: ParityCase = {
  code: `
    const readline = require('node:readline');
    const { PassThrough } = require('node:stream');
    const input = new PassThrough();
    readline.emitKeypressEvents(input);
    readline.emitKeypressEvents(input); // second call: no second decoder
    const events = [];
    input.on('keypress', (s, k) => events.push([s, k && { name: k.name, ctrl: k.ctrl, meta: k.meta, shift: k.shift, sequence: k.sequence, code: k.code }]));
    const chunks = [
      'a', 'Z', '1', ' ', '\\r', '\\n', '\\t', '\\x7f', '\\b', '\\x1b\\x7f', '\\x03', '\\x04', '\\x1a',
      '\\x1b[A', '\\x1b[B', '\\x1b[C', '\\x1b[D', '\\x1b[H', '\\x1b[F', '\\x1bOA', '\\x1bOP', '\\x1b[1;2A',
      '\\x1b[1;5C', '\\x1b[1;3D', '\\x1b[2~', '\\x1b[3~', '\\x1b[5~', '\\x1b[6~', '\\x1b[15~', '\\x1b[24~',
      '\\x1b[Z', '\\x1b[200~paste\\x1b[201~', '\\x1ba', '\\x1bA', '\\x1b\\x1b[A', '\\xe4\\xb8', '\\xad',
      '\\ud83d\\ude00', 'abc', '\\x1b[[A', '\\x1b[1;5P',
    ];
    (async () => {
      for (const chunk of chunks) {
        input.write(chunk.startsWith('\\xe4') || chunk === '\\xad' ? Buffer.from(chunk, 'latin1') : chunk);
        await new Promise((r) => setImmediate(r));
      }
      for (const e of events) console.log(JSON.stringify(e));
    })();
  `,
};

export default c;
