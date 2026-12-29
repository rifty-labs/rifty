import { bindHostFetch } from '@riftydev/io/internal/primitives';
import { asyncVfs } from '@riftydev/vfs/internal';
import { countWrites, replicaRetry, setSyncMirror, syncStore } from '@riftydev/vfs/internal';
import { SyncMirrorVfs } from '../glue/sync-mirror-vfs.ts';
import { createInstallClaimFs } from './install-claim-fs.ts';
import type { NoCoiInstallClaims } from './no-coi-install-claims.ts';

/** One composition per Worker; raw capabilities stay in the owner. */
export function createNoCoiInstallContext() {
  // The store, not the realm's view: guards sit under the view so each followed path is checked.
  const raw = syncStore();
  countWrites(raw);
  const native = asyncVfs();
  if (!native) throw new Error('toolchain paired VFS is not ready');
  const guarded = createInstallClaimFs(raw);
  setSyncMirror(guarded.fs, { async: new SyncMirrorVfs() });
  let installClaims: NoCoiInstallClaims | undefined;
  return Object.freeze({
    fs: guarded.fs,
    // Validated snapshot payloads may replace a whole target subtree, including old claims.
    applicationFs: raw,
    /** What twin delivery asks of the disk; the views over the store do not carry its retry. */
    twinDurability: {
      fence: guarded.fs.fence?.bind(guarded.fs),
      retryReplica: replicaRetry(raw),
    },
    // Structured clone owns the snapshot copy; guest reads remain detached.
    readRecoveryFile: (path: string) => raw.readFileBytesSync(path),
    claims: guarded.claims,
    /** Only an install fetches this code, by its composition's loader. One stamp authority per Worker (ADR-0261). */
    async installClaims(load: () => Promise<typeof import('./no-coi-install-claims.ts')>) {
      const { createNoCoiInstallClaims } = await load();
      installClaims ??= createNoCoiInstallClaims(raw, native, guarded);
      return installClaims;
    },
  });
}

// The runtime Worker has already installed guest timers and fetch when the owner starts.
export function captureTwinHost(
  platform: Pick<typeof globalThis, 'fetch' | 'setTimeout' | 'clearTimeout'> = globalThis,
) {
  return {
    fetch: bindHostFetch(platform.fetch.bind(globalThis)),
    setTimeout: platform.setTimeout.bind(globalThis),
    clearTimeout: platform.clearTimeout.bind(globalThis),
    Promise,
    AbortController,
    // installHostAsyncKeepalive wraps the prototype in place.
    digest: crypto.subtle?.digest.bind(crypto.subtle),
    settle: {
      race: Promise.race.bind(Promise),
      all: Promise.all.bind(Promise),
      allSettled: Promise.allSettled.bind(Promise),
    },
  };
}
