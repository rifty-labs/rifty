/**
 * The browser's `internalBinding('zlib')`: `zlib.wasm` is a file read by the first operation that
 * needs it (ADR-0640). The isolate guest, which has no file to read, takes `index.ts`.
 */
import { type AssetFile, loadAsset } from '../internal/asset-file.ts';
import { ZlibEngine } from './engine';
import { zlibAssetUrl } from './generated/asset-url.ts';
import { type ScheduleWork, type ZlibBinding, createZlibBinding } from './handle';

export type { ScheduleWork } from './handle';

const { Module } = WebAssembly;
const enqueue = queueMicrotask;
const FILE: AssetFile = { name: 'zlib.wasm', neededBy: 'node:zlib', sibling: zlibAssetUrl };

/** One per realm, kept once an engine ran from it. */
let compiled: WebAssembly.Module | undefined;
function loadEngine(): ZlibEngine {
  const known = compiled;
  if (known !== undefined) return new ZlibEngine(() => known);
  return loadAsset(FILE, (bytes) => {
    const module = new Module(bytes);
    const engine = new ZlibEngine(() => module);
    compiled = module;
    return engine;
  });
}

/** An async write's turns (Node: the thread pool, then the loop): `schedule` its work, `complete` its callback. */
export function createNodeZlibBinding(schedule: ScheduleWork, complete: ScheduleWork): ZlibBinding {
  return createZlibBinding(loadEngine, schedule, complete, enqueue);
}
