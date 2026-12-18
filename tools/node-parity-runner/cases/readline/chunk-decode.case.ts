import type { ParityCase } from '../../src/types.ts';

/**
 * One `StringDecoder` per Interface: a UTF-8 character split across chunks stays whole (a pipe fed
 * `e2 82` then `ac 0a`, a file read one byte at a time), and readline leaves the input's encoding
 * alone — a co-listener still gets Buffers.
 */
const c: ParityCase = {
  code: `
    const fs = require('node:fs');
    const readline = require('node:readline');
    const { PassThrough } = require('node:stream');
    const cps = (s) => [...s].map((ch) => ch.codePointAt(0).toString(16)).join(' ');
    const pipe = new PassThrough();
    const rl = readline.createInterface({ input: pipe });
    const chunks = [];
    pipe.on('data', (d) => chunks.push(typeof d === 'string' ? 'string' : d.constructor.name));
    rl.on('line', (l) => console.log('pipe line', cps(l)));
    rl.on('close', () => {
      console.log('pipe', pipe.readableEncoding, chunks.join(','));
      fs.writeFileSync('euro.txt', '\\u20acx\\n\\u{1f600}\\n');
      const file = readline.createInterface({ input: fs.createReadStream('euro.txt', { highWaterMark: 1 }) });
      file.on('line', (l) => console.log('file line', cps(l)));
    });
    pipe.write(Buffer.from([0xe2, 0x82]));
    setImmediate(() => pipe.end(Buffer.from([0xac, 0x0a])));
  `,
};

export default c;
