/**
 * Files a program's first use reads (`node-crypto.wasm`, `http-parser.wasm`, `zlib.wasm`, `brotli.wasm`, `amaro.wasm`, `node-assert.js`, `node-comparisons.js`,
 * `node-test.js`, `node-domain.js`, `node-glob.js`, `node-members.js`, `node-sockets.js`, `node-websocket.js`, `vm-engine.js`, `module-hooks.js`, `parcel-watcher.js`, `better-sqlite3.wasm`, `node-source-map.js`, `fs-cp.js`, `node-options.js`, `watch-mode.js`;
 * ADR-0640): the start bundle carries their readers only. One place, one override and one failure text for all of them.
 */
import { browserGlobals, primordials } from '@riftydev/io';
import { hostBuiltinModule } from '@riftydev/io/internal';
import { cpuWaits } from '@riftydev/io/internal/primitives';
import { HostFunction } from './host-function.ts';

/** Global key: the directory that serves the files, when it is not the one of the bundle's own. */
export const ASSETS_URL_ENV = '__RIFTY_ASSETS_URL' as const;

export interface AssetFile {
  /** Also its `@riftydev/runtime-js` subpath. */
  readonly name: string;
  readonly neededBy: string;
  /** `atLoad` of the file's URL beside the bundle that asks (each `generated/asset-url.ts`). */
  readonly sibling: () => string;
}

/** The URL built now: at the first use `URL` may be the program's. A bundle without a URL of its own is asked at the use. */
export function atLoad(sibling: () => string): () => string {
  try {
    const url = sibling();
    return () => url;
  } catch {
    return sibling;
  }
}

type ReadFile = (path: string | URL) => Uint8Array<ArrayBuffer>;
// Captured at load, before a program's globals. Node with a DOM (Vitest's jsdom) has both.
const HostXhr: typeof XMLHttpRequest | undefined = browserGlobals().XMLHttpRequest;
const readNodeFile = ((): ReadFile | undefined => {
  // unenv's `process` in a browser bundle has the method; it answers undefined.
  return (hostBuiltinModule?.('node:fs') as { readFileSync: ReadFile } | undefined)?.readFileSync;
})();
const HostURL = URL;
const { Module } = WebAssembly;
const { customSections } = Module;
const { StringPrototypeStartsWith } = primordials;
const utf8 = new TextDecoder();
const decode = utf8.decode.bind(utf8);
/** The loader runs in a page too (`@riftydev/runtime-js/loader`). */
const inDocument = typeof document === 'object';

function assetUrl({ name, sibling }: AssetFile): string {
  const directory = (browserGlobals() as unknown as Record<string, unknown>)[ASSETS_URL_ENV];
  if (typeof directory !== 'string' || directory.length === 0) return sibling();
  return directory[directory.length - 1] === '/' ? directory + name : `${directory}/${name}`;
}

function read(url: string): BufferSource {
  const isFile = StringPrototypeStartsWith(url, 'file:');
  if (readNodeFile !== undefined && (isFile || HostXhr === undefined))
    return readNodeFile(isFile ? new HostURL(url) : url);
  if (HostXhr === undefined) throw new Error('a service worker cannot read a file synchronously');
  const xhr = new HostXhr();
  xhr.open('GET', url, false);
  // A document's synchronous request takes no `responseType`: its bytes come as U+0000–7F, U+F780–F7FF.
  if (inDocument) xhr.overrideMimeType('text/plain; charset=x-user-defined');
  else xhr.responseType = 'arraybuffer';
  try {
    cpuWaits(false, () => xhr.send());
  } catch (cause) {
    throw new Error(
      'no answer (offline, another origin without CORS, or a CSP whose connect-src does not allow it)',
      { cause },
    );
  }
  if (xhr.status !== 200) throw new Error(`HTTP ${xhr.status}`);
  if (!inDocument) return xhr.response as ArrayBuffer;
  const text = xhr.responseText;
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

/** A wasm file whose `rifty:lib` section is the JS over it. */
export function wasmLibrary(bytes: BufferSource): [module: WebAssembly.Module, js: string] {
  const module = new Module(bytes);
  const [lib] = customSections(module, 'rifty:lib');
  if (lib === undefined) throw new Error('not the file');
  return [module, decode(lib)];
}

/** `open`'s value over the file's bytes, read now. A failure keeps nothing: the next call reads again. */
export function loadAsset<T>(file: AssetFile, open: (bytes: BufferSource) => T): T {
  let url = 'beside the worker';
  try {
    url = assetUrl(file);
    return open(read(url));
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new Error(
      `rifty: ${file.neededBy} could not load ${file.name} (${url}): ${reason}. Serve @riftydev/runtime-js/${file.name} there, or set globalThis.${ASSETS_URL_ENV} in the worker to the directory that has it`,
      { cause },
    );
  }
}

/** What a script puts in `module.exports`, over `host`. */
export function runScript<T>(text: BufferSource, host: object): T {
  const run = new HostFunction('host', 'module', decode(text));
  const module: { exports?: T } = {};
  run(host, module);
  if (module.exports === undefined) throw new Error('not the file');
  return module.exports;
}

export const loadScript = <T>(file: AssetFile, host: object): T =>
  loadAsset(file, (bytes) => runScript(bytes, host));
