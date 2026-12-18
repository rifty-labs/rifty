import type { ParityCase } from '../../src/types.ts';

/**
 * `for await (const line of rl)`: lines in order across chunks, an early `break` closing the
 * Interface, and `fileHandle.readLines()` (Node's internal Interface, not readline's public one).
 */
const c: ParityCase = {
  setup: { files: { 'lines.txt': 'alpha\\r\\nbeta\\ngamma' } },
  code: `
    const readline = require('node:readline');
    const fs = require('node:fs');
    const { Readable } = require('node:stream');
    (async () => {
      const rl = readline.createInterface({ input: Readable.from(['a\\nb', '\\nc\\n', 'd']), crlfDelay: Infinity });
      console.log(typeof rl[Symbol.asyncIterator]);
      for await (const line of rl) console.log('line', line);
      const rl2 = readline.createInterface({ input: Readable.from(['x\\ny\\nz\\n']) });
      rl2.on('close', () => console.log('closed on break'));
      for await (const line of rl2) { console.log('first', line); break; }
      const fh = await fs.promises.open('lines.txt');
      const lines = fh.readLines();
      console.log('internal', lines instanceof readline.Interface, lines.constructor.name);
      for await (const line of lines) console.log('file', JSON.stringify(line));
    })();
  `,
};

export default c;
