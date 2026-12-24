/** npm's marks of a lock's packages (`dev`, `optional`, `peer`), told from its edges: rifty's lock does not record them. */
import { pinnedEntryForParent } from './installer-lockfile-reader.ts';
import type { Lockfile } from './linker.ts';

type EdgeKind = 'dev' | 'optional' | 'peer';

/** Paths the lock's own edges reach from the project, as npm walks them, but for the edges
 * `skips` names. Bundled copies are reached with their owner. */
function reachableLockfilePaths(
  lockfile: Lockfile,
  skips: (kinds: readonly EdgeKind[], parentPath: string, range: string, hit: string) => boolean,
): ReadonlySet<string> {
  const reached = new Set(['']);
  for (const parentPath of reached) {
    const entry = lockfile.packages[parentPath];
    if (entry === undefined) continue;
    const edges = new Map<string, readonly [string, readonly EdgeKind[]]>();
    const add = (map: Readonly<Record<string, string>> | undefined, ...kinds: EdgeKind[]) => {
      for (const [name, range] of Object.entries(map ?? {})) edges.set(name, [range, kinds]);
    };
    // npm's order: the last map to name a package wins.
    add(entry.peerDependencies, 'peer');
    for (const [name, meta] of Object.entries(entry.peerDependenciesMeta ?? {}))
      if (meta?.optional && edges.has(name))
        edges.set(name, [edges.get(name)![0], ['peer', 'optional']]);
    add(entry.dependencies);
    add(entry.optionalDependencies, 'optional');
    add(entry.devDependencies, 'dev');
    for (const [name, [range, kinds]] of edges) {
      const hit = pinnedEntryForParent(lockfile, name, parentPath)?.installPath;
      if (hit !== undefined && !skips(kinds, parentPath, range, hit)) reached.add(hit);
    }
  }
  return reached;
}

type LockfileMarks = Partial<Record<'dev' | 'optional' | 'devOptional' | 'peer', true | undefined>>;

/** npm's marks of an entry: by which kinds of edges alone the project needs it. */
export function lockfileMarks(lockfile: Lockfile): (path: string) => LockfileMarks {
  const without = (...skipped: EdgeKind[]) =>
    reachableLockfilePaths(lockfile, (kinds) => kinds.some((kind) => skipped.includes(kind)));
  const [notDev, notOptional, notPeer] = [without('dev'), without('optional'), without('peer')];
  const [production, reached] = [without('dev', 'optional'), without()];
  return (path) => {
    if (!reached.has(path)) return {};
    const [dev, optional] = [!notDev.has(path), !notOptional.has(path)];
    return {
      dev: dev || undefined,
      optional: optional || undefined,
      devOptional: (!dev && !optional && !production.has(path)) || undefined,
      peer: !notPeer.has(path) || undefined,
    };
  };
}

/** What goes with an optional package that failed (npm's `optionalSet`): the packages that require
 * it, up to the optional edges, and those only they need. */
export function optionalSetOf(lockfile: Lockfile, failed: string): ReadonlySet<string> {
  const required: (readonly [parent: string, hit: string])[] = [];
  const before = reachableLockfilePaths(lockfile, (kinds, parent, _range, hit) => {
    if (!kinds.includes('optional')) required.push([parent, hit]);
    return false;
  });
  const gone = new Set([failed]);
  for (const path of gone)
    for (const [parent, hit] of required) if (hit === path && parent !== '') gone.add(parent);
  const after = reachableLockfilePaths(lockfile, (_kinds, _parent, _range, hit) => gone.has(hit));
  for (const path of before) if (!after.has(path)) gone.add(path);
  return gone;
}
