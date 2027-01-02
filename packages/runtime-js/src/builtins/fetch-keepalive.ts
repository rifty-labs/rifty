/** Node Fetch classes, one counted network source, and WebAssembly's streaming calls over them (ADR-0541). */
import type { FetchTarget } from './fetch-globals.ts';
import { installNodeFetch } from './fetch/install.ts';
import { installWebAssemblyStreaming } from './wasm-streaming.ts';

/** Install once on the target before guest entry. */
export function installFetchKeepalive(target: FetchTarget = globalThis as FetchTarget): void {
  installWebAssemblyStreaming(target.WebAssembly);
  installNodeFetch(target);
}
