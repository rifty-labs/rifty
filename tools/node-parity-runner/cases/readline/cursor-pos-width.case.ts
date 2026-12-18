import type { ParityCase } from '../../src/types.ts';

/**
 * `rl.getCursorPos()` through Node's display arithmetic: East Asian wide and fullwidth, emoji,
 * combining and zero-width marks, ZWJ sequences, control characters, tabs, VT sequences in the
 * prompt, a wide character at the wrap column, `columns` changes with `'resize'`, no `columns`.
 */
const c: ParityCase = {
  code: `
    const readline = require('node:readline');
    const { PassThrough, Writable } = require('node:stream');
    const run = (columns, prompt, line) => {
      const input = new PassThrough();
      const output = new Writable({ write(_c, _e, cb) { cb(); } });
      if (columns !== undefined) output.columns = columns;
      const rl = readline.createInterface({ input, output, terminal: true, prompt });
      rl.write(line);
      const pos = rl.getCursorPos();
      rl.close();
      return pos;
    };
    const samples = [
      'ascii', '\\u4e2d\\u6587', '\\uff21\\uff22', '\\u{1F600}', 'e\\u0301', 'a\\u200bb', '\\u{1F468}\\u200d\\u{1F469}',
      '\\u00e9\\u00e1', '\\u0e01\\u0e34', '\\uac00', '\\u2014', '\\u{20000}', 'tab\\tx', '\\x01\\x02', '\\u00ad', '\\u3000',
      '\\u{1F1FA}\\u{1F1F8}', '\\u2764\\ufe0f', '\\u{1F44D}\\u{1F3FD}', '\\u0301', '\\ud800', '\\u1100\\u1161',
    ];
    for (const s of samples)
      for (const columns of [undefined, 4, 5, 9])
        console.log(JSON.stringify(s), columns, JSON.stringify(run(columns, '> ', s)));
    console.log('vt prompt', JSON.stringify(run(10, '\\x1b[31m>\\x1b[0m ', 'abc')));
    console.log('wide at wrap', JSON.stringify(run(5, 'abcd', '\\u4e2d')));
    console.log('newline prompt', JSON.stringify(run(10, 'one\\ntwo> ', 'x')));
    const input = new PassThrough();
    let out = '';
    const output = new Writable({ write(c2, _e, cb) { out += c2; cb(); } });
    output.columns = 10;
    const rl = readline.createInterface({ input, output, terminal: true, prompt: '> ' });
    rl.write('0123456789abc');
    out = '';
    output.columns = 5;
    output.emit('resize');
    console.log('resize', rl.columns, JSON.stringify(rl.getCursorPos()), JSON.stringify(out));
    rl.close();
  `,
};

export default c;
