/**
 * Tarball cache (ADR-0023).
 *
 * Lives in the VFS at `/.rifty/tarball-cache/<sha-prefix>/<name>-<version>.tgz`,
 * where `<sha-prefix>` is the first two hex chars of the integrity hash —
 * sub-dirs keep any single directory listing small.
 *
 * Keyed on `name@version`. Integrity is re-verified on lookup before bytes
 * are returned.
 */
import type { Vfs } from '@riftydev/vfs';
import {
  computeIntegrity,
  parseIntegrityAlgorithm,
  tarballCachePath,
} from './tarball-integrity.ts';

export {
  TARBALL_CACHE_ROOT,
  computeIntegrity,
  parseIntegrityAlgorithm,
  tarballCachePath,
  type IntegrityAlgorithm,
} from './tarball-integrity.ts';

export interface TarballCache {
  /** Returns cached bytes if present and integrity-matches, else null. */
  get(name: string, version: string, integrity: string): Promise<Uint8Array | null>;
  /** Stores bytes under the (name, version, integrity) key. Returns the path. */
  put(name: string, version: string, integrity: string, bytes: Uint8Array): Promise<string>;
}

export class VfsTarballCache implements TarballCache {
  constructor(private readonly vfs: Vfs) {}

  async get(name: string, version: string, integrity: string): Promise<Uint8Array | null> {
    const path = tarballCachePath(name, version, integrity);
    if (!(await this.vfs.exists(path))) return null;
    const bytes = await this.vfs.readFile(path);
    const algorithm = parseIntegrityAlgorithm(integrity);
    if (algorithm === null) {
      // Unknown algorithm: cannot re-verify, so miss — caller refetches and
      // the fetch path surfaces the format error loudly.
      return null;
    }
    const actual = await computeIntegrity(bytes, algorithm);
    if (actual !== integrity) {
      // Corrupted entry — caller will refetch.
      return null;
    }
    return bytes;
  }

  async put(name: string, version: string, integrity: string, bytes: Uint8Array): Promise<string> {
    const path = tarballCachePath(name, version, integrity);
    const dir = path.slice(0, path.lastIndexOf('/'));
    await this.vfs.mkdir(dir, { recursive: true });
    await this.vfs.writeFile(path, bytes);
    return path;
  }
}
