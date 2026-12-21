import { VfsError } from './errors.ts';
import type { FsSync } from './fs-sync.ts';
import { normalizeAbsolute } from './path.ts';

interface RenameAsked {
  readonly entry: string;
  readonly name: string;
  readonly slashed: boolean;
}

function isPlainRenameAsked(a: RenameAsked): boolean {
  return (
    !a.slashed &&
    a.name !== '' &&
    a.name !== '.' &&
    a.name !== '..' &&
    !a.entry.includes('/../') &&
    !a.entry.includes('/./')
  );
}

/** Optimistic single-call rename for plain link-free paths; returns false if ELINK requires full walk. */
export function tryFastRename(store: FsSync, from: RenameAsked, to: RenameAsked): boolean {
  if (!isPlainRenameAsked(from) || !isPlainRenameAsked(to)) return false;
  try {
    store.renameSync(normalizeAbsolute(from.entry), normalizeAbsolute(to.entry));
    return true;
  } catch (error) {
    if (error instanceof VfsError && error.code === 'ELINK') return false;
    throw error;
  }
}
