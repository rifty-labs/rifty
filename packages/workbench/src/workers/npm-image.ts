import { decompressHost, fetchHost } from '@riftydev/io/internal/primitives';
import type { FsSync } from '@riftydev/vfs';
import { VfsError, dirname } from '@riftydev/vfs/internal';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { drainByteStreamBounded, fetchAssetBytesBounded } from '../glue/bounded-asset-fetch.ts';
import { sha256Identity } from '../glue/dep-snapshot.ts';
import { lstatOrNull } from '../glue/vfs-entries.ts';
export { assertFreshSandbox } from './install-claim-guard.ts';

const decodedSize = 13_062_446;
const digest = 'sha256:d849d36499655f91da351bf2773a3be13f93a7ac164c188243e04b6a449000c0';
const label = 'npm 11.21.3 image';

const BIN = '/usr/local/bin';
const MODULES = '/usr/local/lib/node_modules';

function builtinConfig(registry: string | null): Uint8Array {
  // As npm's own default is written: `npm config get registry` prints it.
  const source =
    registry === null
      ? 'offline=true'
      : `registry=${registry.endsWith('/') ? registry : `${registry}/`}`;
  // `npm init` and `npm version` in a workspace rebuild node_modules, dropping what rifty put there.
  return new TextEncoder().encode(`${source}\nworkspaces-update=false\n`);
}

/** The prefix with no npm in it: what a project shows until the image is needed. */
export function emptyNpmImage(base = ''): FsSync {
  const fs = new MemoryFsSync();
  for (const path of [BIN, MODULES]) fs.mkdirSync(base + path, { recursive: true });
  return fs;
}

/** The image's files, and the loader's analysis table of them (ADR-0684): one JSON line. */
export interface NpmImage {
  readonly fs: FsSync;
  readonly analysis: Uint8Array;
}

/**
 * Whole, the image has npm and npx as links in `/usr/local/bin`. For `beside` rifty's own npm it is
 * npm's directory alone, with the connected registry (`null`: none) in npm's builtin config: every
 * other source of npm's settings, a project's `.npmrc` too, goes before it.
 */
export async function fetchNpmImage(
  url: string,
  signal: AbortSignal,
  base = '',
  beside?: { readonly registry: string | null },
): Promise<NpmImage> {
  try {
    const compressed = await fetchAssetBytesBounded(url, {
      label,
      signal,
      maxBytes: 4 * 1024 * 1024,
      fetchImpl: (path, init) =>
        fetchHost(path, {
          ...init,
          mode: 'same-origin',
          redirect: 'error',
        }),
    });
    const bytes = await drainByteStreamBounded(decompressHost(compressed, 'gzip'), {
      label,
      maxBytes: decodedSize,
    });
    if ((await sha256Identity(bytes)) !== digest) throw new Error('digest mismatch');
    signal.throwIfAborted();
    // Only the build-pinned index reaches the parser. Memory nodes reference slices of one buffer.
    const end = bytes.indexOf(10);
    const rows: [string, number, string | number][] = JSON.parse(
      new TextDecoder().decode(bytes.subarray(0, end)),
    );
    // The analysis table: parsed by the realm that loads the files (`analysisTableLookup`).
    const tableEnd = bytes.indexOf(10, end + 1);
    const analysis = bytes.subarray(end + 1, tableEnd);
    const fs = emptyNpmImage(base);
    let at = tableEnd + 1;
    for (const [guest, mode, value] of rows) {
      if (beside && guest.startsWith(`${BIN}/`)) continue;
      const path = base + guest;
      fs.mkdirSync(dirname(path), { recursive: true });
      if (typeof value === 'string') fs.symlinkSync(value, path);
      else {
        fs.writeFileSync(path, bytes.subarray(at, at + value), mode);
        at += value;
      }
    }
    if (beside) fs.writeFileSync(`${base}${MODULES}/npm/npmrc`, builtinConfig(beside.registry));
    return { fs, analysis };
  } catch (error) {
    throw new Error(`${label}: ${signal.aborted ? 'aborted' : String(error)}`, { cause: error });
  }
}

// Below the link view: ELINK retries through the same policy at the physical target.
export function npmMount(store: FsSync, image: FsSync, base = '', commands = true) {
  const bin = base + BIN;
  const modules = base + MODULES;
  const roots = [`${modules}/npm`, ...(commands ? [`${bin}/npm`, `${bin}/npx`] : [])];
  // Missing ancestors belong to the image until a guest writes a global sibling.
  const parents = new Set([
    base || '/',
    `${base}/usr`,
    `${base}/usr/local`,
    bin,
    `${base}/usr/local/lib`,
    modules,
  ]);
  for (const path of parents) {
    const prior = lstatOrNull(store, path);
    if (prior && !prior.isDirectory) throw new Error(`${label}: not a directory: ${path}`);
  }
  for (const path of roots) {
    if (lstatOrNull(store, path)) throw new Error(`${label}: path already exists: ${path}`);
  }
  const owns = (path: string) => roots.some((root) => path === root || path.startsWith(`${root}/`));
  const virtual = (path: string) => parents.has(path) && !store.existsSync(path);
  return {
    virtual,
    source: (path: string) => (owns(path) || virtual(path) ? image : store),
    readdir(path: string) {
      if (!parents.has(path) || virtual(path)) return this.source(path).readdirSync(path);
      const entries = new Map(image.readdirSync(path).map((entry) => [entry.name, entry]));
      for (const entry of store.readdirSync(path)) entries.set(entry.name, entry);
      return [...entries.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    },
    // Both stores name the destination on a missing parent. Only that miss precedes
    // creation: source, claim and backend refusals must leave the prefix virtual.
    create<T>(path: string, apply: () => T): T {
      try {
        return apply();
      } catch (error) {
        if (!(error instanceof VfsError && error.code === 'ENOENT' && error.path === path))
          throw error;
        const dir = parents.has(path) ? path : dirname(path);
        if (!virtual(dir)) throw error;
        store.mkdirSync(dir, { recursive: true });
        return apply();
      }
    },
    protect(path: string, destructive: boolean) {
      if (owns(path) || (destructive && parents.has(path)))
        throw new VfsError('EROFS', path, `EROFS: read-only ${label}: ${path}`);
    },
    copy(from: string, to: string, follow: boolean) {
      if (!owns(from)) return false;
      const stat = image.lstatSync(from);
      if (!follow && stat.isSymbolicLink) {
        const prior = lstatOrNull(store, to);
        if (prior?.isDirectory) throw new VfsError('EISDIR', to);
        if (prior) store.rmSync(to, {});
        store.symlinkSync(image.readlinkSync(from), to);
      } else store.writeFileSync(to, new Uint8Array(image.readFileBytesSync(from)), stat.mode);
      return true;
    },
  };
}
