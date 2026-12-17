// Host constructors until browser guest bootstrap. Missing isolate globals stay loud.
import { NotImplementedError } from '@riftydev/io';

/**
 * The WHATWG constructors Node's `node:stream/web` exposes (the acceptance
 * set). Each maps to the same-named platform global.
 */
const WHATWG_NAMES = [
  'ReadableStream',
  'WritableStream',
  'TransformStream',
  'ByteLengthQueuingStrategy',
  'CountQueuingStrategy',
  'ReadableStreamDefaultReader',
  'ReadableStreamBYOBReader',
  'ReadableStreamBYOBRequest',
  'CompressionStream',
  'DecompressionStream',
  'ReadableStreamDefaultController',
  'ReadableByteStreamController',
  'WritableStreamDefaultWriter',
  'WritableStreamDefaultController',
  'TransformStreamDefaultController',
  'TextEncoderStream',
  'TextDecoderStream',
] as const;

const streamWebModule: Record<string, unknown> = {};
for (const name of WHATWG_NAMES) {
  const value = (globalThis as Record<string, unknown>)[name];
  if (value !== undefined) {
    // Present: re-export the platform global by identity (=== globalThis.<Name>).
    streamWebModule[name] = value;
  } else {
    // Absent in this host build: loud throw at access, never an undefined export.
    Object.defineProperty(streamWebModule, name, {
      enumerable: true,
      configurable: true,
      get(): never {
        throw new NotImplementedError(`stream/web.${name}`);
      },
    });
  }
}

export default streamWebModule;
