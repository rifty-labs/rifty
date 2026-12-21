import type { FsSync } from '@riftydev/vfs';
import { dirname, isAbsolute, joinPath, normalizePath } from '@riftydev/vfs/internal';
import type { HostCommitRequest, OwnerEpoch, PathVersion } from '../glue/owner-vfs-protocol.ts';
import type { VfsEntryKind } from '../glue/vfs-entries.ts';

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

export function isLinkFreePathCheck(
  entries: ReadonlyMap<string, TrackedEntry>,
  path: string,
  followFinal: boolean,
  logicalRootOf: (path: string) => string,
): boolean {
  if (!isAbsolute(path)) return false;
  const normalized = normalizePath(path);
  if (normalized !== path) return false;
  const root = logicalRootOf(normalized);
  if (followFinal && entries.get(normalized)?.kind === 'link') return false;
  let cur = normalized;
  while (cur !== root) {
    cur = dirname(cur);
    if (entries.get(cur)?.kind !== 'dir') return false;
  }
  return true;
}

export function missingDirectoriesOf(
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

export function trackedSubtreeWalk(
  fs: FsSync,
  entries: ReadonlyMap<string, TrackedEntry>,
  root: string,
  logicalRootOf: (path: string) => string,
): string[] {
  const logicalRoot = logicalRootOf(root);
  const own = entries.get(root);
  if (own === undefined) return [];
  if (own.kind !== 'dir') return [root];
  const paths: string[] = [];
  const visit = (dir: string): void => {
    if (logicalRootOf(dir) !== logicalRoot) return;
    const entry = entries.get(dir);
    if (entry === undefined) return;
    paths.push(dir);
    if (entry.kind !== 'dir') return;
    let children: ReturnType<FsSync['readdirSync']>;
    try {
      children = fs.readdirSync(dir);
    } catch {
      return;
    }
    for (const child of children) visit(joinPath(dir, child.name));
  };
  visit(root);
  return paths;
}
