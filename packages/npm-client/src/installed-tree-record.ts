/**
 * npm's record of the finished tree, `node_modules/.package-lock.json`: which packages are there as
 * their install scripts left them. Absent from the first change of a tree to the end of its
 * install, so an interrupted one proves nothing. Storage writes files in no order: after a reload the
 * record may be there without what it names, so another session's needs a tree known to be whole.
 */
import type { Vfs } from '@riftydev/vfs';
import { joinPath } from '@riftydev/vfs/internal';
import { holds, treeReader } from './installed-tree-cleanup.ts';
import type { Lockfile, LockfileEntry, PackageBinClaim, PreparedInstallPackage } from './linker.ts';

const recordPath = (cwd: string) => joinPath(cwd, 'node_modules/.package-lock.json');

/** Those this session wrote, by path. */
const written = new WeakMap<Vfs, Map<string, string>>();

/** `kept`: storage has the whole tree. Null: no record, or one that proves nothing. */
export async function readTreeRecord(vfs: Vfs, cwd: string, kept: boolean): Promise<string | null> {
  const path = recordPath(cwd);
  if (!(await vfs.exists(path))) return null;
  const text = await vfs.readFileText(path);
  return kept || written.get(vfs)?.get(path) === text ? text : null;
}

export async function dropTreeRecord(vfs: Vfs, cwd: string): Promise<void> {
  const path = recordPath(cwd);
  if (await vfs.exists(path)) await vfs.rm(path);
}

export async function restoreTreeRecord(vfs: Vfs, cwd: string, text: string): Promise<void> {
  const path = recordPath(cwd);
  await vfs.writeFile(path, text);
  if (!written.has(vfs)) written.set(vfs, new Map());
  written.get(vfs)!.set(path, text);
}

/** `lockfile` is the lock of what is in `node_modules`, `installed` the paths that are there. */
export async function writeTreeRecord(
  vfs: Vfs,
  cwd: string,
  lockfile: Lockfile,
  installed: ReadonlySet<string>,
): Promise<void> {
  const { name, version, lockfileVersion, requires } = lockfile;
  const packages = Object.entries(lockfile.packages).filter(
    ([path, entry]) => installed.has(path) || (entry.inBundle && isUnder(path, installed)),
  );
  const record = {
    ...{ name, version, lockfileVersion, requires },
    packages: Object.fromEntries(packages),
  };
  await restoreTreeRecord(vfs, cwd, `${JSON.stringify(record, null, 2)}\n`);
}

function isUnder(path: string, installed: ReadonlySet<string>): boolean {
  for (let at = path; ; ) {
    const cut = at.lastIndexOf('/node_modules/');
    if (cut < 0) return false;
    at = at.slice(0, cut);
    if (installed.has(at)) return true;
  }
}

/** The packages of `incoming` the record says are finished and disk still holds, not through a link;
 * `anew`: npm replaces them all the same, for a command that is gone (`binsExist`). */
export async function finishedPackages(
  vfs: Vfs,
  cwd: string,
  record: string | null,
  incoming: readonly PreparedInstallPackage[],
  lockfile: Lockfile,
  bins: readonly PackageBinClaim[],
): Promise<{ readonly finished: ReadonlySet<string>; readonly anew: ReadonlySet<string> }> {
  const finished = new Set<string>();
  const anew = new Set<string>();
  if (record === null) return { finished, anew };
  const recorded = recordedPackages(record);
  const { locate } = treeReader(vfs, cwd);
  const without = new Set<string>();
  for (const { nodeModulesDir, command, owner, target } of bins)
    for (const path of [`.bin/${command}`, `${owner}/${target}`])
      if (!(await vfs.exists(joinPath(cwd, nodeModulesDir, path))))
        without.add(`${nodeModulesDir}/${owner}`);
  for (const { relativePath, package: pkg } of incoming) {
    const before = recorded[relativePath];
    const next = lockfile.packages[relativePath];
    if (!before || !next) continue;
    if (before.version !== next.version) continue;
    if (before.name !== next.name || before.integrity !== next.integrity) continue;
    if (!(await holds(vfs, joinPath(cwd, relativePath), pkg.files))) continue;
    if ((await locate(relativePath))?.link) continue;
    (without.has(relativePath) ? anew : finished).add(relativePath);
  }
  return { finished, anew };
}

function recordedPackages(text: string): Readonly<Record<string, LockfileEntry>> {
  try {
    return (JSON.parse(text) as Partial<Lockfile> | null)?.packages ?? {};
  } catch {
    return {};
  }
}
