/**
 * `internalBinding('serdes')`: the two classes as a program sees them, before their codec is read:
 * `v8-serdes.js` (`codec.ts`, by `tools/publishing/generate-v8-serdes.mjs`), at the first one made.
 */
import { Buffer, primordials } from '@riftydev/io';
import { withCode } from '../../internal/primordial-error.ts';
import { types } from '../util-types.ts';
import type { codec as Codec } from './codec.ts';
import { serdesCodecOver } from './from-file.ts';

let opened: typeof Codec | undefined;
const codec = (): typeof Codec => {
  opened ??= serdesCodecOver({ Buffer, primordials, types, withCode });
  return opened;
};

type Methods = Record<string, (...args: unknown[]) => unknown>;
/** V8's own methods, as its templates make them: enumerable, no parameters counted. */
function nativeMethods(
  prototype: object,
  names: readonly string[],
  codecOf: (receiver: object) => object | undefined,
): void {
  for (const name of names) {
    const { [name]: value } = {
      [name](this: object, ...args: unknown[]): unknown {
        const target = codecOf(this) as Methods | undefined;
        if (target === undefined) throw new TypeError('Illegal invocation');
        return (target[name] as Methods[string])(...args);
      },
    };
    Object.defineProperty(prototype, name, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
}

export interface Serializer
  extends Pick<
    InstanceType<typeof Codec.ValueSerializer>,
    keyof InstanceType<typeof Codec.ValueSerializer>
  > {}
export class Serializer {
  readonly #codec: object = new (codec().ValueSerializer)(this);
  static {
    nativeMethods(
      Serializer.prototype,
      [
        'writeHeader',
        'writeValue',
        'releaseBuffer',
        'transferArrayBuffer',
        'writeUint32',
        'writeUint64',
        'writeDouble',
        'writeRawBytes',
        '_setTreatArrayBufferViewsAsHostObjects',
      ],
      (receiver) => (#codec in receiver ? receiver.#codec : undefined),
    );
  }
}

export interface Deserializer
  extends Pick<
    InstanceType<typeof Codec.ValueDeserializer>,
    keyof InstanceType<typeof Codec.ValueDeserializer>
  > {}
export class Deserializer {
  readonly #codec: object;
  readonly buffer: ArrayBufferView;
  constructor(buffer: ArrayBufferView) {
    this.#codec = new (codec().ValueDeserializer)(this, buffer);
    this.buffer = buffer;
  }
  static {
    nativeMethods(
      Deserializer.prototype,
      [
        'readHeader',
        'readValue',
        'getWireFormatVersion',
        'transferArrayBuffer',
        'readUint32',
        'readUint64',
        'readDouble',
        '_readRawBytes',
      ],
      (receiver) => (#codec in receiver ? receiver.#codec : undefined),
    );
  }
}
