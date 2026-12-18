import type { ParityCase } from '../../src/types.ts';

/**
 * `createInterface({ terminal: true })` over byte input: Node's `_ttyWrite` editing keys (insert,
 * wide chars, arrows, home/end, deletes, word moves, kill ring, yank and yank-pop, undo/redo,
 * history, tab with and without a completer, Enter) as `line`/`cursor`/`getCursorPos()` and the
 * exact bytes written. Ctrl+C/D/Z: `sigint-close`.
 */
const c: ParityCase = {
  code: `
    const readline = require('node:readline');
    const { PassThrough, Writable } = require('node:stream');
    const input = new PassThrough();
    let out = '';
    const output = new Writable({ write(chunk, _e, cb) { out += chunk; cb(); } });
    output.columns = 20;
    const rl = readline.createInterface({ input, output, terminal: true, prompt: '> ', historySize: 5 });
    const seen = [];
    rl.on('line', (l) => seen.push(['line', l]));
    rl.on('history', (h) => seen.push(['history', [...h]]));
    const tick = () => new Promise((r) => setImmediate(r));
    const steps = [
      ['type', 'ab\\u4e2dc d'],
      ['left x2', '\\x1b[D\\x1b[D'],
      ['home', '\\x1b[H'],
      ['end', '\\x1b[F'],
      ['ctrl-a', '\\x01'],
      ['ctrl-f', '\\x06'],
      ['ctrl-e', '\\x05'],
      ['ctrl-b', '\\x02'],
      ['backspace', '\\x7f'],
      ['delete', '\\x1b[3~'],
      ['meta-b', '\\x1bb'],
      ['meta-f', '\\x1bf'],
      ['ctrl-left', '\\x1b[1;5D'],
      ['ctrl-right', '\\x1b[1;5C'],
      ['ctrl-w', '\\x17'],
      ['left x2', '\\x1b[D\\x1b[D'],
      ['ctrl-k', '\\x0b'],
      ['ctrl-u', '\\x15'],
      ['ctrl-y yank', '\\x19'],
      ['meta-y', '\\x1by'],
      ['undo', '\\x1f'],
      ['undo', '\\x1f'],
      ['redo', '\\x1e'],
      ['type', 'xy z w'],
      ['ctrl-a', '\\x01'],
      ['meta-d', '\\x1bd'],
      ['ctrl-f', '\\x06'],
      ['ctrl-shift-delete', '\\x1b[3;6~'],
      ['type', 'xy z'],
      ['tab', '\\t'],
      ['ctrl-h', '\\x08'],
      ['enter', '\\r'],
      ['second', 'second line\\r'],
      ['up', '\\x1b[A'],
      ['up', '\\x1b[A'],
      ['down', '\\x1b[B'],
      ['ctrl-p', '\\x10'],
      ['ctrl-n', '\\x0e'],
      ['long', ' wraps past twenty columns'],
      ['ctrl-l', '\\x0c'],
    ];
    (async () => {
      rl.prompt();
      console.log('start', JSON.stringify(out));
      for (const [label, keys] of steps) {
        out = '';
        input.write(keys);
        await tick();
        console.log(label, JSON.stringify(rl.line), rl.cursor, JSON.stringify(rl.getCursorPos()), JSON.stringify(out));
      }
      out = '';
      rl.close();
      console.log('close', JSON.stringify(out), JSON.stringify(seen), JSON.stringify(rl.history));
      // Tab with a completer: one hit, the common prefix of several, the list of several.
      const cin = new PassThrough();
      const words = ['food', 'foo', 'fob', 'bar'];
      const crl = readline.createInterface({ input: cin, output, terminal: true, prompt: '$ ',
        completer: (line) => [words.filter((w) => w.startsWith(line)), line] });
      for (const [label, keys] of [['b tab', 'b\\t'], ['clear', '\\x15'], ['f tab', 'f\\t'], ['f tab tab', '\\t'], ['o tab', 'o\\t']]) {
        out = '';
        cin.write(keys);
        await tick();
        console.log(label, JSON.stringify(crl.line), crl.cursor, JSON.stringify(out));
      }
      crl.close();
    })();
  `,
};

export default c;
