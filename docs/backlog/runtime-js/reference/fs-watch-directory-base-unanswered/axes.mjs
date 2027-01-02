// The table's axes, shared by node.mjs (Node) and rifty.ts (rifty).
// Layout under the root R: R/w (watched dir) with R/w/old ('1') and R/w/sub/old ('1'); R/out (outside) with R/out/o ('oooo').
export const TARGETS = ['dir', 'dir-recursive', 'file', 'missing'];
export const APIS = ['watch', 'watchFile', 'promises.watch'];
// reg: every read of the registration call unanswered; reg-first: only the registration's first read
// of the base (dir: first readdir after the answered stat; file/missing: the target stat itself);
// poll1: every read of the first poll (45..110 ms) unanswered; never.
// reg-call1: only the registration's very first call, any method (the browser probe's 45 s block: one wait runs out).
export const UNANSWERED = ['reg', 'reg-call1', 'reg-first', 'poll1', 'never'];
export const EDITS = [
  'create',
  'delete',
  'rename-in',
  'rename-out',
  'modify',
  'delete-recreate',
  'delete-wait-recreate',
];
export const RECREATE_AFTER = 250;
export const WHEN = { before: 40, after: 250 };
export const INTERVAL = 100;
export const OBSERVE_MS = 600;

/** Watched path and the edited entry (both relative to R), or null: edit not applicable. */
export function plan(target, edit) {
  const dirBase = target === 'dir-recursive' ? 'w/sub' : 'w';
  if (target === 'dir' || target === 'dir-recursive') {
    const p = `${dirBase}/${edit === 'create' || edit === 'rename-in' ? 'new' : 'old'}`;
    return { watched: 'w', entry: p };
  }
  if (target === 'file') return edit === 'create' ? null : { watched: 'w/old', entry: 'w/old' };
  // missing
  return edit === 'create' || edit === 'rename-in'
    ? { watched: 'w/missing', entry: 'w/missing' }
    : null;
}

/** Applies the edit with fs-like ops: { write(p, s), unlink(p), rename(a, b) } on R-relative paths. */
export async function applyEdit(ops, edit, entry, sleep) {
  switch (edit) {
    case 'delete-wait-recreate':
      ops.unlink(entry);
      await sleep(RECREATE_AFTER);
      return ops.write(entry, '333');
    case 'create':
      return ops.write(entry, '333');
    case 'delete':
      return ops.unlink(entry);
    case 'rename-in':
      return ops.rename('out/o', entry);
    case 'rename-out':
      return ops.rename(entry, 'out/o2');
    case 'modify':
      return ops.write(entry, '22');
    case 'delete-recreate':
      ops.unlink(entry);
      return ops.write(entry, '333');
  }
}

/** watchFile stats as text: D directory, x missing, else the size. */
export const fmt = (s) => (s.isDirectory() ? 'D' : s.isFile() ? String(s.size) : 'x');

export function* rows() {
  for (const target of TARGETS)
    for (const api of APIS)
      for (const edit of EDITS)
        for (const when of Object.keys(WHEN)) {
          const p = plan(target, edit);
          if (p) yield { target, api, edit, when, ...p };
        }
}
export const key = (r) => `${r.target}|${r.api}|${r.edit}|${r.when}`;
