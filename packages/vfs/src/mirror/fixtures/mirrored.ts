// Test support: one store, its publisher, and an FsSync that reads metadata as a guest Worker does.
import type { FsSync } from '../../fs-sync.ts';
import { dirnameNormalized } from '../../path.ts';
import { MIRRORED_CALLS, ShmMirrorClient, mirrorReads } from '../client.ts';
import { type MirrorLimits, ShmMirrorPublisher } from '../publisher.ts';

export const METADATA = MIRRORED_CALLS;
export type MetadataCall = (typeof METADATA)[number];

export interface Mirrored {
  readonly publisher: ShmMirrorPublisher;
  readonly client: ShmMirrorClient;
  /** Writes through the publisher; metadata from the mirror, the owner (the store) when it declines. */
  readonly fs: FsSync;
  /** Calls the mirror handed to the owner, beyond the root's listing and misses right under it. */
  readonly declined: string[];
}

export function mirrored(store: FsSync, root = '/', limits?: MirrorLimits): Mirrored {
  const publisher = new ShmMirrorPublisher(store, limits);
  publisher.cover(root, publisher);
  const exists = (path: string) => {
    try {
      store.lstatSync(path);
      return true;
    } catch {
      return false;
    }
  };
  // What the client leaves to the owner by design (client.ts `#at`).
  const rootOwned = (call: string, path: string) => {
    if (path === root) return call === 'readdirSync';
    if (!path.startsWith(root === '/' ? '/' : `${root}/`) || exists(path)) return false;
    let at = path;
    do at = dirnameNormalized(at);
    while (at !== root && !exists(at));
    return at === root;
  };
  const declined: string[] = [];
  const owner = new Proxy(publisher, {
    get(target, key) {
      const value = Reflect.get(target, key) as unknown;
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        const path = args[0] as string;
        if ((METADATA as readonly PropertyKey[]).includes(key) && !rootOwned(String(key), path))
          declined.push(`${String(key)} ${path}`);
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  const fs = mirrorReads(owner as FsSync, publisher.buffer);
  return { publisher, client: new ShmMirrorClient(publisher.buffer), fs, declined };
}
