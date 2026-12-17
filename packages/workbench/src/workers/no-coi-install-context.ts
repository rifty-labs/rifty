import { asyncVfs } from '@riftydev/vfs';
import { setSyncMirror, syncStore } from '@riftydev/vfs/internal';
import { SyncMirrorVfs } from '../glue/sync-mirror-vfs.ts';
import { createInstallClaimFs } from './install-claim-fs.ts';
import type { NoCoiInstallClaims } from './no-coi-install-claims.ts';

/** One composition per Worker; raw capabilities stay in the owner. */
export function createNoCoiInstallContext() {
  // The store, not the realm's view: guards sit under the view so each followed path is checked.
  const raw = syncStore();
  const native = asyncVfs();
  if (!native) throw new Error('toolchain paired VFS is not ready');
  const guarded = createInstallClaimFs(raw);
  setSyncMirror(guarded.fs, { async: new SyncMirrorVfs() });
  let installClaims: NoCoiInstallClaims | undefined;
  return Object.freeze({
    fs: guarded.fs,
    // Validated snapshot payloads may replace a whole target subtree, including old claims.
    applicationFs: raw,
    // Structured clone owns the snapshot copy; guest reads remain detached.
    readRecoveryFile: (path: string) => raw.readFileBytesSync(path),
    claims: guarded.claims,
    /** Only an install fetches this code. One stamp authority per Worker (ADR-0261). */
    async installClaims() {
      const { createNoCoiInstallClaims } = await import('./no-coi-install-claims.ts');
      installClaims ??= createNoCoiInstallClaims(raw, native, guarded);
      return installClaims;
    },
  });
}

// Capture before runtime-js installs guest timers and fetch in this Worker.
export function captureTwinHost() {
  return {
    fetch: globalThis.fetch.bind(globalThis),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    Promise,
    AbortController,
    // installHostAsyncKeepalive wraps both prototypes in place.
    digest: crypto.subtle?.digest.bind(crypto.subtle),
    blobStream: Blob.prototype.stream,
    Blob,
    Response,
    DecompressionStream: globalThis.DecompressionStream,
    settle: {
      race: Promise.race.bind(Promise),
      all: Promise.all.bind(Promise),
      allSettled: Promise.allSettled.bind(Promise),
    },
  };
}
