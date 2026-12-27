import type { ParityCase } from '../../src/types.ts';

export default {
  kind: 'cjs',
  code: `
const { bytes } = require('node:stream/consumers');
const { Readable } = require('node:stream');
console.log(bytes.name, bytes.length);
bytes(Readable.from([Buffer.from('a'), 'bé'])).then((got) => console.log(got, got.constructor === Uint8Array, got.buffer.byteLength));
`,
} satisfies ParityCase;
