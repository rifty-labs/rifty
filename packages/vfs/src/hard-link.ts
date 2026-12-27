import { VfsError } from './errors.ts';
import type { LinkResolvingFsSync } from './links.ts';
import type { AskedPath } from './path.ts';

/**
 * `link(2)` as Linux answers it on a filesystem without hard links (ADR-0596 §6; the stores key a
 * file by its path): once both walks hold (`existing`'s final link not followed) and the new name is
 * free, the store's mounts answer (`assertLinkable`: `EROFS`, `EXDEV`), else `EPERM`.
 */
export function hardLink(view: LinkResolvingFsSync, existing: AskedPath, to: AskedPath): never {
  view.lookup(existing, false);
  const { entry, name, slashed } = to;
  const at = view.walkedEntry(to);
  if (name === '' || name === '.' || name === '..' || isTaken(view, at))
    throw new VfsError('EEXIST', entry);
  if (slashed) throw new VfsError('ENOENT', entry);
  view.store.assertLinkable?.(view.canonical(existing.entry, existing.slashed), at);
  throw new VfsError('EPERM', existing.entry);
}

function isTaken(view: LinkResolvingFsSync, canonical: string): boolean {
  try {
    view.store.lstatSync(canonical);
    return true;
  } catch (error) {
    if (error instanceof VfsError && error.code === 'ENOENT') return false;
    throw error;
  }
}
