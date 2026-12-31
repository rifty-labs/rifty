/**
 * npm's record of the finished tree, `node_modules/.package-lock.json`: which packages are there as
 * their install scripts left them. Absent from the first change of a tree to the end of its
 * install, so an interrupted one proves nothing. Storage writes files in no order: after a reload the
 * record may be there without what it names, so another session's needs a tree known to be whole.
 * `rifty`, a field npm's has not: what stands in for which package. After `npm ci` package-lock.json
 * may say it of another host, or not at all.
 */
import type { Vfs } from '@riftydev/vfs';
import { joinPath } from '@riftydev/vfs/internal';
import { holds, identity, treeReader } from './installed-tree-cleanup.ts';
import type { Lockfile, LockfileEntry, PackageBinClaim, PreparedInstallPackage } from './linker.ts';
import type { TreeRemover } from './tree-remover.ts';

const recordPath = (cwd: string) => joinPath(cwd, 'node_modules/.package-lock.json');

/** Those this session wrote, by path. */
const written = new WeakMap<Vfs, Map<string, string>>();

export async function readTreeRecord(vfs: Vfs, cwd: string): Promise<string | null> {
  const path = recordPath(cwd);
  return (await vfs.exists(path)) ? await vfs.readFileText(path) : null;
}

/** Whether what a record names is there. `kept`: storage has the whole tree. */
export function isProof(vfs: Vfs, cwd: string, record: string | null, kept: boolean): boolean {
  return record !== null && (kept || written.get(vfs)?.get(recordPath(cwd)) === record);
}

export async function dropTreeRecord(vfs: Vfs, cwd: string, remover: TreeRemover): Promise<void> {
  if (await remover.isModulesLink()) return; // goes itself
  if (await vfs.exists(recordPath(cwd)))
    await remover.removeFile('node_modules/.package-lock.json');
}

export async function restoreTreeRecord(vfs: Vfs, cwd: string, text: string): Promise<void> {
  const path = recordPath(cwd);
  await vfs.writeFile(path, text);
  if (!written.has(vfs)) written.set(vfs, new Map());
  written.get(vfs)!.set(path, text);
}

/** What a lock says of the packages at these paths and of what is bundled in them. */
export function installedEntries(
  { packages }: Lockfile,
  installed: ReadonlySet<string>,
): Lockfile['packages'] {
  return Object.fromEntries(
    Object.entries(packages).filter(
      ([path, entry]) => installed.has(path) || (entry.inBundle && isUnder(path, installed)),
    ),
  );
}

/** `lockfile` is the lock of what is in `node_modules`, `installed` the paths that are there. */
export async function writeTreeRecord(
  vfs: Vfs,
  cwd: string,
  lockfile: Lockfile,
  installed: ReadonlySet<string>,
  absentBuilds: readonly string[] = [],
): Promise<void> {
  const { name, version, requires, rifty } = lockfile;
  const trace = rifty?.shadowSubstitutions;
  const applied = trace?.applied.filter((fact) => installed.has(fact.materialization.installPath));
  const record = {
    ...{ name, version, lockfileVersion: 3, requires },
    packages: installedEntries(lockfile, installed),
    ...((applied?.length || absentBuilds.length > 0) && {
      rifty: {
        ...(applied?.length && { shadowSubstitutions: { ...trace, applied } }),
        ...(absentBuilds.length > 0 && { absentBuilds }),
      },
    }),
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

/** The packages of `incoming` a proven record says are finished and disk still holds, not through a
 * link; `anew`: npm replaces them all the same, for a command that is gone (`binsExist`) or because the
 * record, proven or not, names other bits than the lock. */
export async function finishedPackages(
  vfs: Vfs,
  cwd: string,
  record: string | null,
  isProven: boolean,
  incoming: readonly PreparedInstallPackage[],
  lockfile: Lockfile,
  bins: readonly PackageBinClaim[],
): Promise<{ readonly finished: ReadonlySet<string>; readonly anew: ReadonlySet<string> }> {
  const finished = new Set<string>();
  const anew = new Set<string>();
  const recorded = recordedPackages(record);
  const { locate } = treeReader(vfs, cwd);
  const without = new Set<string>();
  for (const { nodeModulesDir, command, owner, target } of bins) {
    const dir = joinPath(cwd, nodeModulesDir);
    const bin = `${nodeModulesDir}/.bin/${command}`;
    const found = await locate(bin).catch(() => undefined); // no project yet
    const files = [joinPath(dir, owner, target)];
    // The link by its text: a raw store refuses exists() on one.
    if (found?.at === bin && found.link) {
      const to = await vfs.readlink(joinPath(cwd, bin));
      files.push(to.startsWith('/') ? to : joinPath(dir, '.bin', to));
    }
    const there = await Promise.all(files.map((path) => vfs.exists(path)));
    if (found?.at !== bin || there.includes(false)) without.add(`${nodeModulesDir}/${owner}`);
  }
  for (const { relativePath, package: pkg } of incoming) {
    const before = recorded[relativePath];
    const next = lockfile.packages[relativePath];
    if (!next) continue;
    const isOther = !!before?.integrity && !!next.integrity && before.integrity !== next.integrity;
    const isSame =
      before?.version === next.version &&
      before.name === next.name &&
      before.integrity === next.integrity;
    // Without proof the disk is the rest (`lacking`).
    if (!isOther && !(isProven ? isSame : without.has(relativePath))) continue;
    const manifest = pkg.files['package.json'];
    const wanted = manifest && identity(new TextDecoder().decode(manifest));
    if (!(await holds(vfs, joinPath(cwd, relativePath), wanted))) continue;
    if ((await locate(relativePath))?.link) continue;
    (isOther || without.has(relativePath) ? anew : finished).add(relativePath);
  }
  return { finished, anew };
}

function recordedPackages(text: string | null): Readonly<Record<string, LockfileEntry>> {
  return parseTreeRecord(text)?.packages ?? {};
}

/** `writeTreeRecord`'s: an install need not ask npm again for what it does not have. */
export function absentBuildsOf(record: Partial<Lockfile> | null): ReadonlySet<string> {
  const { absentBuilds } = (record?.rifty ?? {}) as { readonly absentBuilds?: unknown };
  return new Set(Array.isArray(absentBuilds) ? absentBuilds : []);
}

/** Damaged JSON is no record. */
export function parseTreeRecord(text: string | null): Partial<Lockfile> | null {
  try {
    return text === null ? null : JSON.parse(text);
  } catch {
    return null;
  }
}
