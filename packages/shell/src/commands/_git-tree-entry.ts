/** A tree entry as git holds it, for `git revert` to compare and restore by (ADR-0596). */
import type { makeGit } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';

type Git = ReturnType<typeof makeGit>;
export interface TreeEntry {
  readonly bytes: Uint8Array;
  readonly mode: string;
}

/** `filepath` in the tree `treeOid` as git holds it — bytes and mode (a link: its target) — or null. */
export async function entryAt(
  g: Git,
  treeOid: string,
  filepath: string,
): Promise<TreeEntry | null> {
  const names = filepath.split('/');
  let oid = treeOid;
  for (let i = 0; i < names.length; i++) {
    const tree = await g.show(oid);
    if (tree.type !== 'tree') return null;
    const entry = tree.entries.find((e) => e.path === names[i]);
    if (entry === undefined) return null;
    if (i < names.length - 1) {
      oid = entry.oid;
      continue;
    }
    const blob = await g.show(entry.oid);
    if (blob.type !== 'blob') throw new NotImplementedError('git.revert.non-blob');
    return { bytes: blob.content, mode: entry.mode };
  }
  return null;
}

/**
 * The commit of tree `after` adds, moves or removes a submodule. One a file takes the place of does
 * not count: a restore of that file brings it back.
 */
export async function changesSubmodule(
  g: Git,
  before: string | undefined,
  after: string | undefined,
): Promise<boolean> {
  const entriesOf = async (oid: string | undefined) => {
    const tree = oid === undefined ? undefined : await g.show(oid);
    return new Map(tree?.type === 'tree' ? tree.entries.map((e) => [e.path, e]) : []);
  };
  const [old, now] = [await entriesOf(before), await entriesOf(after)];
  for (const name of new Set([...old.keys(), ...now.keys()])) {
    const [a, b] = [old.get(name), now.get(name)];
    if (a?.oid === b?.oid) continue;
    if (b?.type === 'commit' || (a?.type === 'commit' && b?.type !== 'blob')) return true;
    const [from, to] = [a, b].map((e) => (e?.type === 'tree' ? e.oid : undefined));
    if ((from ?? to) && (await changesSubmodule(g, from, to))) return true;
  }
  return false;
}

export const sameEntry = (a: TreeEntry | null, b: TreeEntry | null): boolean =>
  a === null || b === null ? a === b : a.mode === b.mode && bytesEqual(a.bytes, b.bytes);

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}
