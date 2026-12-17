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
  readonly flush: () => Promise<void>;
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

// The marker is private to the owner. Recheck the entire tree once per owner lifetime,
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

async function fetchPackage({ registry }: Delivery, rule: TwinCatalogueEntry, version: string) {
  const name = rule.twin.packageName;
  const signal = AbortSignal.timeout(30_000);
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

export type TwinDelivery = (cacheRoot: string, input: unknown) => Promise<string>;

export function createTwinDelivery(options: Delivery): TwinDelivery {
  const { fs, flush } = options;
  // One async owner serves all children. A failed attempt leaves no fulfilled entry.
  const roots = new Map<string, Promise<string>>();
  async function provide(cacheRoot: string, rule: TwinCatalogueEntry, version: string) {
    const scope = await computeIntegrity(encode.encode(options.registryKey), 'sha256');
    const dir = `${cacheRoot}/${scope.replaceAll('/', '_')}/${rule.twin.packageName.replace('/', '+')}@${version}`;
    const root = `${dir}/package`;
    if (await verified(fs, dir, rule, version)) {
      await flush();
      return root;
    }
    const { files, modes, record } = await fetchPackage(options, rule, version);
    // No child sees this directory before the marker and durability barrier.
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true });
    for (const [path, bytes] of Object.entries(files)) {
      const file = `${root}/${path}`;
      fs.mkdirSync(dirname(file), { recursive: true });
      fs.writeFileSync(file, bytes, modes[path]);
    }
    fs.writeFileSync(`${dir}/${marker}`, encode.encode(record));
    await flush();
    return root;
  }
  return async (cacheRoot: string, input: unknown) => {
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
    const key = JSON.stringify([cacheRoot, name, version]);
    let pending = roots.get(key);
    if (!pending) {
      pending = provide(cacheRoot, rule, version).catch((error) => {
        roots.delete(key);
        throw error;
      });
      roots.set(key, pending);
    }
    return pending;
  };
}
