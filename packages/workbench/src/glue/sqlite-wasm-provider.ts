/**
 * Sync sql.js wasm-bytes provider for the `node:sqlite` builtin (backlog:
 * net/sqlite-lazy-engine). Installed at worker-realm boot: the engine is paid
 * for ONLY at the first `require('node:sqlite')` (the builtin factory calls the
 * provider → sync bring-up), never eagerly and never gated on a preset flag.
 *
 * Bytes arrive via SYNC XHR — legal in workers; the binary-through-text hack
 * (x-user-defined + charCodeAt & 0xff) is required because a sync XHR cannot
 * set responseType. The wasm URL is a bundled same-origin asset (D-004: no
 * hardcoded external URLs), HTTP-cached after the first realm's fetch.
 */
import { setSqliteEngineSyncProvider } from '@riftydev/net/sqlite/engine';

let precompiledModule: WebAssembly.Module | undefined;
let preloadPromise: Promise<WebAssembly.Module> | undefined;

export function setPrecompiledSqliteWasmModule(mod: WebAssembly.Module): void {
  precompiledModule = mod;
}

export function getPrecompiledSqliteWasmModule(): WebAssembly.Module | undefined {
  return precompiledModule;
}

/**
 * Fetch and compile `sql-wasm.wasm` once asynchronously so the compiled
 * `WebAssembly.Module` can be reused in the owner and shared with Workers via
 * structured clone without per-Worker sync XHR or recompilation.
 */
export function preloadSqliteWasmModule(url: string): Promise<WebAssembly.Module> {
  if (precompiledModule !== undefined) return Promise.resolve(precompiledModule);
  if (preloadPromise !== undefined) return preloadPromise;
  preloadPromise = (async () => {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`node:sqlite wasm fetch failed: HTTP ${response.status} for ${url}`);
    }
    const bytes = await response.arrayBuffer();
    const mod = await WebAssembly.compile(bytes);
    precompiledModule = mod;
    return mod;
  })();
  preloadPromise.catch(() => {
    preloadPromise = undefined;
  });
  return preloadPromise;
}

export function fetchWasmBytesSync(url: string): Uint8Array {
  const xhr = new XMLHttpRequest();
  xhr.open('GET', url, false);
  xhr.overrideMimeType('text/plain; charset=x-user-defined');
  xhr.send();
  // status 0 = opaque success in some worker/file contexts; anything else non-200 is a real miss.
  if (xhr.status !== 200 && xhr.status !== 0) {
    throw new Error(`node:sqlite wasm fetch failed: HTTP ${xhr.status} for ${url}`);
  }
  const text = xhr.responseText;
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff;
  return bytes;
}

export function installSqliteWasmSyncProvider(url: string | undefined): void {
  if (url === undefined) return;
  if (typeof url !== 'string' || url.trim().length === 0) {
    throw new Error('node:sqlite wasm URL must be non-empty');
  }
  setSqliteEngineSyncProvider(() => precompiledModule ?? fetchWasmBytesSync(url));
}
