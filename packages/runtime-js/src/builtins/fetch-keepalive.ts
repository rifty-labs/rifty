/** Node Fetch classes, one counted network source, and the streaming-Wasm ceiling (ADR-0541). */
import { type FetchTarget, installWebAssemblyStreamingCeilings } from './fetch-globals.ts';
import { installNodeFetch } from './fetch/install.ts';

/** Install once on the target before guest entry. */
export function installFetchKeepalive(target: FetchTarget = globalThis as FetchTarget): void {
  installWebAssemblyStreamingCeilings(target.WebAssembly);
  installNodeFetch(target);
}
