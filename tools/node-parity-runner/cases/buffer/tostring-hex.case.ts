import type { ParityCase } from '../../src/types.ts';

// Node formats hex without calling guest formatters, even for an offset slice.
const c: ParityCase = {
  patchesSharedRealm: true,
  code: `
    const { Buffer } = require('node:buffer');
    const src = Buffer.alloc(65536 + 16);
    for (let i = 0; i < src.length; i++) src[i] = i * 67 + 19;
    const view = src.subarray(5, -3);
    const alphabet = view.toString('hex', 0, 256);
    console.log(alphabet);
    view[32768] = 0xff;
    view[65536] = 0;
    const expected = alphabet.repeat(128) + 'ff' + alphabet.slice(2) + alphabet.repeat(127) + '00';
    const number = Number.prototype.toString;
    const pad = String.prototype.padStart;
    const decode = TextDecoder.prototype.decode;
    let calls = 0;
    let rows;
    try {
      // A guest can leave an incomplete UTF-8 sequence on a decoder exposed to it.
      TextDecoder.prototype.decode = function () {
        return decode.call(this, Uint8Array.of(0xef), { stream: true });
      };
      view.toString('utf8', 0, 1);
      Number.prototype.toString = String.prototype.padStart = TextDecoder.prototype.decode =
        () => { calls++; return 'XX'; };
      rows = [
        view.toString('hex', 2, 2),
        view.toString('hex', 1, 33),
        view.hexSlice(2, 9),
        view.toString('HEX', 0, 65537) === expected,
      ];
    } finally {
      Number.prototype.toString = number;
      String.prototype.padStart = pad;
      TextDecoder.prototype.decode = decode;
    }
    console.log(calls, JSON.stringify(rows));
  `,
};

export default c;
