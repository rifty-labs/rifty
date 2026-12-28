/**
 * Fault classes: torn-state × quota-perm-fail × concurrent-same-key (docs/process/rules/fault-classes.md)
 * at the install record a program removes. The store's persistence is the OS boundary: its flush report
 * and the moment its fence settles are supplied; the owner, the authorities and the FIFO run as shipped.
 */
import type { FsSync, PersistFailureReport, VfsMutationIntent } from '@riftydev/vfs';
import { guardVfsMutations } from '@riftydev/vfs';
import { createMemoryFs } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { installArtifactIdentity } from '../glue/install-artifact-identity.ts';
import {
  type InstallStampAuthority,
  createInstallStampAuthority,
} from '../glue/install-stamp-authority.ts';
import { installStampPath } from '../glue/install-stamp.ts';
import { createPackageMutationExecutor } from '../glue/package-mutation-executor.ts';
import { createInstallClaimFs } from './install-claim-fs.ts';
import { createOwnerVfsAuthorityComposition } from './owner-vfs-authority.ts';
import {
  type PackageAcquisitionAdapter,
  type PackageAcquisitionProject,
  createPackageAcquisitionAuthority,
} from './package-acquisition-authority.ts';

const ROOT = '/workspace';
const RECORD = installStampPath(ROOT);
const PACKAGE_JSON = '{"name":"app","dependencies":{"pkg":"1.0.0"}}\n';
const enc = new TextEncoder();
const PROJECT: PackageAcquisitionProject = {
  projectId: 'app',
  root: ROOT,
  slug: 'app',
  identity: installArtifactIdentity,
};

function tree(fs: FsSync) {
  fs.mkdirSync(`${ROOT}/node_modules/pkg`, { recursive: true });
  fs.writeFileSync(`${ROOT}/package.json`, enc.encode(PACKAGE_JSON));
  fs.writeFileSync(`${ROOT}/node_modules/pkg/index.js`, enc.encode('code'));
}

async function trust(fs: FsSync, stamps: InstallStampAuthority) {
  tree(fs);
  const claim = await stamps.demote(PROJECT);
  const promoted = await stamps.promote(
    { ...PROJECT, packageJsonText: PACKAGE_JSON },
    { epoch: claim.epoch, packages: 1 },
  );
  if (promoted.status !== 'trusted') throw new Error(`setup: ${JSON.stringify(promoted)}`);
}

const status = (stamps: InstallStampAuthority) =>
  stamps.check({ root: ROOT, slug: PROJECT.slug }).then((check) => check.status);

/** The store's fence: settles when `release` is called, once armed. */
function gatedFence() {
  let armed = false;
  let reached!: () => void;
  let release!: () => void;
  const atFence = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    arm: () => {
      armed = true;
    },
    fence: async () => {
      if (!armed) return;
      armed = false;
      reached();
      await released;
    },
    atFence,
    release,
  };
}

function coi(
  options: {
    flush?: () => Promise<PersistFailureReport>;
    fence?: () => Promise<void>;
    adapter?: Partial<PackageAcquisitionAdapter>;
  } = {},
) {
  const { vfs, fsSync } = createMemoryFs();
  if (options.fence) Object.assign(fsSync, { fence: options.fence });
  const { authority: owner, installStampClaims } = createOwnerVfsAuthorityComposition(fsSync, {
    ownerEpoch: 'owner',
    initialRoots: ['/'],
  });
  const stamps = createInstallStampAuthority({ vfs, fsSync: owner, claimIo: installStampClaims });
  const packages = createPackageAcquisitionAuthority({
    stamps,
    ...(options.flush ? { stampTransition: { flush: options.flush } } : {}),
    adapter: {
      readPackageLock: async () => ({ lockfileVersion: 3, packages: {} }),
      planSnapshotRestore: async () => ({ status: 'rejected', reason: 'unused' }),
      install: async () => {
        throw new Error('unused install');
      },
      reset: async () => {},
      switchProject: async () => {},
      ...options.adapter,
    },
  });
  const mutations = createPackageMutationExecutor({
    packages,
    fs: owner,
    assertPortablePaths: (paths) => owner.assertPortablePaths(paths),
    activeProject: () => PROJECT,
  });
  const program = <T>(intents: readonly VfsMutationIntent[], apply: () => T) =>
    new Promise<T>((resolve) =>
      resolve(
        guardVfsMutations((batch, run) => mutations.guardedMutationNow(batch, run), intents, apply),
      ),
    );
  const unlink = () => program([{ kind: 'rm', path: RECORD }], () => owner.rmSync(RECORD, {}));
  return { vfs, owner, stamps, packages, unlink };
}

describe('COI: the revocation of a removed record', () => {
  it('[quota-perm-fail] not durable: the removal does not apply and the claim stays trusted', async () => {
    let failing = false;
    const { owner, stamps, unlink } = coi({
      flush: async () =>
        failing
          ? { failures: [{ path: RECORD, op: 'rm', message: 'quota' }], total: 1 }
          : { failures: [], total: 0 },
    });
    await trust(owner, stamps);
    const before = owner.readFileBytesSync(RECORD);
    failing = true;
    await expect(unlink()).rejects.toMatchObject({ code: 'INSTALL_STAMP_REVOKE_UNPROVEN' });
    expect(owner.readFileBytesSync(RECORD)).toEqual(before);
    await expect(status(stamps)).resolves.toBe('trusted');
  });

  it('[torn-state] a reload once the revocation is durable, before the removal applies, trusts nothing', async () => {
    const seen: string[] = [];
    let reloaded: () => Promise<string> = async () => 'not reached';
    const { vfs, owner, stamps, unlink } = coi({
      flush: async () => {
        // What a new session reads from the store at that moment.
        reloaded = () =>
          createInstallStampAuthority({ vfs, fsSync: owner })
            .check({ root: ROOT, slug: PROJECT.slug })
            .then((check) => check.status);
        seen.push(await reloaded());
        return { failures: [], total: 0 };
      },
    });
    await trust(owner, stamps);
    seen.length = 0;
    await unlink();
    // The record stays in place, untrusted, until the removal takes it.
    expect(seen).toEqual(['pending']);
    await expect(reloaded()).resolves.toBe('absent');
  });

  it('[concurrent-same-key] an install holding the FIFO slot: the removal waits, then revokes what it promoted', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const installing = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const { owner, stamps, packages, unlink } = coi({
      adapter: {
        install: async () => {
          entered();
          await held;
          return {
            result: {
              packages: [{ name: 'pkg', version: '1.0.0', dependencies: {}, files: {} }],
              lockfile: {
                name: 'app',
                version: '0.0.0',
                lockfileVersion: 3,
                requires: true,
                packages: {},
              },
              conflicts: [],
              provenance: {
                resolution: 'metadata',
                packages: [{ name: 'pkg', version: '1.0.0', transport: 'registry' }],
              },
            },
            shadowPlan: (
              await import('@riftydev/npm-client/internal')
            ).planShadowSubstitutionsFromLockfile({
              lockfileVersion: 3,
              packages: {},
            }),
            packageJsonText: PACKAGE_JSON,
          } as never;
        },
      },
    });
    await trust(owner, stamps);
    const install = packages.dispatch({ type: 'terminal-install', project: PROJECT, argv: [] });
    await installing;
    let removed = false;
    const removal = unlink().then(() => {
      removed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(removed).toBe(false);
    release();
    await install;
    await removal;
    await packages.quiesce();
    expect(owner.existsSync(RECORD)).toBe(false);
    await expect(status(stamps)).resolves.toBe('absent');
  });

  it('[concurrent-same-key] a promoter past its claim probe: the removal waits for its marker, then revokes it', async () => {
    const gate = gatedFence();
    const { owner, stamps, unlink } = coi({ fence: gate.fence });
    tree(owner);
    const claim = await stamps.demote(PROJECT);
    gate.arm();
    const promotion = stamps.promote(
      { ...PROJECT, packageJsonText: PACKAGE_JSON },
      { epoch: claim.epoch, packages: 1 },
    );
    await gate.atFence;
    const removal = unlink();
    gate.release();
    await promotion;
    await removal;
    expect(owner.existsSync(RECORD)).toBe(false);
    await expect(status(stamps)).resolves.toBe('absent');
  });
});

function noCoi(fence?: () => Promise<void>) {
  const { vfs, fsSync: memory } = createMemoryFs();
  if (fence) Object.assign(memory, { fence });
  const { fs, claims } = createInstallClaimFs(memory);
  const stamps = createInstallStampAuthority({
    runtimeTier: 'no-coi',
    vfs,
    fsSync: fs,
    claimIo: claims,
  });
  return { fs, stamps };
}

describe('no-COI: the revocation of a removed record', () => {
  it.each([
    ['the record', (fs: FsSync) => fs.rmSync(RECORD, {})],
    // As on main before this change: an ancestor's removal revoked through the claim alone.
    ['node_modules', (fs: FsSync) => fs.rmSync(`${ROOT}/node_modules`, { recursive: true })],
  ] as const)(
    '[concurrent-same-key] a promoter past its claim probe: removing %s leaves no trusted marker',
    async (_name, remove) => {
      const gate = gatedFence();
      const { fs, stamps } = noCoi(gate.fence);
      tree(fs);
      const claim = await stamps.demote(PROJECT);
      gate.arm();
      const promotion = stamps.promote(
        { ...PROJECT, packageJsonText: PACKAGE_JSON },
        { epoch: claim.epoch, packages: 1 },
      );
      await gate.atFence;
      remove(fs);
      expect(fs.existsSync(RECORD)).toBe(false);
      gate.release();
      await promotion;
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(fs.existsSync(RECORD)).toBe(false);
      await expect(status(stamps)).resolves.not.toBe('trusted');
    },
  );
});
