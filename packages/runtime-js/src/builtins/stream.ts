/**
 * Re-export shim — stream primitives live in `@riftydev/io` per ADR-0012.
 * Consumers that import this path (relative `./stream.ts` or
 * `@riftydev/runtime-js/builtins`) continue to work bit-identically.
 */

import { type Buffer, unpooledConcat, unpooledFromString } from '@riftydev/io';
import { bindFrame } from '@riftydev/io/internal';
import { invalidArgType, invalidArgValue } from '../internal/node-received.ts';
import nodeBuffer from './buffer.ts';
import { bytesOf, isAnyArrayBuffer, isView } from './view-bytes.ts';

export {
  Readable,
  Writable,
  Duplex,
  Transform,
  PassThrough,
  Stream,
  pipeline,
  finished,
  compose,
  addAbortSignal,
  getDefaultHighWaterMark,
  setDefaultHighWaterMark,
  isReadable,
  isWritable,
  isErrored,
  isDisturbed,
  type ReadableOptions,
  type WritableOptions,
  type WriteChunk,
  type DuplexOptions,
  type TransformOptions,
} from '@riftydev/io';

export { Stream as default } from '@riftydev/io';

// ───────────────────────────── stream/consumers ─────────────────────────────
// Node's `node:stream/consumers`: drain a stream (or async iterable, or web
// ReadableStream) into a single value. opencode reaches `buffer`/`text` (child
// stdout in `util/process.ts`, `cli/cmd/providers.ts`, `lsp/server.ts`); the
// full set is implemented for parity. Faithful: each accumulates the chunks then
// coerces, exactly like Node's implementation (which is `for await` over the
// stream).

type ConsumableStream =
  | AsyncIterable<unknown>
  | { getReader(): { read(): Promise<{ done: boolean; value?: unknown }> } };

/** The bytes of a buffer or a view; `undefined`: it is neither. */
function bytesIn(chunk: unknown): Uint8Array | undefined {
  if (isView(chunk)) return bytesOf(chunk as ArrayBufferView);
  return isAnyArrayBuffer(chunk) ? new Uint8Array(chunk as ArrayBuffer) : undefined;
}

/** Not the global one: a program may replace it (vitest's jsdom does). */
const nodeBlob = () => nodeBuffer.Blob as typeof globalThis.Blob;

/** What a part of Node's `new Blob(parts)` holds. */
async function partBytes(part: unknown): Promise<Uint8Array> {
  const NodeBlob = nodeBlob();
  if (part instanceof NodeBlob)
    return new Uint8Array(await NodeBlob.prototype.arrayBuffer.call(part)); // its own, whatever `part` says
  if (typeof part === 'symbol') throw invalidArgValue('value', part, 'is invalid');
  if (isView(part)) {
    // A copy, as Node's: of a view whose buffer has moved on it is an error, not empty bytes.
    const { buffer, byteOffset, byteLength } = part as ArrayBufferView;
    return new Uint8Array(buffer.slice(byteOffset, byteOffset + byteLength));
  }
  return bytesIn(part) ?? unpooledFromString(`${part}`, 'utf8');
}

/** Visit each chunk as it arrives (Node's consumers read inside the loop). */
async function eachChunk(source: ConsumableStream, visit: (chunk: unknown) => void): Promise<void> {
  if (typeof (source as AsyncIterable<unknown>)[Symbol.asyncIterator] === 'function') {
    // What the source runs on a read runs in the caller's async context (ADR-0636).
    const iterator = (source as AsyncIterable<unknown>)[Symbol.asyncIterator]();
    const next = bindFrame(() => iterator.next(), true);
    const chunks = { next, return: bindFrame(async () => (await iterator.return?.()) ?? {}) };
    for await (const chunk of { [Symbol.asyncIterator]: () => chunks } as AsyncIterable<unknown>)
      visit(chunk);
  } else if (typeof (source as { [Symbol.iterator]?: unknown })[Symbol.iterator] === 'function') {
    for await (const chunk of source as unknown as Iterable<unknown>) visit(chunk);
  } else if (typeof (source as { getReader?: unknown }).getReader === 'function') {
    // Web ReadableStream that is not async-iterable in this realm: drain it via
    // a reader so Node's "accepts a web stream too" contract still holds.
    const reader = (
      source as { getReader(): { read(): Promise<{ done: boolean; value?: unknown }> } }
    ).getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value !== undefined) visit(value);
    }
  } else {
    throw new TypeError('The "stream" argument must be an async iterable or a ReadableStream.');
  }
}

async function consume(source: ConsumableStream): Promise<Buffer> {
  // Node makes one Blob of all it read.
  const read: unknown[] = [];
  await eachChunk(source, (chunk) => read.push(chunk));
  const parts: Uint8Array[] = [];
  for (const chunk of read) parts.push(await partBytes(chunk));
  // Node: `Buffer.from(await arrayBuffer(stream))` of a Blob — its own store, never the pool.
  return unpooledConcat(parts);
}

export const streamConsumers = {
  async arrayBuffer(source: ConsumableStream): Promise<ArrayBuffer> {
    const b = await consume(source);
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  },
  async blob(source: ConsumableStream): Promise<Blob> {
    return new (nodeBlob())([await consume(source)]);
  },
  buffer(source: ConsumableStream): Promise<Buffer> {
    return consume(source);
  },
  async bytes(source: ConsumableStream): Promise<Uint8Array> {
    return new Uint8Array(await streamConsumers.arrayBuffer(source));
  },
  // Node: strings verbatim, bytes via one default TextDecoder (strips a BOM).
  async text(source: ConsumableStream): Promise<string> {
    const decoder = new TextDecoder();
    let out = '';
    await eachChunk(source, (chunk) => {
      if (typeof chunk === 'string') {
        out += chunk;
        return;
      }
      const bytes = bytesIn(chunk);
      if (bytes === undefined && chunk !== undefined)
        throw invalidArgType(
          '"input" argument',
          'an instance of ArrayBuffer or ArrayBufferView',
          chunk,
        );
      out += decoder.decode(bytes, { stream: true });
    });
    return out + decoder.decode();
  },
  async json(source: ConsumableStream): Promise<unknown> {
    return JSON.parse(await streamConsumers.text(source));
  },
};
