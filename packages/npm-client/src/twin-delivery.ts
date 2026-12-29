import { BROWSER_TWINS } from '@riftydev/shadow-registry/twins';
import type { FsSync } from '@riftydev/vfs';
import type { FetchHost } from './bounded-fetch.ts';
import type { RegistryClient } from './registry.ts';
import { matchesRange } from './semver.ts';
import { computeIntegrity } from './tarball-cache.ts';
import { extractPackageTarGz } from './unpacker.ts';
import { Semaphore } from './utils/semaphore.ts';

export { BROWSER_TWINS };
type TwinCatalogueEntry = (typeof BROWSER_TWINS)[number];

export type TwinSave = 'saved' | 'unsettled' | { readonly refused: string };

interface Delivery {
  readonly host?: FetchHost;
  readonly fs: FsSync;
  readonly cachePrefix: string;
  /** What the disk says of `dir`: saved; still being written past the report's time; or refused, and why. */
  readonly flush: (dir: string) => Promise<TwinSave>;
  /** All written so far has really settled, however long it takes. */
  readonly settled?: (() => Promise<void>) | undefined;
  readonly registry: RegistryClient;
  readonly registryKey: string;
}

const encode = new TextEncoder();
const decode = new TextDecoder();
const marker = '.rifty-twin-ready.json';
// npm 11 fetch-timeout applies separately to each HTTP request.
const fetchTimeoutMs = 5 * 60_000;
const limitOf = (rule: TwinCatalogueEntry) => rule.maxBytes ?? 32 * 1024 * 1024;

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
async function receipt(files: Record<string, Uint8Array>, integrity: string, host?: FetchHost) {
  const hashes = await (host?.settle ?? Promise).all(
    Object.keys(files)
      .sort()
      .map(async (path) => [
        path,
        await computeIntegrity(files[path] as Uint8Array, 'sha512', host),
      ]),
  );
  return JSON.stringify({ integrity, hashes });
}

async function verified(
  { fs, host }: Delivery,
  dir: string,
  rule: TwinCatalogueEntry,
  version: string,
) {
  const ready = `${dir}/${marker}`;
  if (!fs.statSyncOrNull(ready)?.isFile) return false;
  const record = decode.decode(fs.readFileBytesSync(ready));
  const files: Record<string, Uint8Array> = Object.create(null);
  let remaining = limitOf(rule);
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
      record === (await receipt(files, integrity, host))
    );
  } catch {
    return false;
  }
}

async function fetchPackage(
  { registry, host }: Delivery,
  rule: TwinCatalogueEntry,
  version: string,
  session: AbortSignal,
) {
  const { setTimeout, clearTimeout, AbortController } = host ?? globalThis;
  async function download<T>(read: (signal: AbortSignal) => Promise<T>) {
    session.throwIfAborted();
    const request = new AbortController();
    const cancel = () => request.abort();
    session.addEventListener('abort', cancel);
    const timer = setTimeout(
      () => request.abort(new Error('twin download timed out')),
      fetchTimeoutMs,
    );
    try {
      return await read(request.signal);
    } finally {
      clearTimeout(timer);
      session.removeEventListener('abort', cancel);
    }
  }
  const name = rule.twin.packageName;
  const metadata = await download((signal) => registry.getPackument(name, { signal, host }));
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
  const limit = limitOf(rule);
  const bytes = await download((signal) =>
    registry.getTarball(item.dist.tarball, { signal, host, maxBytes: limit }),
  );
  if ((await computeIntegrity(bytes, 'sha512', host)) !== integrity) throw Error('EINTEGRITY');
  const tree = await extractPackageTarGz(bytes, limit, host);
  checkEntries(tree.files, rule, version);
  return { ...tree, record: await receipt(tree.files, integrity, host) };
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
  const { fs, flush, cachePrefix } = options;
  const { AbortController } = options.host ?? globalThis;
  const session = new AbortController();
  // A lock can request many different versions. Same fetch concurrency as the installer's.
  const slots = new Semaphore(8, options.host?.Promise);
  // One async owner serves all children. A failed attempt leaves no fulfilled entry.
  const roots = new Map<string, Promise<string>>();
  const refusal = (said: TwinSave) =>
    typeof said === 'object' ? Error(`twin cache persistence failed: ${said.refused}`) : null;
  // The program has its package. A refusal that comes only now goes from the project's report and from
  // its next writes with the cache itself; what a program has not read yet it finds missing.
  async function follow(key: string, dir: string) {
    await options.settled?.();
    if (session.signal.aborted || !refusal(await flush(dir)) || session.signal.aborted) return;
    roots.delete(key);
    resetVersion(fs, dir);
  }
  async function provide(key: string, rule: TwinCatalogueEntry, version: string) {
    session.signal.throwIfAborted();
    const scope = await computeIntegrity(
      encode.encode(options.registryKey),
      'sha256',
      options.host,
    );
    const dir = `${cachePrefix}${scope.replaceAll('/', '_')}+${rule.twin.packageName.replace('/', '+')}@${version}`;
    const root = `${dir}/package`;
    if (!(await verified(options, dir, rule, version)) || refusal(await flush(dir))) {
      session.signal.throwIfAborted();
      resetVersion(fs, dir);
      const full = refusal(await flush(dir));
      if (full) throw full;
      const { files, modes, record } = await fetchPackage(options, rule, version, session.signal);
      session.signal.throwIfAborted();
      // Recursive mkdir would charge shared ancestors to a failed OPFS batch.
      fs.mkdirSync(root, {});
      for (const [path, bytes] of Object.entries(files)) {
        let parent = root;
        for (const part of path.split('/').slice(0, -1)) {
          parent += `/${part}`;
          if (!fs.existsSync(parent)) fs.mkdirSync(parent, {});
        }
        fs.writeFileSync(`${root}/${path}`, bytes, modes[path]);
      }
      fs.writeFileSync(`${dir}/${marker}`, encode.encode(record));
      const said = await flush(dir);
      const refused = refusal(said);
      if (refused) {
        resetVersion(fs, dir);
        await flush(dir);
        throw refused;
      }
      // A store that is gone by then has nothing to take away, and its own writes tell of it.
      if (said === 'unsettled') follow(key, dir).catch(() => {});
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
      pending = slots
        .run(() => provide(key, rule, version))
        .catch((error) => {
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
      await (options.host?.settle ?? Promise).allSettled(roots.values());
      roots.clear();
    },
  };
}
