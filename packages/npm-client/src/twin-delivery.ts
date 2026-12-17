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
  readonly flush: (dir: string) => Promise<boolean>;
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

// Replacing the whole version emits the replica subtree deletion even when the
// preceding cleanup failed. Recreating the empty directory also persists the
// ancestor chain touched by recursive mkdir. No sibling is part of the reset.
function resetVersion(fs: FsSync, dir: string) {
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true });
  fs.mkdirSync(dir, { recursive: true });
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
    const scope = await computeIntegrity(encode.encode(options.registryKey), 'sha256');
    const dir = `${cacheRoot}/${scope.replaceAll('/', '_')}/${rule.twin.packageName.replace('/', '+')}@${version}`;
    const root = `${dir}/package`;
    if (!(await verified(fs, dir, rule, version)) || !(await flush(dir))) {
      const { files, modes, record } = await download(rule, version);
      session.signal.throwIfAborted();
      resetVersion(fs, dir);
      for (const [path, bytes] of Object.entries(files)) {
        const file = `${root}/${path}`;
        fs.mkdirSync(dirname(file), { recursive: true });
        fs.writeFileSync(file, bytes, modes[path]);
      }
      fs.writeFileSync(`${dir}/${marker}`, encode.encode(record));
      if (!(await flush(dir))) {
        resetVersion(fs, dir);
        await flush(dir);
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
