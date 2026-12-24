/** `v8.serialize`/`deserialize` and their classes: Node's `lib/v8.js` over a port of V8's serializer. */
import { Buffer, primordials } from '@riftydev/io';
import { inspect } from '../util.ts';
import { Deserializer } from './deserializer.ts';
import createNodeSerdes from './generated/node-serdes.js';
import { Serializer } from './serializer.ts';

const bindings: Readonly<Record<string, unknown>> = {
  buffer: { Buffer },
  'internal/buffer': { FastBuffer: (Buffer as unknown as ArrayConstructor)[Symbol.species] },
  'internal/util/inspect': { inspect },
};

export const createSerdes = (): Record<string, unknown> =>
  createNodeSerdes(
    primordials,
    () => ({ Serializer, Deserializer }),
    (id) => bindings[id],
    {},
  )('rifty/serdes');
