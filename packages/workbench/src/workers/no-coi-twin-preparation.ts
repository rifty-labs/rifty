import type { SyncRpcCallerContext, SyncRpcHandler } from '@riftydev/kernel';
import type { TwinDelivery } from '@riftydev/npm-client/internal';
import {
  createPkgCache,
  parseBinLauncherTarget,
  resolveAsFileOrDir,
} from '@riftydev/runtime-js/internal';
import {
  browserTwinLauncher,
  isBrowserTwinPackage,
} from '@riftydev/shadow-registry/runtime/twin-triggers';
import type { FsSync, PersistFailureReport } from '@riftydev/vfs';
import { dirname, isAbsolute, joinPath, normalizePath } from '@riftydev/vfs/internal';
import { linkView } from '@riftydev/vfs/internal';
import { installStampPath, reportHasFailure } from '../glue/install-stamp.ts';
import type { captureTwinHost } from './no-coi-install-context.ts';
import { type PreparedTwins, invocationTwins } from './no-coi-twin-rules.ts';

type TwinRequest = { name: string; version: string };
interface Trigger extends TwinRequest {
  attempt?: Promise<PreparedTwins['results'][number]>;
}

function parseTriggers(bytes: Uint8Array): Trigger[] {
  const packages = JSON.parse(new TextDecoder().decode(bytes))?.packages;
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
          triggers = parseTriggers(bytes);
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
          const items = read(joinPath(dir, 'node_modules/.package-lock.json'));
          // Beside a claim the tree is npm-client's: it has its substitutes, nothing is fetched.
          const own = items.length > 0 && view.existsSync(installStampPath(dir));
          for (const item of own ? [] : items) {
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
      const hint = browserTwinLauncher(view, path);
      if (hint) {
        const key = `${hint.name}@${hint.version}`;
        if (!found.has(key)) found.set(key, hint);
      }
    }
    walk(normalizePath(cwd));
    return [...found.values()];
  };
}

export function createTwinPreparation(
  fs: FsSync,
  store: FsSync,
  cachePrefix: string,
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
        if (real.stat?.isFile) {
          main = real.path;
          // The built-in npm's `.bin` file names the program npm's link would lead to.
          const bin = dirname(main);
          const target =
            bin.endsWith('/node_modules/.bin') &&
            parseBinLauncherTarget(new TextDecoder().decode(view.readFileBytesSync(main)));
          if (target) main = joinPath(bin, target);
        } else {
          const resolved = resolveAsFileOrDir(view, createPkgCache(), path);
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
    const { origin, base } = config ? JSON.parse(config) : {};
    if (!deliver && origin) {
      const { twinRegistry } = await import('../glue/registry-fetch.ts');
      if (group !== pending || config !== configured) return { catalogue, results: [] };
      deliver ??= createTwinDelivery({
        fs: store,
        host,
        cachePrefix,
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
        if (!deliver)
          throw Error("no connected HTTP registry: set registryOrigin, or run rifty's npm install");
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
  prepare.launch = async (cwd: string, entry?: string) =>
    invocationTwins(await prepare(cwd, entry));
  prepare.child = childTwinHandler(prepare, host);
  return prepare;
}

// Only an outstanding SW reply retains its own attempt.
export function childTwinHandler(
  prepare: (cwd: string, entry: string | undefined, child: TwinRequest) => Promise<PreparedTwins>,
  host?: ReturnType<typeof captureTwinHost>,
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
    const clock = host ?? globalThis;
    let timer: ReturnType<typeof clock.setTimeout> | undefined;
    try {
      return await (host?.settle ?? Promise).race([
        work,
        new clock.Promise<number>((resolve) => {
          timer = clock.setTimeout(() => {
            waiting.set(++next, work);
            resolve(next);
          }, 20_000);
        }),
      ]);
    } finally {
      clock.clearTimeout(timer);
    }
  };
}
