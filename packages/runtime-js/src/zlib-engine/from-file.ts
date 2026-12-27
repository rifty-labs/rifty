/**
 * The browser's `internalBinding('zlib')`: `zlib.wasm` and `brotli.wasm` are files, each read by the
 * first operation that needs it (ADR-0640). The isolate guest, which has no file to read, takes
 * `index.ts`.
 */
import { type AssetFile, loadAsset } from '../internal/asset-file.ts';
import { BrotliEngine, ZlibEngine } from './engine';
import { brotliAssetUrl, zlibAssetUrl } from './generated/asset-url.ts';
import {
  type BrotliBinding,
  type ScheduleWork,
  type ZlibBinding,
  createBrotliBinding,
  createZlibBinding,
} from './handle';

export type { ScheduleWork } from './handle';

const { Module } = WebAssembly;
const enqueue = queueMicrotask;
const neededBy = 'node:zlib';

/** The file's module is one per realm, kept once an engine ran from it. */
function engineLoader<E>(
  file: AssetFile,
  engineOf: (module: () => WebAssembly.Module) => E,
): () => E {
  let compiled: WebAssembly.Module | undefined;
  return () => {
    const known = compiled;
    if (known !== undefined) return engineOf(() => known);
    return loadAsset(file, (bytes) => {
      const module = new Module(bytes);
      const engine = engineOf(() => module);
      compiled = module;
      return engine;
    });
  };
}

const loadZlib = engineLoader(
  { name: 'zlib.wasm', neededBy, sibling: zlibAssetUrl },
  (module) => new ZlibEngine(module),
);
const loadBrotli = engineLoader(
  { name: 'brotli.wasm', neededBy, sibling: brotliAssetUrl },
  (module) => new BrotliEngine(module),
);

/** An async write's turns (Node: the thread pool, then the loop): `schedule` its work, `complete` its callback. */
export function createNodeZlibBinding(
  schedule: ScheduleWork,
  complete: ScheduleWork,
  ownerSymbol: symbol,
): ZlibBinding & BrotliBinding {
  return {
    ...createZlibBinding(loadZlib, schedule, complete, enqueue),
    ...createBrotliBinding(loadBrotli, schedule, complete, ownerSymbol, enqueue),
  };
}
