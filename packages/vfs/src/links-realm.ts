/**
 * Link-target realm mapping for {@link LinkResolvingFsSync} (ADR-0596 §2): translates symlink
 * targets authored in a mounted guest namespace (ADR-0531) to and from the backing store's paths.
 */
import { NotImplementedError, VfsError } from './errors.ts';

/**
 * The namespace a link's target was written in, when it is not the store's own: a Workbench
 * owner reads links a guest wrote (ADR-0596 §2). `path` is the store directory in that namespace.
 */
export interface LinkRealm {
  readonly path: string;
  /** A path of that namespace → the store's; throws (by name) for one no store entry backs. */
  toStore(path: string): string;
  /** A store path that namespace does not show (reached through its link: `ENOENT`). */
  hides?(storePath: string): boolean;
}

export interface LinkViewOptions {
  /** The namespace of the links under a store directory, or `null`: the store's own. */
  readonly realm?: (directory: string) => LinkRealm | null;
}

/** One mount of a realm's namespace over a store directory (a Workbench guest mount, ADR-0531). */
export interface LinkMount {
  /** Absolute, normalized: the realm path. */
  readonly guest: string;
  /** Absolute, normalized: the store directory under it. */
  readonly owner: string;
  /** Names directly under the mount the realm does not show (a Workbench project's `.rifty`). */
  readonly reserved?: readonly string[];
}

const within = (ancestor: string, path: string): boolean =>
  ancestor === '/' || path === ancestor || path.startsWith(`${ancestor}/`);

const longest = (mounts: readonly LinkMount[], path: string, side: 'guest' | 'owner') => {
  let best: LinkMount | null = null;
  for (const mount of mounts)
    if (within(mount[side], path) && (best === null || mount[side].length > best[side].length))
      best = mount;
  return best;
};

const rebase = (path: string, from: string, to: string): string => {
  const rest = from === '/' ? path : path.slice(from.length);
  return to === '/' ? rest || '/' : `${to}${rest === '/' ? '' : rest}`;
};

/**
 * Links under `mounts`' store directories were written in the realm the mounts make: a target is
 * read there and mapped back. A realm path no mount covers, or under a mount's reserved name, is
 * `ENOENT` (the realm has nothing there), unless it is an ancestor of a mount — a realm directory
 * with no store entry: refused.
 */
export function mountedLinkRealm(
  mounts: readonly LinkMount[],
): NonNullable<LinkViewOptions['realm']> {
  const toStore = (path: string): string => {
    const mount = longest(mounts, path, 'guest');
    if (mount !== null) return rebase(path, mount.guest, mount.owner);
    if (mounts.some((m) => within(path, m.guest)))
      throw new NotImplementedError(
        'vfs.links.realm-target-unbacked',
        `link target ${path} is a directory above the mounts; the store has no entry for it`,
      );
    throw new VfsError('ENOENT', path);
  };
  const hidden = mounts.flatMap((m) =>
    (m.reserved ?? []).map((name) => (m.owner === '/' ? `/${name}` : `${m.owner}/${name}`)),
  );
  const hides = (storePath: string): boolean => hidden.some((h) => within(h, storePath));
  return (directory) => {
    const mount = longest(mounts, directory, 'owner');
    return mount === null
      ? null
      : { path: rebase(directory, mount.owner, mount.guest), toStore, hides };
  };
}

/** A target's `..` that a realm mapping could not take exactly (it would climb a mapped name). */
export const mappedDotDot = (target: string): NotImplementedError =>
  new NotImplementedError(
    'vfs.links.realm-target-dotdot',
    `link target ${target}: '..' after a name, read outside the namespace it was written in`,
  );
