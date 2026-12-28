/**
 * The browser's `internalBinding('zlib')`: `zlib.wasm` and `brotli.wasm`, each a module and the JS that
 * drives it, are files read by the first operation that needs them (ADR-0640). The isolate guest, which
 * has no file to read, takes `index.ts`.
 */
import { NotImplementedError } from '@riftydev/io/errors';
import { bufferOf, byteLengthOf, byteOffsetOf, nativeViewBytes } from '@riftydev/io/internal';
import { type AssetFile, atLoad, loadAsset, runScript } from '../internal/asset-file.ts';
import type { BrotliEngine } from './brotli';
import { brotliAssetUrl, zlibAssetUrl } from './generated/asset-url.ts';
import {
  type BrotliBinding,
  type ScheduleWork,
  type ZlibBinding,
  createBrotliBinding,
  createZlibBinding,
} from './handle';
import { realm } from './realm';
import type { ZlibEngine } from './zlib';

export type { ScheduleWork } from './handle';

const { Module } = WebAssembly;
const { customSections } = Module;
const enqueue = queueMicrotask;
const neededBy = 'node:zlib';
const host = {
  NotImplementedError,
  bufferOf,
  byteLengthOf,
  byteOffsetOf,
  nativeViewBytes,
  realm,
};

/** The file's module and JS are one per realm, kept once an engine ran from them. */
function engineLoader<E>(file: AssetFile, section: string): () => E {
  let makeEngine: (() => E) | undefined;
  return () => {
    if (makeEngine !== undefined) return makeEngine();
    return loadAsset(file, (bytes) => {
      const module = new Module(bytes);
      const lib = customSections(module, section)[0];
      if (lib === undefined)
        throw new Error(`no ${section} in it: another file, or another release's`);
      const Engine = runScript<new (source: () => WebAssembly.Module) => E>(lib, host);
      const make = () => new Engine(() => module);
      const engine = make();
      makeEngine = make;
      return engine;
    });
  };
}

const loadZlib = engineLoader<ZlibEngine>(
  { name: 'zlib.wasm', neededBy, sibling: atLoad(zlibAssetUrl) },
  'rifty:zlib',
);
const loadBrotli = engineLoader<BrotliEngine>(
  { name: 'brotli.wasm', neededBy, sibling: atLoad(brotliAssetUrl) },
  'rifty:brotli',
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
