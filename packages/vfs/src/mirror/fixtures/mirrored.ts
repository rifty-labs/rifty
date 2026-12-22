// Test support: one store, its publisher, and an FsSync that reads metadata as a guest Worker does.
import type { FsSync } from '../../fs-sync.ts';
import { MIRRORED_CALLS, ShmMirrorClient, mirrorReads } from '../client.ts';
import { ShmMirrorPublisher } from '../publisher.ts';

export const METADATA = MIRRORED_CALLS;
export type MetadataCall = (typeof METADATA)[number];

export interface Mirrored {
  readonly publisher: ShmMirrorPublisher;
  readonly client: ShmMirrorClient;
  /** Writes through the publisher; metadata from the mirror, the owner (the store) when it declines. */
  readonly fs: FsSync;
  /** Calls the mirror handed to the owner. */
  readonly declined: string[];
}

export function mirrored(store: FsSync, root = '/', bytes?: number): Mirrored {
  const publisher = new ShmMirrorPublisher(store, bytes);
  publisher.cover(root, publisher);
  const declined: string[] = [];
  const owner = new Proxy(publisher, {
    get(target, key) {
      const value = Reflect.get(target, key) as unknown;
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        if ((METADATA as readonly PropertyKey[]).includes(key))
          declined.push(`${String(key)} ${args[0]}`);
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  const fs = mirrorReads(owner as FsSync, publisher.buffer);
  return { publisher, client: new ShmMirrorClient(publisher.buffer), fs, declined };
}
