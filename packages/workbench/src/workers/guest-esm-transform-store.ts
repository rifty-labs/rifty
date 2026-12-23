/**
 * A Node entry realm's side of the project's ESM transform store (ADR-0631): relays both methods
 * for the Workers it spawns, and returns its loader's client — asked only for modules at paths a
 * guest of the project can write itself (`guestCanWrite`).
 */
import type { SyncRpcDispatcher } from '@riftydev/kernel';
import {
  ESM_STORE_GET,
  ESM_STORE_PUT,
  type EsmTransformStore,
  type SyncBinaryCall,
  type SyncCall,
  createEsmTransformStoreClient,
} from '@riftydev/runtime-js/internal';
import { createGuestLayout, guestCanWrite } from './guest-layout.ts';

export function installGuestEsmTransformStore(
  dispatcher: SyncRpcDispatcher,
  call: SyncCall,
  callBinary: SyncBinaryCall,
  roots: { remoteFsRoot?: string; publicRoot?: string; originalNpm: boolean },
): EsmTransformStore | undefined {
  dispatcher.register(ESM_STORE_GET, (request) => call(ESM_STORE_GET, request));
  dispatcher.register(ESM_STORE_PUT, (frame) => callBinary(ESM_STORE_PUT, frame as Uint8Array), {
    decodeBinaryRequest: (frame) => frame,
  });
  const { remoteFsRoot, publicRoot, originalNpm } = roots;
  if (remoteFsRoot === undefined || publicRoot === undefined) return undefined;
  const layout = createGuestLayout(publicRoot, remoteFsRoot, originalNpm);
  return createEsmTransformStoreClient({
    call,
    callBinary,
    admits: (id) => guestCanWrite(layout, id),
  });
}
