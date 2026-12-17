import type { SyncRpcCallerContext, SyncRpcHandler } from '@riftydev/kernel';
import type { TwinDelivery } from '@riftydev/npm-client/internal';
import { resolveAsFileOrDir } from '@riftydev/runtime-js/internal';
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
import { linkView, setSyncMirror, syncStore } from '@riftydev/vfs/internal';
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

type TwinRequest = { name: string; version: string };
interface Trigger extends TwinRequest {
  attempt?: Promise<PreparedTwins['results'][number]>;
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
  const view = linkView(fs);
  function read(requested: string) {
    let path = requested;
    try {
      const real = view.statReal(requested);
      path = real.path;
      const stat = real.stat;
      if (stat?.isFile) {
        const stamp = JSON.stringify([
          stat.metadata?.ino,
          stat.metadata?.ctime,
          stat.mtime,
          stat.size,
        ]);
        const cached = locks.get(path);
        if (cached?.stamp === stamp) return cached.triggers;
        const bytes = view.readFileBytesSync(path);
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
          for (const item of read(joinPath(dir, 'node_modules/.package-lock.json'))) {
            const key = `${item.name}@${item.version}`;
            if (!found.has(key)) found.set(key, item);
          }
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

export function createTwinPreparation(
  fs: FsSync,
  store: FsSync,
  flush: () => Promise<PersistFailureReport | undefined>,
  registry: () => string | undefined,
  host?: ReturnType<typeof captureTwinHost>,
) {
  let lookup = createTwinLookup(fs);
  let configured = registry();
  let deliver: TwinDelivery | undefined;
  let pending = new Set<Promise<PreparedTwins>>();
  async function load(
    cwd: string,
    entry: string | undefined,
    child: TwinRequest | undefined,
    group: typeof pending,
  ): Promise<PreparedTwins> {
    const config = registry();
    if (config !== configured) {
      configured = config;
      lookup = createTwinLookup(fs);
      const prior = deliver;
      deliver = undefined;
      await prior?.close();
    }
    let main = entry;
    if (entry) {
      try {
        const view = linkView(fs);
        const path = isAbsolute(entry) ? entry : joinPath(cwd, entry);
        const real = view.statReal(path);
        if (real.stat?.isFile) main = real.path;
        else {
          const resolved = resolveAsFileOrDir(view, new Map(), path);
          if (resolved) main = view.realpathSync(resolved);
        }
      } catch {
        // The Node loader owns main resolution errors.
      }
    }
    const hints = lookup(cwd, main).filter(
      (item) => !child || (item.name === child.name && item.version === child.version),
    );
    if (!hints.length) return { catalogue: [], results: [] };
    const { loadTwinDelivery } = await import('@riftydev/npm-client/internal');
    const { BROWSER_TWINS: catalogue, createTwinDelivery } = await loadTwinDelivery();
    if (!deliver && config) {
      const { twinRegistry } = await import('../glue/registry-fetch.ts');
      if (group !== pending || config !== configured) return { catalogue, results: [] };
      const { origin, base } = JSON.parse(config);
      deliver ??= createTwinDelivery({
        fs: store,
        host,
        cachePrefix: TWIN_CACHE_PREFIX,
        flush: async (dir) => {
          const report = await flush();
          return (
            !report ||
            !reportHasFailure(report, (path) => path === dir || path.startsWith(`${dir}/`))
          );
        },
        registry: twinRegistry(origin, base, host?.fetch),
        registryKey: JSON.stringify([origin, base]),
      });
    }
    if (group !== pending || config !== configured) return { catalogue, results: [] };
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
    const results = await (host?.settle ?? Promise).all(
      hints.map(async (trigger) => {
        if (child || !trigger.attempt) trigger.attempt = acquire(trigger);
        const attempt = trigger.attempt;
        const result = await attempt;
        if (!result.error) return result;
        const retry = () => {
          if (trigger.attempt === attempt) trigger.attempt = undefined;
        };
        if (group !== pending) retry();
        return child ? result : { ...result, retry };
      }),
    );
    return { catalogue, results };
  }
  function prepare(cwd: string, entry?: string, child?: TwinRequest) {
    const group = pending;
    const work = load(cwd, entry, child, group).finally(() => group.delete(work));
    group.add(work);
    return work;
  }
  // Stop and parent exit join child writes before the next invocation or recovery snapshot.
  prepare.cancel = async () => {
    if (!pending.size) return;
    const group = pending;
    pending = new Set();
    const prior = deliver;
    deliver = undefined;
    await (host?.settle ?? Promise).allSettled([...group, prior?.close()]);
  };
  return prepare;
}

// Descendants share a caller route. Only an outstanding SW reply retains its own attempt.
export function childTwinHandler(
  prepare: (cwd: string, entry: string | undefined, child: TwinRequest) => Promise<PreparedTwins>,
  host = captureTwinHost(),
): SyncRpcHandler {
  const routes = new WeakMap<SyncRpcCallerContext, Map<number, Promise<PreparedTwins>>>();
  let next = 0;

  return async (request, caller) => {
    if (!caller) throw Error('missing child route');
    let waiting = routes.get(caller);
    if (!waiting) {
      waiting = new Map();
      routes.set(caller, waiting);
    }
    let work: Promise<PreparedTwins>;
    if (typeof request === 'number') {
      const prior = waiting.get(request);
      if (!prior) throw Error('unknown twin preparation');
      waiting.delete(request);
      work = prior;
    } else {
      const { cwd, entry, name, version } = request as Record<string, unknown>;
      if (
        typeof cwd !== 'string' ||
        (entry !== undefined && typeof entry !== 'string') ||
        typeof name !== 'string' ||
        typeof version !== 'string'
      )
        throw Error('invalid twin preparation request');
      work = prepare(cwd, entry, { name, version });
    }
    let timer: ReturnType<typeof host.setTimeout> | undefined;
    try {
      return await host.settle.race([
        work,
        new host.Promise<number>((resolve) => {
          timer = host.setTimeout(() => {
            waiting.set(++next, work);
            resolve(next);
          }, 20_000);
        }),
      ]);
    } finally {
      host.clearTimeout(timer);
    }
  };
}
