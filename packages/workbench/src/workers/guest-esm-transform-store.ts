/**
 * A Node entry realm's side of the project's ESM transform store (ADR-0631): its loader's client,
 * asked only for modules at paths a guest of the project can write itself (`guestCanWrite`).
 */
import {
  type EsmTransformStore,
  type SyncBinaryCall,
  type SyncCall,
  createEsmTransformStoreClient,
} from '@riftydev/runtime-js/internal';
import { createGuestLayout, guestCanWrite } from './guest-layout.ts';

export function guestEsmTransformStore(
  call: SyncCall,
  callBinary: SyncBinaryCall,
  realm: {
    remoteFsRoot?: string;
    publicRoot?: string;
    originalNpm: boolean;
  },
): EsmTransformStore | undefined {
  const { remoteFsRoot, publicRoot, originalNpm } = realm;
  if (remoteFsRoot === undefined || publicRoot === undefined) return undefined;
  const layout = createGuestLayout(publicRoot, remoteFsRoot, originalNpm);
  return createEsmTransformStoreClient({
    call,
    callBinary,
    admits: (id) => guestCanWrite(layout, id),
  });
}
