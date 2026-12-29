/**
 * Lockfile parsing + subgraph helpers for `installer.ts`'s ADR-0023 fast
 * path. Split out to keep `installer.ts` within the ADR-0024 line budget.
 */

import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { Vfs } from '@riftydev/vfs';
import { joinPath } from '@riftydev/vfs/internal';
import type { NpmTreeOptions } from './ideal-tree.ts';
import {
  type ShadowSubstitutionPlan,
  planShadowSubstitutionsFromLockfile,
  registryAcquisitionInstallPath,
} from './internal/shadow/planner.ts';
import type { Lockfile } from './linker.ts';
import { isInTarball, lockfilePathBareName, pinnedEntryForParent } from './lockfile-lookup.ts';
import { jsonLayout, serializeWithLayout } from './package-json.ts';

/** A lock of version 2 is one of version 3 with a section for older npms, `dependencies`: it is read
 * without, and `writeLockfileIfChanged` makes it anew. */
export async function readExistingLockfile(vfs: Vfs, cwd: string): Promise<Lockfile | null> {
  const path = joinPath(cwd, 'package-lock.json');
  if (!(await vfs.exists(path))) return null;
  const text = await vfs.readFileText(path);
  let parsed: { lockfileVersion?: unknown; packages?: unknown; dependencies?: unknown };
  try {
    parsed = JSON.parse(text);
  } catch {
    // npm install resolves afresh for JSON syntax failure (ADR-0023); I/O remains outside this catch.
    return null;
  }
  // v1 (npm 5/6) has no `packages`. Returning null would trigger a fresh resolve that overwrites the
  // user's lockfile: data loss disguised as caching. Throw so the gap is visible.
  if (parsed.lockfileVersion === 1) throw new NotImplementedError('npm-client.lockfile.v1');
  if ((parsed.lockfileVersion !== 3 && parsed.lockfileVersion !== 2) || !parsed.packages)
    return null;
  const { dependencies: _, ...rest } = parsed;
  const lock = { ...rest, lockfileVersion: 3 } as Lockfile;
  if (Object.values(lock.packages).some(isEarlierRiftys))
    throw new NotImplementedError(
      'npm-client.lockfile.earlier-rifty',
      'this package-lock.json lacks what npm records of a package: delete it and run npm install',
    );
  return lock;
}

/**
 * Rifty wrote its own lock before ADR-0665, without `peerDependenciesMeta`: npm would install every
 * optional peer. It shows by an empty map ahead of `resolved`; npm writes neither.
 */
function isEarlierRiftys(entry: Lockfile['packages'][string]): boolean {
  const { dependencies } = entry;
  if (dependencies === undefined || Object.keys(dependencies).length > 0) return false;
  const keys = Object.keys(entry);
  return keys.indexOf('dependencies') < keys.indexOf('resolved');
}

function exactBundleReachablePaths(
  lockfile: Lockfile,
  request: Record<string, string>,
  plan: ShadowSubstitutionPlan,
): ReadonlySet<string> {
  const twins = new Map(
    plan.substitutions.map((substitution) => [
      substitution.materialization.installPath,
      registryAcquisitionInstallPath(substitution),
    ]),
  );
  const reachable = new Set<string>();
  const queue = Object.keys(request).map((name) => ({ name, from: '' }));
  for (const { name, from } of queue) {
    const hit = pinnedEntryForParent(lockfile, name, from);
    if (!hit) continue;
    const path = twins.get(hit.installPath) ?? hit.installPath;
    if (reachable.has(path)) continue;
    reachable.add(path);
    for (const next of Object.keys(lockfile.packages[path]?.dependencies ?? {}))
      queue.push({ name: next, from: path });
  }
  return reachable;
}

/** The first of the lock's packages at `paths` the bundle cannot give, as a reason to decline it. */
export function missingTarball(
  lockfile: Lockfile,
  paths: Iterable<string>,
  tarballs: ReadonlyArray<{ name: string; version: string; integrity: string }>,
): string | null {
  const integrities = new Map(tarballs.map((t) => [`${t.name}@${t.version}`, t.integrity]));
  for (const path of paths) {
    const entry = lockfile.packages[path];
    if (entry === undefined || isInTarball(lockfile, path)) continue;
    const name = `${entry.name ?? lockfilePathBareName(path)}@${entry.version}`;
    if (!entry.version || !entry.resolved || !entry.integrity)
      return `bundle lockfile entry ${path} lacks replay fields (resolved/integrity)`;
    const integrity = integrities.get(name);
    if (integrity === undefined) return `bundle omits the tarball for ${name}`;
    if (integrity !== entry.integrity)
      return `bundle tarball integrity for ${name} does not match its lockfile`;
  }
  return null;
}

/**
 * Eddy-bundle completeness gate (round 6): every lockfile package REACHABLE
 * from the request must be replayable FROM THE BUNDLE — a `resolved` +
 * `integrity` on the entry, and a manifest tarball matching its
 * name@version+integrity. Without this, a divergent/buggy resolver could send
 * a covering lockfile while omitting tarballs; the client would adopt the
 * lockfile, then the replay would quietly fetch the omissions from the
 * ORDINARY registry on cache miss while still reporting (and learning)
 * `source: 'eddy'` — a provenance lie. An honest bundle can never trip this:
 * the server harvests one tarball per resolved package from the SAME install
 * that produced the lockfile (`services/eddy/resolver.ts`).
 *
 * @returns a decline reason, or `null` when the bundle is complete.
 */
export function bundleCompletenessGap(
  lockfile: Lockfile,
  request: Record<string, string>,
  tarballs: ReadonlyArray<{ name: string; version: string; integrity: string }>,
): string | null {
  let plan: ShadowSubstitutionPlan;
  try {
    plan = planShadowSubstitutionsFromLockfile(lockfile);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `bundle lockfile shadow trace/topology is invalid (${message})`;
  }
  return missingTarball(lockfile, exactBundleReachablePaths(lockfile, request, plan), tarballs);
}

/** npm lays the lock out as package.json, and one on a single line with its defaults. */
async function lockfileText(
  vfs: Vfs,
  cwd: string,
  lockfile: Lockfile,
  current: Uint8Array | null,
  options: NpmTreeOptions | undefined,
): Promise<string> {
  const path = joinPath(cwd, 'package.json');
  const manifest = (await vfs.exists(path)) ? await vfs.readFileText(path) : '';
  const { indent, newline } = jsonLayout(manifest);
  // npm keeps version 2 and makes any other a 3.
  const written = isVersion2(current)
    ? await (await import('./legacy-lockfile.ts')).asVersion2(
        { vfs, cwd, manifest, options },
        lockfile,
      )
    : lockfile;
  return serializeWithLayout(written, { indent: indent || '  ', newline: newline || '\n' });
}

function isVersion2(bytes: Uint8Array | null): boolean {
  if (bytes === null) return false;
  try {
    return JSON.parse(new TextDecoder().decode(bytes))?.lockfileVersion === 2;
  } catch {
    return false;
  }
}

/**
 * Bytes already there are not written again: their mtime stays (ADR-0023), and OPFS is spared.
 *
 * @returns whether a write happened.
 */
export async function writeLockfileIfChanged(
  vfs: Vfs,
  cwd: string,
  lockfile: Lockfile,
  /** Those the tree was made with. */
  options?: NpmTreeOptions,
): Promise<boolean> {
  const path = joinPath(cwd, 'package-lock.json');
  const current = (await vfs.exists(path)) ? await vfs.readFile(path) : null;
  const next = new TextEncoder().encode(await lockfileText(vfs, cwd, lockfile, current, options));
  if (current?.length === next.length && current.every((byte, at) => byte === next[at]))
    return false;
  await vfs.writeFile(path, next);
  return true;
}
