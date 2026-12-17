import type { TwinDelivery } from '@riftydev/npm-client/internal';
import { isBrowserTwinPackage } from '@riftydev/shadow-registry/runtime';
import {
  type FsSync,
  OpfsFsSync,
  type PersistFailureReport,
  asyncVfs,
  dirname,
  isAbsolute,
  joinPath,
  normalizePath,
} from '@riftydev/vfs';
import { setSyncMirror, syncStore } from '@riftydev/vfs/internal';
import { InstallMirrorVfs } from '../glue/install-mirror-vfs.ts';
import { createInstallStampAuthority } from '../glue/install-stamp-authority.ts';
import { reportHasFailure } from '../glue/install-stamp.ts';
import { SyncMirrorVfs } from '../glue/sync-mirror-vfs.ts';
import { createInstallClaimFs } from './install-claim-fs.ts';
import type { PreparedTwins } from './no-coi-invocation-scope.ts';
import { TWIN_CACHE_PREFIX } from './no-coi-project-fs.ts';

/** One composition per Worker; raw capabilities stay in the owner. */
export function createNoCoiInstallContext() {
  // The store, not the realm's view: guards sit under the view so each followed path is checked.
  const raw = syncStore();
  const native = asyncVfs();
  if (!native) throw new Error('toolchain paired VFS is not ready');
  const guarded = createInstallClaimFs(raw);
  setSyncMirror(guarded.fs, { async: new SyncMirrorVfs() });
  return Object.freeze({
    fs: guarded.fs,
    // Validated snapshot payloads may replace a whole target subtree, including old claims.
    applicationFs: raw,
    // Structured clone owns the snapshot copy; guest reads remain detached.
    readRecoveryFile: (path: string) => raw.readFileBytesSync(path),
    claims: guarded.claims,
    installerVfs: new InstallMirrorVfs(raw instanceof OpfsFsSync ? raw : undefined, native),
    stamps: createInstallStampAuthority({
      runtimeTier: 'no-coi',
      vfs: new SyncMirrorVfs(),
      fsSync: guarded.fs,
      claimIo: guarded.claims,
    }),
  });
}

interface Trigger {
  name: string;
  version: string;
  last?: Promise<PreparedTwins['results'][number]>;
  failure?: PreparedTwins['results'][number];
}

function parseTriggers(bytes: Uint8Array, launcher: boolean): Trigger[] {
  const manifest = JSON.parse(new TextDecoder().decode(bytes));
  if (launcher)
    return manifest?.name === 'esbuild' &&
      manifest.scripts?.postinstall === 'node install.js' &&
      typeof manifest.version === 'string'
      ? [{ name: manifest.name, version: manifest.version }]
      : [];
  const packages = manifest?.packages;
  const found: Trigger[] = [];
  if (!packages || typeof packages !== 'object') return found;
  for (const [path, item] of Object.entries(packages)) {
    if (
      !item ||
      typeof item !== 'object' ||
      !('version' in item) ||
      typeof item.version !== 'string'
    )
      continue;
    const index = path.lastIndexOf('node_modules/');
    if (index < 0 || (index > 0 && path[index - 1] !== '/')) continue;
    const name = 'name' in item ? item.name : path.slice(index + 'node_modules/'.length);
    if (typeof name === 'string' && isBrowserTwinPackage(name))
      found.push({ name, version: item.version });
  }
  return found;
}

// npm's hidden locks are discovery hints only. The resolver still checks the loaded package.
export function createTwinLookup(fs: FsSync) {
  const locks = new Map<string, { stamp: string; triggers: Trigger[] }>();
  function read(path: string) {
    try {
      const stat = fs.statSyncOrNull(path);
      if (stat?.isFile) {
        const stamp = JSON.stringify([
          stat.metadata?.ino,
          stat.metadata?.ctime,
          stat.mtime,
          stat.size,
        ]);
        const cached = locks.get(path);
        if (cached?.stamp === stamp) return cached.triggers;
        const bytes = fs.readFileBytesSync(path);
        let triggers: Trigger[] = [];
        try {
          triggers = parseTriggers(bytes, path.endsWith('/package.json'));
        } catch {
          /* Malformed lock. Report at use. */
        }
        locks.set(path, { stamp, triggers });
        return triggers;
      }
    } catch {
      /* Unreadable hints cannot prevent unrelated commands. */
    }
    locks.delete(path);
    return [];
  }
  return (cwd: string, entry?: string) => {
    if (!isAbsolute(cwd)) throw Error('expected absolute cwd');
    const seen = new Set<string>();
    const found = new Map<string, Trigger>();
    function walk(start: string) {
      let dir = start;
      while (!seen.has(dir)) {
        seen.add(dir);
        if (!dir.endsWith('/node_modules')) {
          for (const item of read(joinPath(dir, 'node_modules/.package-lock.json')))
            found.set(`${item.name}@${item.version}`, item);
        }
        if (dir === '/') break;
        dir = dirname(dir);
      }
    }
    if (entry) {
      const path = normalizePath(isAbsolute(entry) ? entry : joinPath(cwd, entry));
      walk(dirname(path));
      // npm's postinstall starts this launcher before writing the hidden lock.
      if (path.endsWith('/bin/esbuild')) {
        for (const item of read(joinPath(dirname(dirname(path)), 'package.json')))
          found.set(`${item.name}@${item.version}`, item);
      }
    }
    walk(normalizePath(cwd));
    return [...found.values()];
  };
}

export function createTwinPreparation(
  fs: FsSync,
  store: FsSync,
  flush: () => Promise<PersistFailureReport | undefined>,
  registry: () => string | undefined,
) {
  let lookup = createTwinLookup(fs);
  let configured = registry();
  let deliver: TwinDelivery | undefined;
  return async (
    cwd: string,
    entry?: string,
    child?: { name: string; version: string; resume: boolean },
  ): Promise<PreparedTwins> => {
    const config = registry();
    if (config !== configured) {
      configured = config;
      lookup = createTwinLookup(fs);
      const prior = deliver;
      deliver = undefined;
      await prior?.close();
    }
    const hints = lookup(cwd, entry).filter(
      (item) => !child || (item.name === child.name && item.version === child.version),
    );
    if (!hints.length) return { catalogue: [], results: [] };
    const { loadTwinDelivery } = await import('@riftydev/npm-client/internal');
    const { BROWSER_TWINS: catalogue, createTwinDelivery } = await loadTwinDelivery();
    if (!deliver && config) {
      const { twinRegistry } = await import('../glue/registry-fetch.ts');
      const { origin, base } = JSON.parse(config);
      deliver ??= createTwinDelivery({
        fs: store,
        cachePrefix: TWIN_CACHE_PREFIX,
        flush: async (dir) => {
          const report = await flush();
          return (
            !report ||
            !reportHasFailure(report, (path) => path === dir || path.startsWith(`${dir}/`))
          );
        },
        registry: twinRegistry(origin, base),
        registryKey: JSON.stringify([origin, base]),
      });
    }
    async function acquire(trigger: Trigger) {
      const rule = catalogue.find((rule) => rule.packageName === trigger.name);
      if (!rule) throw Error('unknown twin trigger');
      const request = { name: rule.twin.packageName, version: trigger.version };
      try {
        if (!deliver) throw Error('no connected HTTP registry');
        return { ...request, root: await deliver.ensure(request) };
      } catch (error) {
        // A missing twin only fails a program that actually loads this version.
        return { ...request, error: String(error) };
      }
    }
    const results = await Promise.all(
      hints.map(async (trigger) => {
        if (child) {
          // Only an actual load asks. A repeat after the SW deadline joins that attempt.
          trigger.failure = undefined;
          if (!child.resume || !trigger.last) trigger.last = acquire(trigger);
          return trigger.last;
        }
        if (trigger.failure) return trigger.failure;
        const result = await acquire(trigger);
        if (!('error' in result)) return result;
        // An unrelated launch must not spend another stall timeout. A consumer releases this error.
        const failure = {
          ...result,
          retry() {
            if (trigger.failure === failure) trigger.failure = undefined;
          },
        };
        trigger.failure = failure;
        return failure;
      }),
    );
    return { catalogue, results };
  };
}
