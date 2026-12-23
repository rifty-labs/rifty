/**
 * A Node entry realm's side of the project's ESM transform store (ADR-0631): its loader's client,
 * asked only for modules at paths a guest of the project can write itself (`guestCanWrite`).
 * Only a realm whose sync requests reach the owner directly has one: a relayed realm's request
 * would wait on its guest parent's loop (blocked in `Atomics.wait` or SQLite's busy wait), so it
 * loads as without a store. Nothing relays the store's methods.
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
    /** `KernelProcessSpec.relayed`: only `false` (stamped direct) gets a store. */
    relayed: boolean | undefined;
    remoteFsRoot?: string;
    publicRoot?: string;
    originalNpm: boolean;
  },
): EsmTransformStore | undefined {
  const { relayed, remoteFsRoot, publicRoot, originalNpm } = realm;
  if (relayed !== false || remoteFsRoot === undefined || publicRoot === undefined) return undefined;
  const layout = createGuestLayout(publicRoot, remoteFsRoot, originalNpm);
  return createEsmTransformStoreClient({
    call,
    callBinary,
    admits: (id) => guestCanWrite(layout, id),
  });
}
