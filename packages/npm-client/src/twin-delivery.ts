import { BROWSER_TWINS } from '@riftydev/shadow-registry/twins';
import { type FsSync, dirname } from '@riftydev/vfs';
import type { RegistryClient } from './registry.ts';
import { matchesRange } from './semver.ts';
import { computeIntegrity } from './tarball-cache.ts';
import { extractPackageTarGz } from './unpacker.ts';

export { BROWSER_TWINS };
type TwinCatalogueEntry = (typeof BROWSER_TWINS)[number];

interface Delivery {
  readonly fs: FsSync;
  readonly cacheRoot: string;
  readonly flush: (dir: string, scope: 'entry' | 'tree') => Promise<boolean>;
  readonly registry: RegistryClient;
  readonly registryKey: string;
}

const encode = new TextEncoder();
const decode = new TextDecoder();
const marker = '.rifty-twin-ready.json';
const limit = 32 * 1024 * 1024;

function checkEntries(
  files: Record<string, Uint8Array>,
  rule: TwinCatalogueEntry,
  version: string,
) {
  const manifest = JSON.parse(decode.decode(files['package.json']));
  if (manifest?.name !== rule.twin.packageName || manifest.version !== version)
    throw new Error('twin manifest mismatch');
  for (const path of [...Object.values(rule.redirects), ...rule.requiredFiles]) {
    if (!files[path]?.length) throw new Error(`entry-drift: missing ${path}`);
  }
}

// The marker is private to the owner. Recheck the entire tree once per project session,
// including additional files that would change resolution inside the package.
async function receipt(files: Record<string, Uint8Array>, integrity: string) {
  const hashes = await Promise.all(
    Object.keys(files)
      .sort()
      .map(async (path) => [path, await computeIntegrity(files[path] as Uint8Array)]),
  );
  return JSON.stringify({ integrity, hashes });
}

async function verified(fs: FsSync, dir: string, rule: TwinCatalogueEntry, version: string) {
  const ready = `${dir}/${marker}`;
  if (!fs.statSyncOrNull(ready)?.isFile) return false;
  const record = decode.decode(fs.readFileBytesSync(ready));
  const files: Record<string, Uint8Array> = Object.create(null);
  let remaining = limit;
  const walk = (path: string, prefix: string): boolean => {
    for (const entry of fs.readdirSync(path)) {
      const child = `${path}/${entry.name}`;
      const rel = prefix + entry.name;
      if (entry.isDirectory) {
        if (!walk(child, `${rel}/`)) return false;
      } else {
        if (!entry.isFile) return false;
        const bytes = fs.readFileBytesSync(child);
        remaining -= bytes.length;
        if (remaining < 0) return false;
        files[rel] = bytes;
      }
    }
    return true;
  };
  const root = `${dir}/package`;
  if (!fs.statSyncOrNull(root)?.isDirectory || !walk(root, '')) return false;
  try {
    const { integrity } = JSON.parse(record);
    checkEntries(files, rule, version);
    return (
      typeof integrity === 'string' &&
      integrity.startsWith('sha512-') &&
      record === (await receipt(files, integrity))
    );
  } catch {
    return false;
  }
}

async function fetchPackage(
  { registry }: Delivery,
  rule: TwinCatalogueEntry,
  version: string,
  signal: AbortSignal,
) {
  const name = rule.twin.packageName;
  const metadata = await registry.getPackument(name, { signal });
  const item = metadata.versions[version];
  if (!item) throw Error('missing-twin');
  const integrity = item.dist.integrity;
  if (
    metadata.name !== name ||
    item.name !== name ||
    item.version !== version ||
    !integrity?.startsWith('sha512-')
  )
    throw Error('invalid twin registry metadata');
  const bytes = await registry.getTarball(item.dist.tarball, { signal, maxBytes: limit });
  if ((await computeIntegrity(bytes)) !== integrity) throw Error('EINTEGRITY');
  const tree = await extractPackageTarGz(bytes, limit);
  checkEntries(tree.files, rule, version);
  return { ...tree, record: await receipt(tree.files, integrity) };
}

// A recursive mkdir also charges existing ancestors to a failed OPFS batch.
function makeMissingDirs(fs: FsSync, path: string) {
  const missing: string[] = [];
  for (let dir = path; dir !== '/' && !fs.existsSync(dir); dir = dirname(dir)) missing.push(dir);
  for (const dir of missing.reverse()) fs.mkdirSync(dir, {});
}

// Keep an empty directory after cleanup so even a failed deletion is replayed
// as a whole-subtree replacement on the next attempt.
function resetVersion(fs: FsSync, dir: string) {
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true });
  fs.mkdirSync(dir, {});
}

export interface TwinDelivery {
  ensure(input: unknown): Promise<string>;
  close(): Promise<void>;
}

export function createTwinDelivery(options: Delivery): TwinDelivery {
  const { fs, flush, cacheRoot } = options;
  const session = new AbortController();
  // One async owner serves all children. A failed attempt leaves no fulfilled entry.
  const roots = new Map<string, Promise<string>>();
  let cache: Promise<string> | undefined;
  async function prepareCache() {
    const scope = await computeIntegrity(encode.encode(options.registryKey), 'sha256');
    session.signal.throwIfAborted();
    const path = `${cacheRoot}/${scope.replaceAll('/', '_')}`;
    // Failed mkdirs remain visible in the sync mirror. Only replay failed,
    // empty entries, never a healthy root with a dirty version underneath.
    if (fs.existsSync(path)) {
      const failed: string[] = [];
      for (const dir of [path, cacheRoot, dirname(cacheRoot)]) {
        if (await flush(dir, 'entry')) break;
        failed.push(dir);
      }
      session.signal.throwIfAborted();
      if (!failed.length) return path;
      for (const dir of failed) {
        if (fs.readdirSync(dir).length) break;
        fs.rmSync(dir, {});
      }
    }
    makeMissingDirs(fs, path);
    if (!(await flush(path, 'entry'))) throw Error('twin cache root persistence failed');
    return path;
  }
  async function download(rule: TwinCatalogueEntry, version: string) {
    session.signal.throwIfAborted();
    const request = new AbortController();
    const cancel = () => request.abort();
    session.signal.addEventListener('abort', cancel);
    const timer = setTimeout(() => request.abort(new Error('twin download timed out')), 30_000);
    try {
      return await fetchPackage(options, rule, version, request.signal);
    } finally {
      clearTimeout(timer);
      session.signal.removeEventListener('abort', cancel);
    }
  }
  async function provide(rule: TwinCatalogueEntry, version: string) {
    cache ??= prepareCache().catch((error) => {
      cache = undefined;
      throw error;
    });
    const dir = `${await cache}/${rule.twin.packageName.replace('/', '+')}@${version}`;
    const root = `${dir}/package`;
    if (!(await verified(fs, dir, rule, version)) || !(await flush(dir, 'tree'))) {
      const { files, modes, record } = await download(rule, version);
      session.signal.throwIfAborted();
      resetVersion(fs, dir);
      for (const [path, bytes] of Object.entries(files)) {
        const file = `${root}/${path}`;
        makeMissingDirs(fs, dirname(file));
        fs.writeFileSync(file, bytes, modes[path]);
      }
      fs.writeFileSync(`${dir}/${marker}`, encode.encode(record));
      if (!(await flush(dir, 'tree'))) {
        resetVersion(fs, dir);
        await flush(dir, 'tree');
        throw Error('twin cache persistence failed');
      }
    }
    session.signal.throwIfAborted();
    return root;
  }
  async function ensure(input: unknown) {
    session.signal.throwIfAborted();
    if (!input || typeof input !== 'object') throw Error('invalid twin request');
    const { name, version } = input as Record<string, unknown>;
    const rule = BROWSER_TWINS.find((candidate) => candidate.twin.packageName === name);
    if (
      !rule ||
      typeof version !== 'string' ||
      !/^\d+\.\d+\.\d+$/.test(version) ||
      version.length > 80 ||
      !matchesRange(version, rule.admittedRange)
    )
      throw Error('invalid twin request');
    const key = `${name}@${version}`;
    let pending = roots.get(key);
    if (!pending) {
      pending = provide(rule, version).catch((error) => {
        roots.delete(key);
        throw error;
      });
      roots.set(key, pending);
    }
    return pending;
  }
  return {
    ensure,
    async close() {
      session.abort();
      await Promise.allSettled(roots.values());
      roots.clear();
    },
  };
}
