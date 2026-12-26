import type { OwnerEpoch } from '../glue/owner-vfs-protocol.ts';

/** One owner lifetime's name: versions and revisions of another compare to none of its own. */
export function createOwnerEpoch(): OwnerEpoch {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  throw new Error('owner VFS authority requires cryptographic randomness for its epoch');
}
