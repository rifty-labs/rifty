import { isAbsolute, joinPath, normalizePath } from '@riftydev/vfs/internal';
import type { HostCommitRequest, OwnerEpoch, PathVersion } from '../glue/owner-vfs-protocol.ts';
import type { VfsEntryKind } from '../glue/vfs-entries.ts';

/** Pure helpers of the owner VFS authority. */
export interface TrackedEntry {
  readonly kind: VfsEntryKind;
  readonly version: PathVersion;
}

export function normalizeOwnerPath(path: string): string {
  if (!isAbsolute(path)) {
    throw new Error(`VFS path must be absolute (ADR-0199); got: '${path}'`);
  }
  return normalizePath(path);
}

export function createOwnerEpoch(): OwnerEpoch {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  throw new Error('owner VFS authority requires cryptographic randomness for its epoch');
}

export function cloneHostCommitRequest(request: HostCommitRequest): HostCommitRequest {
  return request.kind === 'write'
    ? { ...request, data: new Uint8Array(request.data) }
    : { ...request };
}

export function pathDepth(path: string): number {
  return path === '/' ? 0 : path.split('/').length - 1;
}

export function descendantOf(path: string, root: string): boolean {
  return root === '/' ? path !== '/' : path.startsWith(`${root}/`);
}

export function missingDirectories(
  entries: ReadonlyMap<string, TrackedEntry>,
  path: string,
  root: string,
): string[] {
  const missing: string[] = [];
  if (!entries.has(root)) missing.push(root);
  if (path === root) return missing;
  let current = root;
  const relative = root === '/' ? path.slice(1) : path.slice(root.length + 1);
  for (const segment of relative.split('/')) {
    current = joinPath(current, segment);
    if (!entries.has(current)) missing.push(current);
  }
  return missing;
}
