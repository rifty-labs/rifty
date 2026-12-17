// Load at Node launch only. Boot, eval and filesystem operations must not fetch shadow-registry.
import { NotImplementedError } from '@riftydev/io';
import type { TwinSubstitutionOptions } from '@riftydev/runtime-js/loader';
import {
  isBrowserTwinPackage,
  matchesBrowserTwin,
  needsBrowserTwin,
} from '@riftydev/shadow-registry/runtime';
import { type FsSync, dirname, isAbsolute, joinPath, normalizePath } from '@riftydev/vfs';
import { linkView } from '@riftydev/vfs/internal';

export interface PreparedTwins {
  catalogue: TwinSubstitutionOptions['catalogue'];
  results: { name: string; version: string; root?: string; error?: string; retry?: () => void }[];
}

function unseen(name: string, version: string): never {
  throw new NotImplementedError(
    `twin-catalogue.${name}@${version}.missing-twin`,
    'Run npm install or start the program from the project directory.',
  );
}

// Only this launch's roots are visible to resolution, even after a warm launch in another project.
export function invocationTwins(
  source: PreparedTwins | ((name: string, version: string) => PreparedTwins),
): TwinSubstitutionOptions {
  const { catalogue, results } =
    typeof source === 'function' ? { catalogue: [], results: [] } : source;
  return {
    catalogue,
    matches: matchesBrowserTwin,
    onMissingRule(name, version, subpath, bytes) {
      if (!needsBrowserTwin(name, subpath, bytes)) return;
      if (typeof source === 'function') {
        const ready = source(name, version);
        if (ready.catalogue.length) return invocationTwins(ready);
      }
      unseen(name, version);
    },
    ensureTwin(name, version) {
      const trigger = catalogue.find((rule) => rule.twin.packageName === name)?.packageName ?? name;
      const result = results.find((item) => item.name === name && item.version === version);
      if (!result) unseen(trigger, version);
      if (result.error) {
        result.retry?.();
        throw new NotImplementedError(
          `twin-catalogue.${trigger}@${version}.delivery`,
          `${name}@${version}: ${result.error}. Run the command again to retry.`,
        );
      }
      return result.root;
    },
  };
}

export type TwinRequest = { name: string; version: string };
export interface Trigger extends TwinRequest {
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
          for (const item of read(joinPath(dir, 'node_modules/.package-lock.json'))) {
            const key = `${item.name}@${item.version}`;
            if (!found.has(key)) found.set(key, item);
          }
        }
        if (dir === '/') break;
        dir = dirname(dir);
      }
    }
    if (entry) walk(dirname(normalizePath(isAbsolute(entry) ? entry : joinPath(cwd, entry))));
    walk(normalizePath(cwd));
    return [...found.values()];
  };
}
