/** Tarball cache layout and SRI integrity (ADR-0023): no installer, no VFS. */
import { hostDigest } from '@riftydev/vfs/internal';
import type { VersionManifest } from './registry.ts';

export const TARBALL_CACHE_ROOT = '/.rifty/tarball-cache';

/**
 * Accepted SRI algorithms. Default sha512 (npm packuments since npm@5).
 * sha256 stays supported: vendored integration fixtures (ADR-0021) use it,
 * and some private-registry mirrors serve sha256-only metadata.
 * sha1 verifies legacy npm lock pins; new unpinned bytes still use sha512.
 */
export type IntegrityAlgorithm = 'sha1' | 'sha256' | 'sha384' | 'sha512';

const WEBCRYPTO_NAMES: Record<IntegrityAlgorithm, string> = {
  sha1: 'SHA-1',
  sha256: 'SHA-256',
  sha384: 'SHA-384',
  sha512: 'SHA-512',
};

/**
 * Parse the algorithm prefix from an SRI string (`sha512-<base64>`).
 * Returns `null` on missing/unsupported prefix — caller surfaces an
 * integrity-format error rather than defaulting and producing a misleading
 * mismatch.
 */
export function parseIntegrityAlgorithm(integrity: string): IntegrityAlgorithm | null {
  const dash = integrity.indexOf('-');
  if (dash <= 0) return null;
  const prefix = integrity.slice(0, dash);
  if (prefix === 'sha1' || prefix === 'sha256' || prefix === 'sha384' || prefix === 'sha512')
    return prefix;
  return null;
}

/**
 * Hash `bytes` and return the SRI string for `algorithm` (default sha512).
 * When verifying against a known `spec.integrity`, pass the algorithm parsed
 * from that spec so the comparison is apples-to-apples.
 */
export async function computeIntegrity(
  bytes: Uint8Array,
  algorithm: IntegrityAlgorithm = 'sha512',
  host?: Pick<SubtleCrypto, 'digest'>,
): Promise<string> {
  const source = bytes as unknown as BufferSource;
  const name = WEBCRYPTO_NAMES[algorithm];
  const digest = await (host ? host.digest(name, source) : hostDigest(name, source));
  const bin = String.fromCharCode(...new Uint8Array(digest));
  const b64 = btoa(bin);
  return `${algorithm}-${b64}`;
}

/** Exact VFS key used by cache writers and portable snapshot replay state. */
export function tarballCachePath(name: string, version: string, integrity: string): string {
  const prefix = integrity.includes('-') ? (integrity.split('-')[1]?.slice(0, 2) ?? '00') : '00';
  // Escape slashes in scoped names so each entry stays a single file rather
  // than spawning extra path segments under the prefix.
  const safeName = name.replace(/\//g, '__');
  return `${TARBALL_CACHE_ROOT}/${prefix}/${safeName}-${version}.tgz`;
}

/**
 * npm metadata's SHA-1 shasum is an acquisition proof when SRI is absent. pacote
 * (`registry.js`) selects `dist.integrity ? … : dist.shasum ? … : null` by truthiness:
 * an empty/null SRI never disarms a declared shasum, an empty shasum declares nothing.
 */
export function manifestIntegrity(manifest: VersionManifest, name: string): string | undefined {
  if (manifest.dist.integrity) return manifest.dist.integrity;
  const shasum = manifest.dist.shasum;
  if (!shasum) return undefined;
  if (typeof shasum !== 'string' || !/^[a-f\d]{40}$/i.test(shasum)) {
    throw new TypeError(`Invalid SHA-1 shasum for ${name}@${manifest.version}`);
  }
  const bytes = Uint8Array.from(shasum.match(/../g)!, (pair) => Number.parseInt(pair, 16));
  return `sha1-${btoa(String.fromCharCode(...bytes))}`;
}
