/**
 * ADR-0573: Node's `internalBinding('zlib')` deflate family over the committed `zlib.wasm`, which
 * compiles on the first operation that needs it (a write, `params`, `reset`, `crc32`), never at load,
 * and Brotli over `brotli.wasm`, whose bytes the caller reads at the first Brotli stream (ADR-0691).
 * Importers: the isolate stream core and its URL engine (ADR-0590).
 */
import { BrotliEngine, ZlibEngine } from './engine';
import {
  type BrotliBinding,
  type ScheduleWork,
  type ZlibBinding,
  createBrotliBinding,
  createZlibBinding,
} from './handle';
import { zlibModule } from './wasm-bytes';

export type { ScheduleWork, ZlibBinding } from './handle';
/** The isolate guest's URL engine inflates ada.wasm with zlib.wasm (ADR-0590). */
export { decodeBase64, zlibModule } from './wasm-bytes';

const enqueue = queueMicrotask;

/** An async write's turns (Node: the thread pool, then the loop): `schedule` its work, `complete` its callback. */
export function createNodeZlibBinding(
  schedule: ScheduleWork,
  complete: ScheduleWork,
  ownerSymbol: symbol,
  readBrotli: () => Uint8Array,
): ZlibBinding & BrotliBinding {
  return {
    ...createZlibBinding(() => new ZlibEngine(zlibModule), schedule, complete, enqueue),
    ...createBrotliBinding(
      () => new BrotliEngine(readBrotli()),
      schedule,
      complete,
      ownerSymbol,
      enqueue,
    ),
  };
}
