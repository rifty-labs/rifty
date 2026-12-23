/**
 * Files a program's first use reads (`node-crypto.wasm`, `zlib.wasm`; ADR-0640): the start bundle
 * carries their readers only. One place, one override and one failure text for all of them.
 */

/** Global key: the directory that serves the files, when it is not the one of the bundle's own. */
export const ASSETS_URL_ENV = '__RIFTY_ASSETS_URL' as const;

export interface AssetFile {
  /** Also its `@riftydev/runtime-js` subpath. */
  readonly name: string;
  readonly neededBy: string;
  /** Beside the bundle's file that asks: `new URL('./<name>', import.meta.url).href`. */
  readonly sibling: () => string;
}

type ReadFile = (path: string | URL) => Uint8Array<ArrayBuffer>;
// Captured at load, before a program's globals: a browser worker's request, else Node's file read.
const HostXhr = typeof XMLHttpRequest === 'function' ? XMLHttpRequest : undefined;
const readNodeFile = ((): ReadFile | undefined => {
  if (HostXhr !== undefined || typeof process === 'undefined') return undefined;
  const { getBuiltinModule } = process as unknown as {
    getBuiltinModule?: (id: string) => { readFileSync: ReadFile };
  };
  return getBuiltinModule?.('node:fs').readFileSync;
})();
const HostURL = URL;

function assetUrl({ name, sibling }: AssetFile): string {
  const directory = (globalThis as Record<string, unknown>)[ASSETS_URL_ENV];
  if (typeof directory !== 'string' || directory.length === 0) return sibling();
  return directory[directory.length - 1] === '/' ? directory + name : `${directory}/${name}`;
}

function read(url: string): BufferSource {
  if (readNodeFile !== undefined)
    return readNodeFile(url.startsWith('file:') ? new HostURL(url) : url);
  // A worker's synchronous request takes a `responseType`; only a window's does not.
  const xhr = new (HostXhr as typeof XMLHttpRequest)();
  xhr.open('GET', url, false);
  xhr.responseType = 'arraybuffer';
  try {
    xhr.send();
  } catch (cause) {
    throw new Error('no answer (offline, or a CSP whose connect-src does not allow it)', { cause });
  }
  if (xhr.status !== 200) throw new Error(`HTTP ${xhr.status}`);
  return xhr.response as ArrayBuffer;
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
