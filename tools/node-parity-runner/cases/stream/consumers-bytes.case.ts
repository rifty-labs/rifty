import type { ParityCase } from '../../src/types.ts';

export default {
  kind: 'cjs',
  code: `
const { bytes } = require('node:stream/consumers');
const { Readable } = require('node:stream');
console.log(bytes.name, bytes.length);
const chunks = async function* () {
  yield new Blob(['ok']);
  yield new Uint16Array([1]);
};
(async () => {
  const got = await bytes(Readable.from([Buffer.from('a'), 'bé']));
  console.log(got, got.constructor === Uint8Array, got.buffer.byteLength);
  console.log(await bytes(chunks()));
  console.log(await bytes(['o', Promise.resolve('k')]));
})();
`,
} satisfies ParityCase;
