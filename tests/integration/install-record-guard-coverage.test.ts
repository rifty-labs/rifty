/**
 * Sentinel of `tests/browser-unit/fixtures/tree-calls.ts` (E80): what the fs does with a directory is
 * known per intent kind and per guarded call, and the tree calls cover each. An intent kind the type
 * gains, or an `fs` call the guard starts to intercept (either host), reds here until the calls
 * cover it, so that knowledge of errno cannot fall behind unseen.
 */
import { readFileSync } from 'node:fs';
import type { FsSync } from '@riftydev/vfs';
import { createMemoryFs } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { createInstallStampAuthority } from '../../packages/workbench/src/glue/install-stamp-authority.ts';
import { installStampPath } from '../../packages/workbench/src/glue/install-stamp.ts';
import { createInstallClaimFs } from '../../packages/workbench/src/workers/install-claim-fs.ts';
import { createOwnerVfsAuthorityComposition } from '../../packages/workbench/src/workers/owner-vfs-authority.ts';
import { FS_OPS, GUARD_COVERAGE, SHELL_OPS } from '../browser-unit/fixtures/tree-calls.ts';

const ROOT = '/workspace';
const RECORD = installStampPath(ROOT);
const PACKAGE_JSON = '{"name":"app"}\n';
const ops = [...FS_OPS, ...SHELL_OPS].map(([name]) => name);

/** The kinds of `VfsMutationIntent`, read off its declaration. */
function intentKinds(): string[] {
  const source = readFileSync(
    new URL('../../packages/vfs/src/mutation-intent.ts', import.meta.url),
    'utf8',
  );
  const type = source.slice(
    source.indexOf('export type VfsMutationIntent'),
    source.indexOf('export type VfsPathPreflight'),
  );
  return [...type.matchAll(/kind: ([^;]+);/g)].flatMap((m) =>
    [...(m[1] ?? '').matchAll(/'([a-z-]+)'/g)].map((k) => k[1] ?? ''),
  );
}

/** An installed tree with a trusted claim, over `fs`. */
async function installed(fs: FsSync, stamps: ReturnType<typeof createInstallStampAuthority>) {
  fs.mkdirSync(`${ROOT}/node_modules/pkg`, { recursive: true });
  fs.writeFileSync(`${ROOT}/package.json`, new TextEncoder().encode(PACKAGE_JSON));
  const project = { projectId: ROOT, root: ROOT, slug: ROOT, identity: 'sha256:'.padEnd(71, '0') };
  const claim = await stamps.demote(project);
  await stamps.promote(
    { ...project, packageJsonText: PACKAGE_JSON },
    { epoch: claim.epoch, packages: 1 },
  );
}

/** The `FsSync` calls that meet the guard at the record: refused as reserved, or revoking it. */
async function guardedCalls(
  make: () => Promise<FsSync>,
  names: readonly string[],
): Promise<string[]> {
  const args: Record<string, (p: string) => unknown[]> = {
    writeFileSync: (p) => [p, new Uint8Array([1])],
    writeFileRangeSync: (p) => [p, new Uint8Array([1]), 0],
    mkdirSync: (p) => [p, {}],
    rmSync: (p) => [p, {}],
    renameSync: (p) => ['/elsewhere', p],
    copyFileSync: (p) => ['/elsewhere', p],
    cpSync: (p) => ['/elsewhere', p, {}],
    symlinkSync: (p) => ['x', p],
    utimes: (p) => [p, 1, 1],
    lutimesSync: (p) => [p, 1, 1],
    chmodSync: (p) => [p, 0o644],
    openFileSync: (p) => [p],
  };
  const met: string[] = [];
  for (const name of names) {
    const fs = await make();
    fs.writeFileSync('/elsewhere', new Uint8Array([2]));
    const before = fs.readFileBytesSync(RECORD);
    let reserved = false;
    try {
      const call = (fs as unknown as Record<string, (...a: unknown[]) => unknown>)[name];
      const result = call?.apply(fs, (args[name] ?? ((p: string) => [p]))(RECORD));
      // A file opened on it: its write meets the guard.
      if (name === 'openFileSync')
        (result as { writeRangeSync(d: Uint8Array, o: number): number }).writeRangeSync(
          new Uint8Array([1]),
          0,
        );
    } catch (error) {
      reserved = /reserved install-stamp/.test(String((error as Error).message));
    }
    const after = fs.existsSync(RECORD) ? fs.readFileBytesSync(RECORD) : null;
    if (reserved || after === null || after.join() !== before.join()) met.push(name);
  }
  return met.sort();
}

describe('tree calls cover what the install-record guard intercepts', () => {
  it('every intent kind, no more', () => {
    expect(new Set(intentKinds())).toEqual(new Set(Object.keys(GUARD_COVERAGE.kinds)));
    for (const [kind, covered] of Object.entries(GUARD_COVERAGE.kinds))
      for (const op of covered) expect(ops, `${kind} → ${op}`).toContain(op);
  });

  it('every fs call the guard meets, both hosts', async () => {
    const noCoiFs = async () => {
      const { vfs, fsSync } = createMemoryFs();
      const { fs, claims } = createInstallClaimFs(fsSync);
      await installed(
        fs,
        createInstallStampAuthority({ runtimeTier: 'no-coi', vfs, fsSync: fs, claimIo: claims }),
      );
      return fs;
    };
    // The `FsSync` calls, as the no-COI guard's object lists them.
    const names = Object.keys(await noCoiFs()).filter((n) => /Sync$|^utimes$/.test(n));
    const noCoi = await guardedCalls(noCoiFs, names);
    const coi = await guardedCalls(async () => {
      const { vfs, fsSync } = createMemoryFs();
      const { authority, installStampClaims } = createOwnerVfsAuthorityComposition(fsSync, {
        ownerEpoch: 'o',
        initialRoots: ['/'],
      });
      await installed(
        authority,
        createInstallStampAuthority({ vfs, fsSync: authority, claimIo: installStampClaims }),
      );
      return authority as unknown as FsSync;
    }, names);
    expect({ noCoi, coi }).toEqual({
      noCoi: Object.keys(GUARD_COVERAGE.methods).sort(),
      coi: Object.keys(GUARD_COVERAGE.methods).sort(),
    });
    for (const [method, covered] of Object.entries(GUARD_COVERAGE.methods))
      for (const op of covered) expect(ops, `${method} → ${op}`).toContain(op);
  });
});
