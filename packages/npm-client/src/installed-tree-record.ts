/**
 * npm's record of the finished tree, `node_modules/.package-lock.json`: which packages are there as
 * their install scripts left them. Absent from the first change of a tree to the end of its
 * install, so an interrupted one proves nothing. `rifty`, a field npm's has not: what stands in for
 * which package. After `npm ci` package-lock.json may say it of another host, or not at all.
 */
import type { Vfs } from '@riftydev/vfs';
import { joinPath } from '@riftydev/vfs/internal';
import { holds, identity } from './installed-tree-cleanup.ts';
import type { Lockfile, LockfileEntry, PreparedInstallPackage } from './linker.ts';

const recordPath = (cwd: string) => joinPath(cwd, 'node_modules/.package-lock.json');

export async function readTreeRecord(vfs: Vfs, cwd: string): Promise<string | null> {
  const path = recordPath(cwd);
  return (await vfs.exists(path)) ? await vfs.readFileText(path) : null;
}

export async function dropTreeRecord(vfs: Vfs, cwd: string): Promise<void> {
  await vfs.rm(recordPath(cwd), { force: true });
}

export async function restoreTreeRecord(vfs: Vfs, cwd: string, text: string): Promise<void> {
  await vfs.writeFile(recordPath(cwd), text);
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
): Promise<void> {
  const { name, version, lockfileVersion, requires, rifty } = lockfile;
  const trace = rifty?.shadowSubstitutions;
  const applied = trace?.applied.filter((fact) => installed.has(fact.materialization.installPath));
  const record = {
    ...{ name, version, lockfileVersion, requires },
    packages: installedEntries(lockfile, installed),
    ...(applied?.length && { rifty: { shadowSubstitutions: { ...trace, applied } } }),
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

/** The packages of `incoming` the record says are finished, and disk still holds. */
export async function finishedPackages(
  vfs: Vfs,
  cwd: string,
  record: string | null,
  incoming: readonly PreparedInstallPackage[],
  lockfile: Lockfile,
): Promise<ReadonlySet<string>> {
  const finished = new Set<string>();
  const recorded = recordedPackages(record);
  for (const { relativePath, package: pkg } of incoming) {
    const before = recorded[relativePath];
    const next = lockfile.packages[relativePath];
    if (!before || !next || before.version !== next.version) continue;
    if (before.name !== next.name || before.integrity !== next.integrity) continue;
    const manifest = pkg.files['package.json'];
    const wanted = manifest && identity(new TextDecoder().decode(manifest));
    if (await holds(vfs, joinPath(cwd, relativePath), wanted)) finished.add(relativePath);
  }
  return finished;
}

function recordedPackages(text: string | null): Readonly<Record<string, LockfileEntry>> {
  if (text === null) return {};
  try {
    return (JSON.parse(text) as Partial<Lockfile> | null)?.packages ?? {};
  } catch {
    return {};
  }
}
