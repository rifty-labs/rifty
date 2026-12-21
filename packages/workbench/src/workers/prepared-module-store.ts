/**
 * Owner-side prepared module store + authoritative file-version RPCs.
 *
 * Collects pre-resolved specifiers, immutable module metadata, pre-transformed
 * CJS sources, and pre-transformed ESM bundles (e.g. `pnpm.mjs`, `worker.js`)
 * reported asynchronously by child Workers, and broadcasts deltas to all virgin
 * idle Workers in the kernel pool so they compile V8 factories before any
 * command starts.
 *
 * Freshness: mutable files are tagged with `${ownerEpoch}:${authority.versionOf(ownerPath)}`
 * and validated via a single O(1) Sync-RPC before a pre-compiled factory runs.
 */

import type { SyncRpcDispatcher } from '@riftydev/kernel';
import { broadcastKernelWorkerPrewarmUpdate } from '@riftydev/kernel';
import type {
  PreparedCacheBatch,
  PreparedCjsWireEntry,
  PreparedEsmWireEntry,
  PreparedMetaWireEntry,
  PreparedResolveWireEntry,
} from '@riftydev/runtime-js/internal';
import { normalizePath } from '@riftydev/vfs/internal';
import { lstatOrNull } from '../glue/vfs-entries.ts';
import { type GuestLayout, resolveGuestPath } from './guest-layout.ts';
import type { OwnerVfsAuthority } from './owner-vfs-authority.ts';

export const PREPARED_CACHE_CHANNEL = 'prepared-cache-batch' as const;

export interface NodeEntryPrewarmPayload {
  readonly nodeEntryUrl?: string;
  readonly npmImageSab?: SharedArrayBuffer | null;
  readonly prepared?: PreparedCacheBatch;
}

export class OwnerPreparedModuleStore {
  private readonly cjsById = new Map<string, PreparedCjsWireEntry>();
  private readonly esmById = new Map<string, PreparedEsmWireEntry>();
  private readonly resolvesByKey = new Map<string, PreparedResolveWireEntry>();
  private readonly metasById = new Map<string, PreparedMetaWireEntry>();
  private npmImageSab: SharedArrayBuffer | null = null;

  constructor(private readonly nodeEntryUrl: string) {}

  setNpmImageSab(sab: SharedArrayBuffer | null): void {
    if (sab === null || this.npmImageSab === sab) return;
    this.npmImageSab = sab;
    broadcastKernelWorkerPrewarmUpdate({ npmImageSab: sab } satisfies NodeEntryPrewarmPayload);
  }

  ingestBatch(raw: unknown): void {
    if (typeof raw !== 'object' || raw === null) return;
    const batch = raw as PreparedCacheBatch;
    const deltaCjs: PreparedCjsWireEntry[] = [];
    const deltaEsm: PreparedEsmWireEntry[] = [];
    const deltaResolves: PreparedResolveWireEntry[] = [];
    const deltaMetas: PreparedMetaWireEntry[] = [];

    if (Array.isArray(batch.cjs)) {
      for (const entry of batch.cjs) {
        if (!entry || typeof entry.id !== 'string' || this.cjsById.has(entry.id)) continue;
        this.cjsById.set(entry.id, entry);
        deltaCjs.push(entry);
      }
    }
    if (Array.isArray(batch.esm)) {
      for (const entry of batch.esm) {
        if (!entry || typeof entry.id !== 'string') continue;
        const prev = this.esmById.get(entry.id);
        if (prev && prev.token === entry.token) continue;
        this.esmById.set(entry.id, entry);
        deltaEsm.push(entry);
      }
    }
    if (Array.isArray(batch.resolves)) {
      for (const entry of batch.resolves) {
        if (!entry || typeof entry.key !== 'string' || this.resolvesByKey.has(entry.key)) continue;
        this.resolvesByKey.set(entry.key, entry);
        deltaResolves.push(entry);
      }
    }
    if (Array.isArray(batch.metas)) {
      for (const entry of batch.metas) {
        if (!entry || typeof entry.id !== 'string' || this.metasById.has(entry.id)) continue;
        this.metasById.set(entry.id, entry);
        deltaMetas.push(entry);
      }
    }

    if (
      deltaCjs.length > 0 ||
      deltaEsm.length > 0 ||
      deltaResolves.length > 0 ||
      deltaMetas.length > 0
    ) {
      broadcastKernelWorkerPrewarmUpdate({
        prepared: {
          ...(deltaCjs.length > 0 ? { cjs: deltaCjs } : {}),
          ...(deltaEsm.length > 0 ? { esm: deltaEsm } : {}),
          ...(deltaResolves.length > 0 ? { resolves: deltaResolves } : {}),
          ...(deltaMetas.length > 0 ? { metas: deltaMetas } : {}),
        },
      } satisfies NodeEntryPrewarmPayload);
    }
  }

  snapshotForPrewarm(): NodeEntryPrewarmPayload {
    const prepared: PreparedCacheBatch = {
      ...(this.cjsById.size > 0 ? { cjs: [...this.cjsById.values()] } : {}),
      ...(this.esmById.size > 0 ? { esm: [...this.esmById.values()] } : {}),
      ...(this.resolvesByKey.size > 0 ? { resolves: [...this.resolvesByKey.values()] } : {}),
      ...(this.metasById.size > 0 ? { metas: [...this.metasById.values()] } : {}),
    };
    return {
      nodeEntryUrl: this.nodeEntryUrl,
      ...(this.npmImageSab !== null ? { npmImageSab: this.npmImageSab } : {}),
      prepared,
    };
  }
}

export function installPreparedFileVersionHandlers(
  dispatcher: SyncRpcDispatcher,
  authority: OwnerVfsAuthority,
  getLayout: () => GuestLayout | null,
): void {
  const tokenForGuestPath = (guestPath: string): string | null => {
    const layout = getLayout();
    if (layout === null) return null;
    const normalized = normalizePath(guestPath);
    const resolved = resolveGuestPath(layout, normalized);
    if (resolved.kind !== 'mount') return null;
    const st = lstatOrNull(authority, resolved.owner);
    // Never cache through symlinks: symlink targets can move independently.
    if (st === null || !st.isFile) return null;
    const version = authority.versionOf(resolved.owner);
    if (version === null) return null;
    return `${authority.ownerEpoch}:${String(version)}:${String(st.size)}`;
  };

  dispatcher.register('prepared.fileToken', (raw) => {
    const { path } = raw as { readonly path?: unknown };
    if (typeof path !== 'string') return null;
    return tokenForGuestPath(path);
  });

  dispatcher.register('prepared.validateToken', (raw) => {
    const { path, token } = raw as { readonly path?: unknown; readonly token?: unknown };
    if (typeof path !== 'string' || typeof token !== 'string') return false;
    const current = tokenForGuestPath(path);
    return current !== null && current === token;
  });
}
