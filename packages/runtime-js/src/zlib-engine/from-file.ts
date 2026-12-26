/**
 * The browser's `internalBinding('zlib')`: `zlib.wasm`, the module and the JS that drives it, is a file
 * read by the first operation that needs it (ADR-0640). The isolate guest, which has no file to read,
 * takes `index.ts`.
 */
import { bufferOf, byteLengthOf, byteOffsetOf, nativeViewBytes } from '@riftydev/io/internal';
import { type AssetFile, loadAsset, runScript } from '../internal/asset-file.ts';
import type { ZlibEngine } from './engine';
import { zlibAssetUrl } from './generated/asset-url.ts';
import { type ScheduleWork, type ZlibBinding, createZlibBinding } from './handle';
import * as realm from './realm';

export type { ScheduleWork } from './handle';

const { Module } = WebAssembly;
const { customSections } = Module;
const enqueue = queueMicrotask;
const FILE: AssetFile = { name: 'zlib.wasm', neededBy: 'node:zlib', sibling: zlibAssetUrl };

/** One per realm, kept once an engine ran from it. */
let makeEngine: (() => ZlibEngine) | undefined;
function loadEngine(): ZlibEngine {
  if (makeEngine !== undefined) return makeEngine();
  return loadAsset(FILE, (bytes) => {
    const module = new Module(bytes);
    const [lib] = customSections(module, 'rifty:zlib');
    if (lib === undefined)
      throw new Error("no rifty:zlib in it: another file, or another release's");
    const Engine = runScript<typeof ZlibEngine>(lib, {
      bufferOf,
      byteLengthOf,
      byteOffsetOf,
      nativeViewBytes,
      ...realm,
    });
    const make = () => new Engine(() => module);
    const engine = make();
    makeEngine = make;
    return engine;
  });
}

/** An async write's turns (Node: the thread pool, then the loop): `schedule` its work, `complete` its callback. */
export function createNodeZlibBinding(schedule: ScheduleWork, complete: ScheduleWork): ZlibBinding {
  return createZlibBinding(loadEngine, schedule, complete, enqueue);
}
