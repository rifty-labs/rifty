/**
 * ADR-0573: Node's `internalBinding('zlib')` deflate family over the committed `zlib.wasm`, which
 * compiles on the first operation that needs it (a write, `params`, `reset`, `crc32`), never at load.
 * Importers: browser zlib, the isolate stream core and its URL engine (ADR-0590).
 */
import { ZlibEngine } from './engine';
import { type ScheduleWork, type ZlibBinding, createZlibBinding } from './handle';
import { zlibModule } from './wasm-bytes';

export type { ScheduleWork, ZlibBinding } from './handle';
/** The isolate guest's URL engine inflates ada.wasm with zlib.wasm (ADR-0590). */
export { decodeBase64, zlibModule } from './wasm-bytes';

// Each process has its own handle class and queues. Only the wasm heap is per realm.
const enqueue = queueMicrotask;
let engine: ZlibEngine | undefined;
function sharedEngine() {
  engine ??= new ZlibEngine(zlibModule);
  return engine;
}

/** An async write's turns (Node: the thread pool, then the loop): `schedule` its work, `complete` its callback. */
export function createNodeZlibBinding(schedule: ScheduleWork, complete: ScheduleWork): ZlibBinding {
  return createZlibBinding(sharedEngine, schedule, complete, enqueue);
}
