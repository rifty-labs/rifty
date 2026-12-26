import { VfsError, basename, isAbsolute, normalizePath } from '@riftydev/vfs/internal';
import { LinkResolvingFsSync } from '@riftydev/vfs/internal';
import type { OwnerVfsSnapshotEntry } from '../glue/owner-vfs-protocol.ts';
import { lstatOrNull } from '../glue/vfs-entries.ts';
import type {
  OwnerProjectVfsFrame,
  PageProjectVfsFrame,
  ProjectVfsDirectoryEntry,
} from '../workbench/project-vfs-protocol.ts';
import { createGuestLayout } from './guest-layout.ts';
import { ownerLinkRealm } from './owner-link-realm.ts';
import type { OwnerVfsAuthority } from './owner-vfs-authority.ts';

type AtomicFileEntry = Extract<OwnerVfsSnapshotEntry, { readonly kind: 'file' }>;

/** The authority, and its links followed in the project's guest namespace (ADR-0596 §2). */
export interface ProjectReads {
  readonly authority: OwnerVfsAuthority;
  readonly links: LinkResolvingFsSync;
}

export interface ProjectReadOptions {
  readonly authority: OwnerVfsAuthority;
  readonly publicRoot: string;
  readonly projectRoot: string;
  readonly originalNpm?: boolean;
}

export function projectReads({
  authority,
  publicRoot,
  projectRoot,
  originalNpm,
}: ProjectReadOptions): ProjectReads {
  const layout = createGuestLayout(publicRoot, projectRoot, originalNpm);
  return {
    authority,
    links: new LinkResolvingFsSync(authority, { realm: ownerLinkRealm(() => layout) }),
  };
}

function requiredVersion(authority: OwnerVfsAuthority, path: string): string {
  const version = authority.versionOf(path);
  if (version === null) throw new Error(`owner VFS version missing for ${path}`);
  return version;
}

/**
 * What a read of `path` lands on: links on the way and a final one followed, as the guest's
 * `fs.readFileSync` does; `null` when nothing is there (a dangling link too). A loop is `ELOOP`.
 */
function landing({ authority, links }: ProjectReads, path: string) {
  try {
    const real = links.canonical(path, true);
    const stat = lstatOrNull(authority, real);
    return stat === null ? null : { real, stat };
  } catch (error) {
    if (error instanceof VfsError && (error.code === 'ENOENT' || error.code === 'ENOTDIR'))
      return null;
    throw error;
  }
}

export function atomicFile(reads: ProjectReads, path: string): AtomicFileEntry {
  const at = landing(reads, path);
  if (at?.stat.isFile !== true) throw new Error(`No file exists at ${path}`);
  const content = reads.authority.readFileBytesSync(at.real);
  return {
    path,
    kind: 'file',
    size: content.byteLength,
    content,
    version: requiredVersion(reads.authority, at.real),
  };
}

export function atomicDirectory(
  reads: ProjectReads,
  path: string,
): readonly ProjectVfsDirectoryEntry[] {
  const at = landing(reads, path);
  if (at?.stat.isDirectory !== true) throw new Error(`No directory exists at ${path}`);
  const { authority } = reads;
  return authority
    .readdirSync(at.real)
    .map((child) => {
      // Listed under the path read (`ls src/lib/`), versioned where it lives.
      const childPath = `${path}/${child.name}`;
      const real = `${at.real === '/' ? '' : at.real}/${child.name}`;
      const version = requiredVersion(authority, real);
      if (child.isSymbolicLink === true) {
        const target = authority.readlinkSync(real);
        const size = new TextEncoder().encode(target).byteLength;
        return Object.freeze({ path: childPath, kind: 'link' as const, size, version, target });
      }
      const kind = child.isDirectory ? ('dir' as const) : ('file' as const);
      const size = kind === 'dir' ? 0 : authority.statSync(real).size;
      if (size === undefined) throw new Error(`owner VFS file size missing for ${childPath}`);
      return Object.freeze({ path: childPath, kind, size, version });
    })
    .sort((left, right) => {
      if (left.kind !== right.kind) {
        if (left.kind === 'dir') return -1;
        if (right.kind === 'dir') return 1;
      }
      const leftName = basename(left.path).toLowerCase();
      const rightName = basename(right.path).toLowerCase();
      return leftName < rightName
        ? -1
        : leftName > rightName
          ? 1
          : left.path.localeCompare(right.path);
    });
}

export function errorFrom(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export function assertProjectPath(projectRoot: string, path: string, allowRoot: boolean): void {
  if (
    typeof path !== 'string' ||
    !isAbsolute(path) ||
    path.includes('\0') ||
    normalizePath(path) !== path ||
    (path !== projectRoot && !path.startsWith(`${projectRoot}/`)) ||
    (!allowRoot && path === projectRoot)
  ) {
    throw new TypeError('Project VFS path is outside the active project');
  }
}

export function readError(error: unknown): { readonly name: string; readonly message: string } {
  const failure = errorFrom(error);
  return {
    name: failure.name.length > 0 ? failure.name : 'Error',
    message: failure.message,
  };
}

export function readFileResult(
  reads: ProjectReads,
  projectRoot: string,
  frame: Extract<PageProjectVfsFrame, { readonly type: 'workbench:project-vfs-read-file' }>,
): OwnerProjectVfsFrame {
  assertProjectPath(projectRoot, frame.path, true);
  let result: OwnerProjectVfsFrame;
  try {
    result = {
      type: 'workbench:project-vfs-read-file-result',
      requestId: frame.requestId,
      ok: true,
      ownerEpoch: reads.authority.ownerEpoch,
      treeRevision: reads.authority.treeRevision,
      entry: atomicFile(reads, frame.path),
    };
  } catch (error) {
    result = {
      type: 'workbench:project-vfs-read-file-result',
      requestId: frame.requestId,
      ok: false,
      error: readError(error),
    };
  }
  return result;
}

export function readDirectoryResult(
  reads: ProjectReads,
  projectRoot: string,
  frame: Extract<PageProjectVfsFrame, { readonly type: 'workbench:project-vfs-read-directory' }>,
): OwnerProjectVfsFrame {
  assertProjectPath(projectRoot, frame.path, true);
  let result: OwnerProjectVfsFrame;
  try {
    result = {
      type: 'workbench:project-vfs-read-directory-result',
      requestId: frame.requestId,
      ok: true,
      ownerEpoch: reads.authority.ownerEpoch,
      treeRevision: reads.authority.treeRevision,
      entries: Object.freeze(atomicDirectory(reads, frame.path)),
    };
  } catch (error) {
    result = {
      type: 'workbench:project-vfs-read-directory-result',
      requestId: frame.requestId,
      ok: false,
      error: readError(error),
    };
  }
  return result;
}
