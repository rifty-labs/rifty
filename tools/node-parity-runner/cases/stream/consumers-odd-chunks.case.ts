import type { ParityCase } from '../../src/types.ts';

/** Each consumer over one chunk that is no plain bytes: shared memory, a `Blob` with its own method, a value. */
export default {
  kind: 'cjs',
  code: `
const consumers = require('node:stream/consumers');
const shared = new SharedArrayBuffer(3);
new Uint8Array(shared).set([65, 66, 67]);
const own = new Blob(['ok']);
own.arrayBuffer = async () => new Uint8Array([1]).buffer;
const chunks = {
  shared,
  'a view of it': new Uint8Array(shared),
  'a DataView of it': new DataView(shared, 1),
  buffer: new Uint8Array([66]).buffer,
  'two bytes each': new Uint16Array([65, 66]),
  'a Blob': own,
  symbol: Symbol('bad'),
  number: 12,
  bigint: 1n,
  null: null,
  undefined: undefined,
  object: {},
  array: [1, 2],
};
const shown = async (value) => {
  if (value instanceof Blob) return 'Blob ' + JSON.stringify(await value.text()) + value.type;
  if (value instanceof ArrayBuffer) return 'ArrayBuffer ' + new Uint8Array(value);
  return value.constructor.name + ' ' + JSON.stringify(typeof value === 'string' ? value : [...value]);
};
(async () => {
  for (const [name, chunk] of Object.entries(chunks))
    for (const [how, consume] of Object.entries(consumers)) {
      let line;
      try {
        line = await shown(await consume((async function* () { yield chunk; })()));
      } catch (error) {
        line = [error.name, error.code, error.message].join(' ');
      }
      console.log(name, how, line);
    }
  // A BYOB reader's view, used again for the next read: its buffer moved on.
  const again = async function* () {
    const source = new ReadableStream({
      type: 'bytes',
      start(controller) { controller.enqueue(new Uint8Array([65, 66])); controller.enqueue(new Uint8Array([67, 68])); controller.close(); },
    });
    const reader = source.getReader({ mode: 'byob' });
    let view = new Uint8Array(2);
    for (let i = 0; i < 2; i++) {
      view = (await reader.read(view)).value;
      yield view;
    }
  };
  for (const how of ['text', 'bytes', 'arrayBuffer', 'buffer', 'blob'])
    console.log('moved on', how, await consumers[how](again()).then(shown, (error) => error.name));
})();
`,
} satisfies ParityCase;
