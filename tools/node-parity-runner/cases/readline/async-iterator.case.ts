import type { ParityCase } from '../../src/types.ts';

/**
 * `for await (const line of rl)`: lines in order across chunks, an early `break` over an open
 * input (the Interface stays open until the input ends), and `fileHandle.readLines()` over CRLF and
 * LF lines (Node's internal Interface, not readline's public one).
 */
const c: ParityCase = {
  setup: { files: { 'lines.txt': 'alpha\r\nbeta\ngamma' } },
  code: `
    const readline = require('node:readline');
    const fs = require('node:fs');
    const { PassThrough, Readable } = require('node:stream');
    (async () => {
      const rl = readline.createInterface({ input: Readable.from(['a\\nb', '\\nc\\n', 'd']), crlfDelay: Infinity });
      console.log(typeof rl[Symbol.asyncIterator]);
      for await (const line of rl) console.log('line', line);
      // An early \`break\` over an open input: the Interface stays open until the input ends.
      const input = new PassThrough();
      const rl2 = readline.createInterface({ input });
      rl2.on('close', () => console.log('rl2 close'));
      setImmediate(() => input.write('x\\ny\\n'));
      for await (const line of rl2) { console.log('first', line); break; }
      console.log('after break', rl2.closed, input.destroyed);
      await new Promise((r) => setImmediate(r));
      input.end();
      await new Promise((r) => setImmediate(r));
      console.log('after end', rl2.closed);
      const fh = await fs.promises.open('lines.txt');
      const lines = fh.readLines();
      console.log('internal', lines instanceof readline.Interface, lines.constructor.name);
      for await (const line of lines) console.log('file', JSON.stringify(line));
    })();
  `,
};

export default c;
