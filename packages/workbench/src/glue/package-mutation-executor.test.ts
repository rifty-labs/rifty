import { Shell } from '@riftydev/shell';
import type { VfsMutationIntent } from '@riftydev/vfs';
import { createMemoryFs, linkView, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { describe, expect, it, vi } from 'vitest';
import { createGuestLayout } from '../workers/guest-layout.ts';
import { ownerLinkRealm } from '../workers/owner-link-realm.ts';
import { followingOwnerAuthority } from '../workers/owner-vfs-authority-view.ts';
import {
  createOwnerVfsAuthority,
  createOwnerVfsAuthorityComposition,
} from '../workers/owner-vfs-authority.ts';
import {
  type PackageAcquisitionProject,
  createPackageAcquisitionAuthority,
} from '../workers/package-acquisition-authority.ts';
import { createProjectTerminalNamespace } from '../workers/project-terminal-namespace.ts';
import { installArtifactIdentity } from './install-artifact-identity.ts';
import { createInstallStampAuthority } from './install-stamp-authority.ts';
import { createInstallStamp, installStampPath } from './install-stamp.ts';
import { VfsVersionConflictError } from './owner-vfs-protocol.ts';
import {
  type PackageMutationImpact,
  applyPackageAwareHostCommit,
  assertPortableVfsMutationIntents,
  classifyHostCommitPackageImpact,
  classifyVfsMutationIntentsPackageImpact,
  createPackageMutationExecutor,
  discoverPackageAcquisitionGuardTransitions,
  discoverPackageMutationTransitions,
  packageMutationTransitionsForProjects,
} from './package-mutation-executor.ts';
import { SyncMirrorVfs } from './sync-mirror-vfs.ts';

const ROOT = '/workspace';
const PACKAGE_JSON = '{"name":"app","dependencies":{"vite":"^5.4.0"}}\n';
const enc = new TextEncoder();
const dec = new TextDecoder();
const PROJECT: PackageAcquisitionProject = {
  projectId: 'app',
  root: ROOT,
  slug: 'app',
  identity: installArtifactIdentity,
};

interface IntentClassifierCase {
  readonly name: string;
  readonly intent: VfsMutationIntent;
  readonly expected: PackageMutationImpact;
}

const INTENT_CLASSIFIER_CASES: readonly IntentClassifierCase[] = [
  ...(['write', 'replace', 'mkdir', 'rm', 'utimes'] as const).flatMap(
    (kind) =>
      [
        {
          name: `${kind}: exact manifest`,
          intent: { kind, path: `${ROOT}/package.json` },
          expected: 'manifest',
        },
        {
          // ADR-0307: extraneous writes inside the tree never invalidate.
          name: `${kind}: node_modules child`,
          intent: { kind, path: `${ROOT}/node_modules/pkg/index.js` },
          expected: 'none',
        },
        {
          name: `${kind}: the tree itself`,
          intent: { kind, path: `${ROOT}/node_modules` },
          expected: 'tree',
        },
        { name: `${kind}: guarded ancestor`, intent: { kind, path: ROOT }, expected: 'tree' },
        {
          name: `${kind}: unrelated`,
          intent: { kind, path: `${ROOT}/src/index.ts` },
          expected: 'none',
        },
      ] satisfies readonly IntentClassifierCase[],
  ),
  {
    name: 'rename: sensitive source manifest',
    intent: { kind: 'rename', sourcePath: `${ROOT}/package.json`, targetPath: '/archive/app.json' },
    expected: 'manifest',
  },
  {
    name: 'rename: source inside the tree is extraneous (ADR-0307)',
    intent: { kind: 'rename', sourcePath: `${ROOT}/node_modules/pkg`, targetPath: '/archive/pkg' },
    expected: 'none',
  },
  {
    name: 'rename: source is the tree itself',
    intent: { kind: 'rename', sourcePath: `${ROOT}/node_modules`, targetPath: '/archive/nm' },
    expected: 'tree',
  },
  {
    name: 'rename: sensitive source ancestor',
    intent: { kind: 'rename', sourcePath: ROOT, targetPath: '/archive/workspace' },
    expected: 'tree',
  },
  {
    name: 'rename: sensitive target manifest',
    intent: {
      kind: 'rename',
      sourcePath: '/incoming/app.json',
      targetPath: `${ROOT}/package.json`,
    },
    expected: 'manifest',
  },
  {
    name: 'rename: target inside the tree is extraneous (ADR-0307)',
    intent: { kind: 'rename', sourcePath: '/incoming/pkg', targetPath: `${ROOT}/node_modules/pkg` },
    expected: 'none',
  },
  {
    name: 'rename: sensitive target ancestor',
    intent: { kind: 'rename', sourcePath: '/incoming/workspace', targetPath: ROOT },
    expected: 'tree',
  },
  {
    name: 'rename: unrelated endpoints',
    intent: { kind: 'rename', sourcePath: '/tmp/a', targetPath: '/tmp/b' },
    expected: 'none',
  },
  {
    name: 'rename: normalized same path is a no-op',
    intent: {
      kind: 'rename',
      sourcePath: `${ROOT}/package.json`,
      targetPath: `${ROOT}/./package.json`,
    },
    expected: 'none',
  },
  {
    name: 'copy: sensitive manifest source is read-only',
    intent: { kind: 'copy', sourcePath: `${ROOT}/package.json`, targetPath: '/archive/app.json' },
    expected: 'none',
  },
  {
    name: 'copy: sensitive tree source is read-only',
    intent: { kind: 'copy', sourcePath: `${ROOT}/node_modules/pkg`, targetPath: '/archive/pkg' },
    expected: 'none',
  },
  {
    name: 'copy: sensitive ancestor source is read-only',
    intent: { kind: 'copy', sourcePath: ROOT, targetPath: '/archive/workspace' },
    expected: 'none',
  },
  {
    name: 'copy: sensitive target manifest',
    intent: { kind: 'copy', sourcePath: '/incoming/app.json', targetPath: `${ROOT}/package.json` },
    expected: 'manifest',
  },
  {
    name: 'copy: target inside the tree is extraneous (ADR-0307)',
    intent: { kind: 'copy', sourcePath: '/incoming/pkg', targetPath: `${ROOT}/node_modules/pkg` },
    expected: 'none',
  },
  {
    name: 'copy: target is the tree itself',
    intent: { kind: 'copy', sourcePath: '/incoming/nm', targetPath: `${ROOT}/node_modules` },
    expected: 'tree',
  },
  {
    name: 'copy: sensitive target ancestor',
    intent: { kind: 'copy', sourcePath: '/incoming/workspace', targetPath: ROOT },
    expected: 'tree',
  },
  {
    name: 'copy: unrelated endpoints',
    intent: { kind: 'copy', sourcePath: '/tmp/a', targetPath: '/tmp/b' },
    expected: 'none',
  },
];

it('preflights every endpoint in a logical batch before an earlier write can apply', () => {
  const { fsSync } = createMemoryFs();
  const owner = createOwnerVfsAuthority(fsSync, {
    ownerEpoch: 'portable-intent-owner',
    initialRoots: ['/'],
  });
  let applied = false;

  expect(() => {
    assertPortableVfsMutationIntents(
      (paths) => owner.assertPortablePaths(paths),
      [
        { kind: 'write', path: '/workspace/ordinary.txt' },
        { kind: 'replace', path: installStampPath('/workspace') },
      ],
    );
    applied = true;
  }).toThrow(/EPERM.*reserved install-stamp authority claim/i);

  expect(applied).toBe(false);
  expect(fsSync.existsSync('/workspace/ordinary.txt')).toBe(false);
});

async function harness(flush?: () => Promise<{ failures: []; total: 0 }>) {
  const { vfs, fsSync } = createMemoryFs();
  fsSync.mkdirSync(`${ROOT}/node_modules/pkg`, { recursive: true });
  fsSync.writeFileSync(`${ROOT}/package.json`, enc.encode(PACKAGE_JSON));
  fsSync.writeFileSync(`${ROOT}/node_modules/pkg/index.js`, enc.encode('trusted'));
  const { authority: owner, installStampClaims } = createOwnerVfsAuthorityComposition(fsSync, {
    ownerEpoch: 'owner',
    initialRoots: ['/'],
  });
  const stamps = createInstallStampAuthority({ vfs, fsSync: owner, claimIo: installStampClaims });
  const claim = await stamps.demote(PROJECT);
  const promoted = await stamps.promote(
    { ...PROJECT, packageJsonText: PACKAGE_JSON },
    { epoch: claim.epoch, packages: 1 },
  );
  if (promoted.status !== 'trusted') throw new Error('test setup failed to trust tree');

  const packages = createPackageAcquisitionAuthority({
    stamps,
    ...(flush ? { stampTransition: { flush } } : {}),
    adapter: {
      planSnapshotRestore: async () => ({ status: 'rejected', reason: 'unused' }),
      install: async () => {
        throw new Error('unused install');
      },
      reset: async () => {},
      switchProject: async () => {},
    },
  });
  const mutations = createPackageMutationExecutor({
    packages,
    fs: owner,
    assertPortablePaths: (paths) => owner.assertPortablePaths(paths),
    activeProject: () => PROJECT,
  });
  return { vfs, owner, stamps, mutations, packages };
}

describe('package mutation routing', () => {
  it.each(INTENT_CLASSIFIER_CASES)('$name', ({ intent, expected }) => {
    expect(classifyVfsMutationIntentsPackageImpact([intent], ROOT)).toBe(expected);
  });

  it('resolves lazy mutation intents after the FIFO-head preflight', async () => {
    const { owner, stamps, mutations } = await harness();
    const path = `${ROOT}/node_modules/pkg/index.js`;
    let intents: readonly VfsMutationIntent[] = [];

    await mutations.guardedMutation(
      () => intents,
      async () => owner.writeFileSync(path, enc.encode('template seed')),
      async () => {
        intents = [{ kind: 'write', path }];
        return { status: 'ready' };
      },
    );

    expect(dec.decode(owner.readFileBytesSync(path))).toBe('template seed');
    // ADR-0307: the in-tree write is extraneous — the seeded claim survives.
    await expect(stamps.check({ root: ROOT, slug: PROJECT.slug })).resolves.toMatchObject({
      status: 'trusted',
    });
  });

  it('classifies an ancestor removal against every known project root', () => {
    const projects: readonly PackageAcquisitionProject[] = [
      {
        ...PROJECT,
        projectId: 'a',
        root: '/projects/a',
        slug: 'a',
      },
      {
        ...PROJECT,
        projectId: 'other',
        root: '/projects/other',
        slug: 'other',
      },
    ];

    expect(
      packageMutationTransitionsForProjects([{ kind: 'rm', path: '/projects' }], projects),
    ).toEqual([
      { mode: 'revoke', root: '/projects/a' },
      { mode: 'revoke', root: '/projects/other' },
    ]);
  });

  it('demotes a nested exact manifest without touching the outer tree claim (ADR-0307)', () => {
    const nested: PackageAcquisitionProject = {
      ...PROJECT,
      projectId: 'nested',
      root: `${ROOT}/node_modules/nested`,
      slug: 'nested',
    };

    expect(
      packageMutationTransitionsForProjects(
        [{ kind: 'write', path: `${nested.root}/package.json` }],
        [PROJECT, nested],
      ),
    ).toEqual([{ mode: 'demote', project: nested }]);
  });

  it('discovers inactive and nested stamped roots from current on-disk state', async () => {
    const { vfs, fsSync } = createMemoryFs();
    const outer: PackageAcquisitionProject = {
      ...PROJECT,
      root: '/projects/a',
      projectId: 'a',
      slug: 'a',
    };
    const nested: PackageAcquisitionProject = {
      ...PROJECT,
      root: '/projects/a/node_modules/nested',
      projectId: 'nested',
      slug: 'nested',
    };
    const other: PackageAcquisitionProject = {
      ...PROJECT,
      root: '/projects/b',
      projectId: 'b',
      slug: 'b',
    };
    const stampAuthority = createInstallStampAuthority({ vfs, fsSync });
    for (const project of [nested, outer, other]) {
      fsSync.mkdirSync(`${project.root}/node_modules/pkg`, { recursive: true });
      fsSync.writeFileSync(`${project.root}/package.json`, enc.encode(PACKAGE_JSON));
      const claim = await stampAuthority.demote(project);
      await stampAuthority.promote(
        { ...project, packageJsonText: PACKAGE_JSON },
        { epoch: claim.epoch, packages: 1 },
      );
    }

    expect(
      discoverPackageMutationTransitions(fsSync, [], [{ kind: 'rm', path: '/projects' }]),
    ).toEqual([
      { mode: 'revoke', root: '/projects/a' },
      { mode: 'revoke', root: '/projects/b' },
      { mode: 'revoke', root: '/projects/a/node_modules/nested' },
    ]);
    expect(
      discoverPackageMutationTransitions(
        fsSync,
        [],
        [{ kind: 'write', path: `${nested.root}/package.json` }],
      ),
    ).toEqual([{ mode: 'demote', project: nested }]);
  });

  it.each(['rm', 'replace'] as const)(
    'recursively discovers an inactive nested trusted claim for a broad %s',
    async (kind) => {
      const { vfs, fsSync } = createMemoryFs();
      const nested: PackageAcquisitionProject = {
        ...PROJECT,
        projectId: 'inactive-tool',
        root: '/repo/tools/inactive',
        slug: 'inactive-tool',
      };
      fsSync.mkdirSync(`${nested.root}/node_modules/pkg`, { recursive: true });
      fsSync.writeFileSync(`${nested.root}/package.json`, enc.encode(PACKAGE_JSON));
      const stamps = createInstallStampAuthority({ vfs, fsSync });
      const claim = await stamps.demote(nested);
      const promoted = await stamps.promote(
        { ...nested, packageJsonText: PACKAGE_JSON },
        { epoch: claim.epoch, packages: 1 },
      );
      if (promoted.status !== 'trusted') throw new Error('test setup failed to trust nested tree');

      expect(discoverPackageMutationTransitions(fsSync, [], [{ kind, path: '/repo' }])).toEqual([
        { mode: 'revoke', root: nested.root },
      ]);
    },
  );

  // A write at a directory that is there is EISDIR; it replaces nothing, the claim stays.
  it('a broad write at a directory holding an inactive nested trusted claim moves no claim', async () => {
    const { vfs, fsSync } = createMemoryFs();
    const nested: PackageAcquisitionProject = {
      ...PROJECT,
      projectId: 'inactive-tool',
      root: '/repo/tools/inactive',
      slug: 'inactive-tool',
    };
    fsSync.mkdirSync(`${nested.root}/node_modules/pkg`, { recursive: true });
    fsSync.writeFileSync(`${nested.root}/package.json`, enc.encode(PACKAGE_JSON));
    const stamps = createInstallStampAuthority({ vfs, fsSync });
    const claim = await stamps.demote(nested);
    const promoted = await stamps.promote(
      { ...nested, packageJsonText: PACKAGE_JSON },
      { epoch: claim.epoch, packages: 1 },
    );
    if (promoted.status !== 'trusted') throw new Error('test setup failed to trust nested tree');

    expect(
      discoverPackageMutationTransitions(fsSync, [], [{ kind: 'write', path: '/repo' }]),
    ).toEqual([]);
  });

  it('resolves a whole-root reset at the FIFO head and revokes nested project claims', async () => {
    const pair = createMemoryFs();
    const nestedRoot = `${ROOT}/src/tool`;
    const nestedProject: PackageAcquisitionProject = {
      ...PROJECT,
      projectId: 'nested-tool',
      root: nestedRoot,
      slug: 'nested-tool',
    };
    pair.fsSync.mkdirSync(`${nestedRoot}/node_modules/pkg`, { recursive: true });
    pair.fsSync.writeFileSync(`${ROOT}/package.json`, enc.encode(PACKAGE_JSON));
    pair.fsSync.writeFileSync(`${nestedRoot}/package.json`, enc.encode(PACKAGE_JSON));
    const { authority: owner, installStampClaims } = createOwnerVfsAuthorityComposition(
      pair.fsSync,
      { ownerEpoch: 'whole-root-reset' },
    );
    const stamps = createInstallStampAuthority({
      vfs: pair.vfs,
      fsSync: owner,
      claimIo: installStampClaims,
    });
    const packages = createPackageAcquisitionAuthority({
      stamps,
      adapter: {
        planSnapshotRestore: async () => ({ status: 'rejected', reason: 'unused' }),
        install: async () => {
          throw new Error('unused');
        },
        reset: async () => {
          throw new Error('prepared reset should own the mutation');
        },
        switchProject: async () => {},
      },
    });
    let releaseHead!: () => void;
    const headGate = new Promise<void>((resolve) => {
      releaseHead = resolve;
    });
    let markHeadStarted!: () => void;
    const headStarted = new Promise<void>((resolve) => {
      markHeadStarted = resolve;
    });
    let transitionResolutions = 0;
    const seedNestedClaim = packages.dispatch({
      type: 'guarded-mutation',
      resolveTransitions: () => [],
      mutateNow: async () => {
        markHeadStarted();
        await headGate;
        const claim = await stamps.demote(nestedProject);
        await stamps.promote(
          { ...nestedProject, packageJsonText: PACKAGE_JSON },
          { epoch: claim.epoch, packages: 1 },
        );
      },
    });
    await headStarted;
    const reset = packages.dispatch({
      type: 'reset',
      target: { root: ROOT },
      resolveTransitions: () => {
        transitionResolutions += 1;
        return discoverPackageMutationTransitions(owner, packages.knownProjects?.() ?? [], [
          { kind: 'rm', path: ROOT },
        ]);
      },
      prepare: async () => ({
        status: 'ready' as const,
        mutate: async () => owner.rmSync(ROOT, { recursive: true, force: true }),
      }),
    });

    expect(transitionResolutions).toBe(0);
    releaseHead();
    await seedNestedClaim;
    await expect(reset).resolves.toBeUndefined();

    expect(transitionResolutions).toBe(1);
    expect(owner.existsSync(ROOT)).toBe(false);
    await expect(stamps.check({ root: nestedRoot, slug: nestedProject.slug })).resolves.toEqual({
      status: 'absent',
    });
  });

  it('discovers and revokes an inactive nested marker-shaped directory before root reset', async () => {
    const pair = createMemoryFs();
    const nestedRoot = `${ROOT}/src/tool`;
    const marker = installStampPath(nestedRoot);
    pair.fsSync.mkdirSync(marker, { recursive: true });
    pair.fsSync.writeFileSync(`${marker}/payload`, enc.encode('forged'));
    const { authority: owner, installStampClaims } = createOwnerVfsAuthorityComposition(
      pair.fsSync,
      { ownerEpoch: 'malformed-directory-reset' },
    );
    const stamps = createInstallStampAuthority({
      vfs: pair.vfs,
      fsSync: owner,
      claimIo: installStampClaims,
    });
    const packages = createPackageAcquisitionAuthority({
      stamps,
      adapter: {
        planSnapshotRestore: async () => ({ status: 'rejected', reason: 'unused' }),
        install: async () => {
          throw new Error('unused');
        },
        reset: async () => {
          throw new Error('prepared reset should own the mutation');
        },
        switchProject: async () => {},
      },
    });

    await expect(
      packages.dispatch({
        type: 'reset',
        target: { root: ROOT },
        resolveTransitions: () =>
          discoverPackageMutationTransitions(owner, packages.knownProjects?.() ?? [], [
            { kind: 'rm', path: ROOT },
          ]),
        prepare: async () => ({
          status: 'ready' as const,
          mutate: async () => owner.rmSync(ROOT, { recursive: true, force: true }),
        }),
      }),
    ).resolves.toBeUndefined();

    expect(owner.existsSync(ROOT)).toBe(false);
  });

  it.each([
    ['malformed', '{'],
    ['v2', '{"version":2}'],
    [
      'wrong-root',
      `${JSON.stringify(
        createInstallStamp('/other', PACKAGE_JSON, { slug: 'other', packages: 1 }),
      )}\n`,
    ],
  ])('revokes a physical %s claim that cannot supply trusted project metadata', (_case, bytes) => {
    const { fsSync } = createMemoryFs();
    fsSync.mkdirSync(`${ROOT}/node_modules`, { recursive: true });
    fsSync.writeFileSync(`${ROOT}/package.json`, enc.encode(PACKAGE_JSON));
    fsSync.writeFileSync(installStampPath(ROOT), enc.encode(bytes));

    expect(
      discoverPackageMutationTransitions(
        fsSync,
        [],
        [{ kind: 'write', path: `${ROOT}/package.json` }],
      ),
    ).toEqual([{ mode: 'revoke', root: ROOT }]);
  });

  it('revokes invalid physical ancestor and descendant claims around an acquisition root', () => {
    const { fsSync } = createMemoryFs();
    const outer = '/projects/a';
    const actual = `${outer}/node_modules/actual`;
    const descendant = `${actual}/node_modules/descendant`;
    for (const root of [outer, descendant]) {
      fsSync.mkdirSync(`${root}/node_modules`, { recursive: true });
      fsSync.writeFileSync(installStampPath(root), enc.encode('{'));
    }

    expect(discoverPackageAcquisitionGuardTransitions(fsSync, [], actual)).toEqual([
      { mode: 'revoke', root: outer },
      { mode: 'revoke', root: descendant },
    ]);
  });

  it('pre-revokes a late invalid claim before any earlier batch byte applies', async () => {
    const pair = createMemoryFs();
    pair.fsSync.mkdirSync(`${ROOT}/node_modules/pkg`, { recursive: true });
    pair.fsSync.writeFileSync(`${ROOT}/package.json`, enc.encode(PACKAGE_JSON));
    pair.fsSync.writeFileSync(installStampPath(ROOT), enc.encode('{'));
    const { authority: owner, installStampClaims } = createOwnerVfsAuthorityComposition(
      pair.fsSync,
      { ownerEpoch: 'invalid-claim-batch' },
    );
    const stamps = createInstallStampAuthority({
      vfs: pair.vfs,
      fsSync: owner,
      claimIo: installStampClaims,
    });
    const packages = createPackageAcquisitionAuthority({
      stamps,
      adapter: {
        planSnapshotRestore: async () => ({ status: 'rejected', reason: 'unused' }),
        install: async () => {
          throw new Error('unused');
        },
        reset: async () => {},
        switchProject: async () => {},
      },
    });
    const ordinary = `${ROOT}/ordinary.txt`;
    let claimPresentAtFirstWrite = true;

    await packages.dispatch({
      type: 'guarded-mutation',
      resolveTransitions: () =>
        discoverPackageMutationTransitions(
          owner,
          [],
          [
            { kind: 'write', path: ordinary },
            { kind: 'rm', path: `${ROOT}/node_modules` },
          ],
        ),
      mutateNow: async () => {
        claimPresentAtFirstWrite = owner.existsSync(installStampPath(ROOT));
        owner.writeFileSync(ordinary, enc.encode('applied'));
        owner.rmSync(`${ROOT}/node_modules`, { recursive: true, force: true });
      },
    });

    expect(claimPresentAtFirstWrite).toBe(false);
    expect(dec.decode(owner.readFileBytesSync(ordinary))).toBe('applied');
    expect(owner.existsSync(`${ROOT}/node_modules`)).toBe(false);
  });

  it('demotes stamped ancestors and revokes stamped descendants for acquisition tree replacement', async () => {
    const { vfs, fsSync } = createMemoryFs();
    const outer: PackageAcquisitionProject = {
      ...PROJECT,
      root: '/projects/a',
      projectId: 'a',
      slug: 'a',
    };
    const actual: PackageAcquisitionProject = {
      ...PROJECT,
      root: '/projects/a/node_modules/actual',
      projectId: 'actual',
      slug: 'actual',
    };
    const descendant: PackageAcquisitionProject = {
      ...PROJECT,
      root: '/projects/a/node_modules/actual/node_modules/descendant',
      projectId: 'descendant',
      slug: 'descendant',
    };
    const stampAuthority = createInstallStampAuthority({ vfs, fsSync });
    for (const project of [descendant, actual, outer]) {
      fsSync.mkdirSync(`${project.root}/node_modules/pkg`, { recursive: true });
      fsSync.writeFileSync(`${project.root}/package.json`, enc.encode(PACKAGE_JSON));
      const claim = await stampAuthority.demote(project);
      await stampAuthority.promote(
        { ...project, packageJsonText: PACKAGE_JSON },
        { epoch: claim.epoch, packages: 1 },
      );
    }

    expect(discoverPackageAcquisitionGuardTransitions(fsSync, [], actual)).toEqual([
      { mode: 'demote', project: outer },
      { mode: 'revoke', root: descendant.root },
    ]);
  });

  it('returns a stale package.json CAS conflict before demotion or its failing flush', async () => {
    let flushCalls = 0;
    const { owner, stamps, mutations } = await harness(async () => {
      flushCalls += 1;
      throw new Error('stamp flush must not run');
    });
    const before = owner.readFileBytesSync(`${ROOT}/package.json`);
    const request = {
      kind: 'write' as const,
      operationId: 'stale-package-json',
      path: `${ROOT}/package.json`,
      expectedVersion: 'stale-owner-version',
      data: enc.encode('{"name":"changed"}\n'),
    };

    await expect(
      applyPackageAwareHostCommit(owner, mutations, ROOT, request),
    ).rejects.toBeInstanceOf(VfsVersionConflictError);

    expect(flushCalls).toBe(0);
    expect(owner.readFileBytesSync(`${ROOT}/package.json`)).toEqual(before);
    await expect(stamps.check({ root: ROOT, slug: PROJECT.slug })).resolves.toMatchObject({
      status: 'trusted',
    });
  });

  it('revokes a hidden claim without invalidating a validated recursive root remove', async () => {
    const { owner, mutations } = await harness();
    const expectedVersion = owner.versionOf(ROOT);
    if (!expectedVersion) throw new Error('test setup missing root version');

    await applyPackageAwareHostCommit(owner, mutations, ROOT, {
      kind: 'remove',
      operationId: 'remove-stamped-root',
      path: ROOT,
      expectedVersion,
      recursive: true,
    });

    expect(owner.existsSync(ROOT)).toBe(false);
  });

  it('revokes a hidden claim without invalidating a validated root rename', async () => {
    const { owner, mutations } = await harness();
    owner.mkdirSync('/archive', { recursive: true });
    const expectedSourceVersion = owner.versionOf(ROOT);
    if (!expectedSourceVersion) throw new Error('test setup missing root version');
    const target = '/archive/workspace';

    await applyPackageAwareHostCommit(owner, mutations, ROOT, {
      kind: 'rename',
      operationId: 'rename-stamped-root',
      sourcePath: ROOT,
      targetPath: target,
      expectedSourceVersion,
      expectedTargetVersion: null,
    });

    expect(owner.existsSync(ROOT)).toBe(false);
    expect(dec.decode(owner.readFileBytesSync(`${target}/package.json`))).toBe(PACKAGE_JSON);
    expect(owner.existsSync(installStampPath(target))).toBe(false);
  });

  it('rejects an already-applied stale package commit before demoting a newly trusted tree', async () => {
    const { owner, stamps, mutations } = await harness();
    const request = {
      kind: 'write' as const,
      operationId: 'package-json-once',
      path: `${ROOT}/package.json`,
      expectedVersion: owner.versionOf(`${ROOT}/package.json`),
      data: enc.encode(PACKAGE_JSON),
    };
    await applyPackageAwareHostCommit(owner, mutations, ROOT, request);
    const claim = await stamps.demote(PROJECT);
    await stamps.promote(
      { ...PROJECT, packageJsonText: PACKAGE_JSON },
      { epoch: claim.epoch, packages: 1 },
    );

    await expect(
      applyPackageAwareHostCommit(owner, mutations, ROOT, request),
    ).rejects.toBeInstanceOf(VfsVersionConflictError);
    await expect(stamps.check({ root: ROOT, slug: PROJECT.slug })).resolves.toMatchObject({
      status: 'trusted',
    });
  });

  it('applies a validated same-path rename no-op without demoting', async () => {
    const { owner, stamps, mutations } = await harness();
    const version = owner.versionOf(`${ROOT}/package.json`);
    if (!version) throw new Error('test setup missing package.json version');

    await applyPackageAwareHostCommit(owner, mutations, ROOT, {
      kind: 'rename',
      operationId: 'manifest-self-rename',
      sourcePath: `${ROOT}/package.json`,
      targetPath: `${ROOT}/package.json`,
      expectedSourceVersion: version,
      expectedTargetVersion: version,
    });

    await expect(stamps.check({ root: ROOT, slug: PROJECT.slug })).resolves.toMatchObject({
      status: 'trusted',
    });
  });

  // ADR-0307 churn scenario: a tool writing into the tree (Vite's
  // node_modules/.vite-temp config modules) is an extraneous write — trust
  // survives, matching real npm which never re-validates tree bytes.
  it('keeps the trusted claim across direct node_modules child writes', async () => {
    const { owner, stamps, mutations } = await harness();
    const path = `${ROOT}/node_modules/pkg/index.js`;
    const temp = `${ROOT}/node_modules/.vite-temp/vite.config.ts.timestamp-1.mjs`;

    await applyPackageAwareHostCommit(owner, mutations, ROOT, {
      kind: 'write',
      operationId: 'derived-write',
      path,
      expectedVersion: owner.versionOf(path),
      data: enc.encode('changed'),
    });
    await applyPackageAwareHostCommit(owner, mutations, ROOT, {
      kind: 'mkdir',
      operationId: 'vite-temp-mkdir',
      path: `${ROOT}/node_modules/.vite-temp`,
      expectedVersion: null,
    });
    await applyPackageAwareHostCommit(owner, mutations, ROOT, {
      kind: 'write',
      operationId: 'vite-temp-write',
      path: temp,
      expectedVersion: null,
      data: enc.encode('export default {}'),
    });
    const tempVersion = owner.versionOf(temp);
    if (!tempVersion) throw new Error('test setup missing temp version');
    await applyPackageAwareHostCommit(owner, mutations, ROOT, {
      kind: 'remove',
      operationId: 'vite-temp-remove',
      path: temp,
      expectedVersion: tempVersion,
    });

    expect(dec.decode(owner.readFileBytesSync(path))).toBe('changed');
    await expect(stamps.check({ root: ROOT, slug: PROJECT.slug })).resolves.toMatchObject({
      status: 'trusted',
    });
  });

  it.each(['g+w', '000'])('chmod -R %s of an installed project keeps its claim', async (mode) => {
    const { owner, stamps, mutations } = await harness();
    const shell = new Shell({
      cwd: ROOT,
      fileSystem: owner,
      mutationGuard: (intents, apply) => mutations.guardedMutation(intents, async () => apply()),
    });
    const paths = ['', '/package.json', '/node_modules', '/node_modules/pkg/index.js'];
    const stamp = installStampPath(ROOT);
    const modes = () =>
      [...paths.map((path) => ROOT + path), stamp].map((p) => owner.statSync(p).mode);
    const before = modes();
    expect(await shell.run(`chmod -R ${mode} .`)).toMatchObject({ exitCode: 0, stderr: '' });
    expect(modes()).toEqual(before.map((bits) => (mode === '000' ? 0 : bits! | 0o020)));
    await expect(
      stamps.check({ root: ROOT, slug: PROJECT.slug, expectedPackageJsonText: PACKAGE_JSON }),
    ).resolves.toMatchObject({ status: 'trusted' });
    expect(() => owner.writeFileSync(stamp, enc.encode('forged'))).toThrow(/reserved/);
  });

  it('classifies exact manifest separately from guarded-tree and ancestor mutations', () => {
    expect(
      classifyHostCommitPackageImpact(
        {
          kind: 'remove',
          operationId: 'manifest',
          path: `${ROOT}/package.json`,
          expectedVersion: 'v1',
        },
        ROOT,
      ),
    ).toBe('manifest');
    expect(
      classifyHostCommitPackageImpact(
        {
          kind: 'remove',
          operationId: 'extraneous',
          path: `${ROOT}/node_modules/pkg`,
          expectedVersion: 'v1',
          recursive: true,
        },
        ROOT,
      ),
    ).toBe('none');
    expect(
      classifyHostCommitPackageImpact(
        {
          kind: 'remove',
          operationId: 'tree',
          path: `${ROOT}/node_modules`,
          expectedVersion: 'v1',
          recursive: true,
        },
        ROOT,
      ),
    ).toBe('tree');
    expect(
      classifyHostCommitPackageImpact(
        {
          kind: 'rename',
          operationId: 'ancestor',
          sourcePath: ROOT,
          targetPath: '/archive/workspace',
          expectedSourceVersion: 'v1',
          expectedTargetVersion: null,
        },
        ROOT,
      ),
    ).toBe('tree');
  });
});

describe('physical install stamp discovery', () => {
  it('does no stamp I/O for unrelated writes, even inside a known tree', async () => {
    const { owner } = await harness();
    const marker = installStampPath(ROOT);
    const probes = vi.spyOn(owner, 'existsSync');
    const reads = vi.spyOn(owner, 'readFileBytesSync');
    const discover = (path: string) =>
      discoverPackageMutationTransitions(owner, [PROJECT], [{ kind: 'write', path }]);

    expect(discover(`${ROOT}/src.js`)).toEqual([]);
    expect(discover(`${ROOT}/node_modules/pkg/index.js`)).toEqual([]);
    expect(probes).not.toHaveBeenCalledWith(marker);
    expect(reads).not.toHaveBeenCalledWith(marker);

    expect(discover(`${ROOT}/package.json`)).toEqual([{ mode: 'demote', project: PROJECT }]);
    expect(probes.mock.calls.filter(([path]) => path === marker)).toHaveLength(2);
    expect(reads.mock.calls.filter(([path]) => path === marker)).toHaveLength(1);
  });

  it('keeps stamp probes for batches, transfers, links and failed walks', async () => {
    const { owner } = await harness();
    const dir = `${ROOT}/node_modules/pkg`;
    const file = `${dir}/index.js`;
    owner.symlinkSync('node_modules/pkg', `${ROOT}/alias`);
    owner.symlinkSync('loop', `${ROOT}/loop`);
    const marker = installStampPath(ROOT);
    const probes = vi.spyOn(owner, 'existsSync');
    const reads = vi.spyOn(owner, 'readFileBytesSync');
    const check = (count: number, ...intents: VfsMutationIntent[]) => {
      probes.mockClear();
      reads.mockClear();
      expect(discoverPackageMutationTransitions(owner, [PROJECT], intents)).toEqual([]);
      expect(
        probes.mock.calls.filter(([p]) => p === marker),
        JSON.stringify(intents),
      ).toHaveLength(2 * count);
      expect(reads.mock.calls.filter(([p]) => p === marker)).toHaveLength(count);
    };
    for (const kind of ['write', 'chmod', 'utimes', 'rm'] as const) check(0, { kind, path: file });
    check(0, { kind: 'mkdir', path: `${ROOT}/new` });
    check(1, { kind: 'write', path: file }, { kind: 'write', path: `${ROOT}/other` });
    for (const kind of ['copy', 'rename'] as const)
      check(1, { kind, sourcePath: file, targetPath: `${ROOT}/other` });
    for (const kind of ['rm', 'replace', 'symlink'] as const) check(1, { kind, path: dir });
    for (const path of [
      'alias',
      'alias/index.js',
      'alias/../file',
      'loop/file',
      'missing/file',
      'node_modules/pkg/index.js/x',
    ])
      check(1, { kind: 'write', path: `${ROOT}/${path}` });
    check(1, { kind: 'rm', path: `${ROOT}/alias` });
    check(1, { kind: 'chmod', path: `${ROOT}/missing` });
  });

  it('retains the stamp read through a directory link even when both paths are unrelated', async () => {
    const { owner } = await harness();
    const view = followingOwnerAuthority(owner, linkView(owner));
    owner.symlinkSync('node_modules/pkg', `${ROOT}/alias`);
    const reads = vi.spyOn(owner, 'readFileBytesSync');
    expect(
      discoverPackageMutationTransitions(
        view,
        [PROJECT],
        [{ kind: 'write', path: `${ROOT}/alias/index.js` }],
      ),
    ).toEqual([]);
    expect(reads.mock.calls).toEqual([[installStampPath(ROOT)]]);
  });

  it('pins main’s guest-absolute alias gap (backlog shell/recursive-copy-linked-child)', async () => {
    const { owner } = await harness();
    const layout = createGuestLayout('/home/project', ROOT);
    const view = followingOwnerAuthority(
      owner,
      linkView(owner, { realm: ownerLinkRealm(() => layout) }),
    );
    const manifest = `${ROOT}/manifest`;
    const deps = `${ROOT}/deps`;
    owner.symlinkSync('/home/project/package.json', manifest);
    owner.symlinkSync('/home/project/node_modules', deps);
    const reads = vi.spyOn(owner, 'readFileBytesSync');
    for (const path of [manifest, deps, `${deps}/pkg/index.js`]) {
      expect(
        discoverPackageMutationTransitions(view, [PROJECT], [{ kind: 'write', path }]),
      ).toEqual([]);
    }
    expect(reads.mock.calls.filter(([p]) => p === installStampPath(ROOT))).toHaveLength(3);
    view.writeFileSync(manifest, enc.encode('{}'));
    expect(dec.decode(owner.readFileBytesSync(`${ROOT}/package.json`))).toBe('{}');
  });

  it.each(['package.json'])('revokes a corrupt known claim exactly once for %s', (name) => {
    const { fsSync } = createMemoryFs();
    fsSync.loadFixture({ [installStampPath(ROOT)]: '{' });
    expect(
      discoverPackageMutationTransitions(
        fsSync,
        [PROJECT],
        [
          { kind: 'write', path: `${ROOT}/src.js` },
          { kind: 'write', path: `${ROOT}/${name}` },
        ],
      ),
    ).toEqual([{ mode: 'revoke', root: ROOT }]);
  });

  // A write at the node_modules directory is EISDIR: no transition, the corrupt claim left as it is.
  it('moves no corrupt known claim for a write at node_modules', () => {
    const { fsSync } = createMemoryFs();
    fsSync.loadFixture({ [installStampPath(ROOT)]: '{' });
    expect(
      discoverPackageMutationTransitions(
        fsSync,
        [PROJECT],
        [
          { kind: 'write', path: `${ROOT}/src.js` },
          { kind: 'write', path: `${ROOT}/node_modules` },
        ],
      ),
    ).toEqual([]);
    expect(fsSync.readFileBytesSync(installStampPath(ROOT))).toEqual(enc.encode('{'));
  });

  // Beside the row above: a corrupt claim a refused write leaves is trusted by nothing, and the first
  // call that can replace the tree revokes it.
  it('a corrupt claim left by a refused write at node_modules vouches for nothing', async () => {
    const { vfs, fsSync } = createMemoryFs();
    fsSync.loadFixture({
      [installStampPath(ROOT)]: '{',
      [`${ROOT}/package.json`]: PACKAGE_JSON,
    });
    const stamps = createInstallStampAuthority({ vfs, fsSync });
    await expect(stamps.check(PROJECT)).resolves.not.toMatchObject({ status: 'trusted' });
    expect(
      discoverPackageMutationTransitions(
        fsSync,
        [PROJECT],
        [{ kind: 'rm', path: `${ROOT}/node_modules` }],
      ),
    ).toEqual([{ mode: 'revoke', root: ROOT }]);
    expect(
      discoverPackageMutationTransitions(
        fsSync,
        [PROJECT],
        [{ kind: 'rename', sourcePath: `${ROOT}/node_modules`, targetPath: '/moved' }],
      ),
    ).toEqual([{ mode: 'revoke', root: ROOT }]);
  });

  it('does not follow an unrelated stamp path into an unbacked guest directory', () => {
    const { fsSync } = createMemoryFs();
    fsSync.mkdirSync(ROOT, {});
    fsSync.symlinkSync('/home', `${ROOT}/node_modules`);
    const layout = createGuestLayout('/home/project', ROOT);
    fsSync.symlinkSync('/home/project/package.json', `${ROOT}/manifest`);
    const authority = createOwnerVfsAuthority(fsSync);
    const owner = followingOwnerAuthority(
      authority,
      linkView(authority, { realm: ownerLinkRealm(() => layout) }),
    );
    const discover = (path: string) =>
      discoverPackageMutationTransitions(owner, [PROJECT], [{ kind: 'write', path }]);

    expect(discover(`${ROOT}/src.js`)).toEqual([]);
    owner.writeFileSync(`${ROOT}/src.js`, enc.encode('ok'));
    expect(dec.decode(owner.readFileBytesSync(`${ROOT}/src.js`))).toBe('ok');
    expect(() => discover(`${ROOT}/package.json`)).toThrow('vfs.links.realm-target-unbacked');
    expect(() => discover(`${ROOT}/manifest`)).toThrow('vfs.links.realm-target-unbacked');
  });

  it('keeps both stamp reads in a mixed batch with a corrupt nested claim', () => {
    const { fsSync } = createMemoryFs();
    const nested = { ...PROJECT, root: `${ROOT}/tools/app` };
    fsSync.loadFixture({
      [installStampPath(ROOT)]: JSON.stringify(
        createInstallStamp(ROOT, PACKAGE_JSON, { slug: PROJECT.slug, packages: 1 }),
      ),
      [installStampPath(nested.root)]: '{',
    });
    const reads = vi.spyOn(fsSync, 'readFileBytesSync');
    expect(
      discoverPackageMutationTransitions(
        fsSync,
        [nested],
        [
          { kind: 'write', path: `${ROOT}/package.json` },
          { kind: 'write', path: `${nested.root}/index.js` },
        ],
      ),
    ).toEqual([{ mode: 'demote', project: PROJECT }]);
    expect(reads.mock.calls).toEqual([[installStampPath(nested.root)], [installStampPath(ROOT)]]);
  });

  it.each([
    { kind: 'rm', path: '/repo' },
    { kind: 'replace', path: '/repo' },
    { kind: 'rename', sourcePath: '/repo', targetPath: '/moved' },
  ] as const)('revokes nested claims before %j on an ancestor', (intent) => {
    const { fsSync } = createMemoryFs();
    const valid = '/repo/tools/a';
    const invalid = '/repo/tools/b';
    fsSync.mkdirSync('/other', {});
    fsSync.loadFixture({
      [installStampPath(valid)]: JSON.stringify(
        createInstallStamp(valid, PACKAGE_JSON, { slug: 'a', packages: 1 }),
      ),
      [installStampPath(invalid)]: '{',
    });

    expect(discoverPackageMutationTransitions(fsSync, [], [intent])).toEqual([
      { mode: 'revoke', root: valid },
      { mode: 'revoke', root: invalid },
    ]);
  });

  // As rename(2), a directory onto one that holds entries is ENOTEMPTY: nothing moves.
  it('moves no nested claim for a rename of a directory onto an ancestor that holds entries', () => {
    const { fsSync } = createMemoryFs();
    const valid = '/repo/tools/a';
    const invalid = '/repo/tools/b';
    fsSync.mkdirSync('/other', {});
    fsSync.loadFixture({
      [installStampPath(valid)]: JSON.stringify(
        createInstallStamp(valid, PACKAGE_JSON, { slug: 'a', packages: 1 }),
      ),
      [installStampPath(invalid)]: '{',
    });
    expect(
      discoverPackageMutationTransitions(
        fsSync,
        [],
        [{ kind: 'rename', sourcePath: '/other', targetPath: '/repo' }],
      ),
    ).toEqual([]);
  });
});

describe('package mutation routing over links (ADR-0596)', () => {
  it.each([
    // Main misses writes through a guest-absolute destination (backlog shell/recursive-copy-linked-child).
    ['cp -r link package.json', '/outside', 'pending', '/outside'],
    ['cp -r link package.json', '/home', 'pending', '/home'],
    ['cp link out', '/home/project/input', 'trusted', 'new'],
    ['cp link package.json', 'sub/../input', 'pending', 'new'],
    ['cp input link', 'sub/../package.json', 'pending', 'new'],
    ['cp -r link/input out', 'sub/..', 'trusted', 'new'],
    ['cp -r /tmp/link package.json', '/outside', 'pending', '/outside'],
    ['cp -r /tmp/input out', '/outside', 'trusted', 'new'],
    ['cp -r /tmp/changing out', '/outside', 'trusted', 'new'],
    ['cp -r link out', '/home/project/input', 'trusted', PACKAGE_JSON],
    ['cp -r input out', '/home/project/input', 'trusted', 'new'],
    ['cp -r /tmp/link out', '/home/project/input', 'trusted', PACKAGE_JSON],
  ] as const)(
    'preserves main’s stamp and bytes for %s (link to %s)',
    async (command, body, status, expected) => {
      const { owner, stamps, packages } = await harness();
      const layout = createGuestLayout('/home/project', ROOT);
      const mutations = createPackageMutationExecutor({
        packages,
        fs: followingOwnerAuthority(
          owner,
          linkView(owner, { realm: ownerLinkRealm(() => layout) }),
        ),
        assertPortablePaths: (paths) => owner.assertPortablePaths(paths),
        activeProject: () => PROJECT,
      });
      const ns = createProjectTerminalNamespace({
        layout,
        fileSystem: owner,
        mutationGuard: (intents, apply) => {
          if (command.includes('/tmp/changing')) {
            // Earlier work replaces a private link after cp planned but before discovery.
            ns.fileSystem.rmSync('/tmp/changing', {});
            ns.fileSystem.writeFileSync('/tmp/changing', enc.encode('new'));
          }
          return mutations.guardedMutation(intents, async () => {
            await expect(stamps.check(PROJECT)).resolves.toMatchObject({ status });
            return apply();
          });
        },
      });
      owner.mkdirSync(`${ROOT}/sub`, {});
      ns.fileSystem.symlinkSync(body, '/home/project/link');
      ns.fileSystem.symlinkSync(body, '/tmp/link');
      ns.fileSystem.symlinkSync(body, '/tmp/changing');
      ns.fileSystem.writeFileSync('/tmp/input', enc.encode('new'));
      owner.symlinkSync('/home/project/package.json', `${ROOT}/out`);
      owner.writeFileSync(`${ROOT}/input`, enc.encode('new'));
      const shell = new Shell({
        cwd: layout.publicRoot,
        fileSystem: ns.fileSystem,
        mutationGuard: ns.mutationGuard,
      });
      expect(await shell.run(command)).toMatchObject({ exitCode: 0, stderr: '' });
      const path = `${ROOT}/package.json`;
      expect(
        owner.lstatSync(path).isSymbolicLink
          ? owner.readlinkSync(path)
          : dec.decode(owner.readFileBytesSync(path)),
      ).toBe(expected);
      expect(owner.readlinkSync(`${ROOT}/out`)).toBe(
        expected === PACKAGE_JSON ? body : '/home/project/package.json',
      );
    },
  );

  it.each(['/home', '/home/project/package.json'])(
    'cp -rn skips a link to %s and copies its sibling',
    async (body) => {
      const { owner } = await harness();
      const layout = createGuestLayout('/home/project', ROOT);
      const view = followingOwnerAuthority(
        owner,
        linkView(owner, { realm: ownerLinkRealm(() => layout) }),
      );
      owner.mkdirSync(`${ROOT}/src`, {});
      owner.mkdirSync(`${ROOT}/dest`, {});
      owner.symlinkSync(body, `${ROOT}/dest/a`);
      for (const name of ['a', 'b']) owner.writeFileSync(`${ROOT}/src/${name}`, enc.encode(name));
      const ns = createProjectTerminalNamespace({
        layout,
        fileSystem: owner,
        mutationGuard: (intents, apply) => {
          expect(discoverPackageMutationTransitions(view, [PROJECT], intents)).toEqual([]);
          return apply();
        },
      });
      const shell = new Shell({
        cwd: layout.publicRoot,
        fileSystem: ns.fileSystem,
        mutationGuard: ns.mutationGuard,
      });
      expect(await shell.run('cp -rn src/. dest')).toMatchObject({ exitCode: 0, stderr: '' });
      expect(owner.readlinkSync(`${ROOT}/dest/a`)).toBe(body);
      expect(dec.decode(owner.readFileBytesSync(`${ROOT}/dest/b`))).toBe('b');
    },
  );

  it('preserves main’s copy through a slashed guest directory link', async () => {
    const { owner } = await harness();
    const layout = createGuestLayout('/work', ROOT);
    const view = followingOwnerAuthority(
      owner,
      linkView(owner, { realm: ownerLinkRealm(() => layout) }),
    );
    const ns = createProjectTerminalNamespace({
      layout,
      fileSystem: owner,
      mutationGuard: (intents, apply) => {
        expect(discoverPackageMutationTransitions(view, [PROJECT], intents)).toEqual([]);
        return apply();
      },
    });
    ns.fileSystem.symlinkSync('/home', '/work/link');
    ns.fileSystem.writeFileSync('/home/rifty/input', enc.encode('ok'));
    const shell = new Shell({
      cwd: '/work',
      fileSystem: ns.fileSystem,
      mutationGuard: ns.mutationGuard,
    });
    expect(await shell.run('cp -r link/ copy')).toMatchObject({ exitCode: 0, stderr: '' });
    expect(dec.decode(owner.readFileBytesSync(`${ROOT}/copy/rifty/input`))).toBe('ok');
  });

  it('[fault: torn-state] a failed bin link replacement preserves the claim and both targets', async () => {
    const { owner, stamps, mutations } = await harness();
    setSyncMirror(owner);
    try {
      const fs = new SyncMirrorVfs();
      const bin = `${ROOT}/node_modules/.bin`;
      await fs.mkdir(bin);
      const path = `${bin}/tool`;
      const original = '../pkg/index.js';
      await fs.symlink(original, path);
      const fresh = '../../package.json';
      await expect(
        mutations.guardedMutation([{ kind: 'symlink', path }], () => fs.symlink(fresh, path)),
      ).rejects.toMatchObject({ code: 'EEXIST' });
      expect(await fs.readlink(path)).toBe(original);
      await mutations.guardedMutation(
        [
          { kind: 'rm', path },
          { kind: 'symlink', path },
        ],
        async () => {
          await fs.rm(path);
          await fs.symlink(fresh, path);
        },
      );
      expect(await fs.readlink(path)).toBe(fresh);
      expect(await fs.readFileText(path)).toBe(PACKAGE_JSON);
      expect(await fs.readFileText(`${ROOT}/node_modules/pkg/index.js`)).toBe('trusted');
      await expect(stamps.check(PROJECT)).resolves.toMatchObject({ status: 'trusted' });
      await fs.symlink('node_modules', `${ROOT}/alias`);
      const marker = installStampPath(ROOT).replace('/node_modules/', '/alias/');
      await expect(fs.symlink('another', marker)).rejects.toMatchObject({ code: 'EPERM' });
      await expect(stamps.check(PROJECT)).resolves.toMatchObject({ status: 'trusted' });
    } finally {
      resetSyncMirror();
    }
  });

  it('demotes before a write through a final link to package.json', async () => {
    const { owner, stamps, mutations } = await harness();
    const path = `${ROOT}/manifest`;
    owner.symlinkSync('package.json', path);
    await mutations.guardedMutation([{ kind: 'write', path }], async () => {
      await expect(stamps.check(PROJECT)).resolves.toEqual({ status: 'pending' });
      linkView(owner).writeFileSync(path, enc.encode('{}'));
    });
    expect(dec.decode(owner.readFileBytesSync(`${ROOT}/package.json`))).toBe('{}');
  });

  // The write meets a directory that is there (EISDIR): nothing of the tree changes, nor the claim.
  it('a write through a final link to node_modules itself is EISDIR and keeps the claim', async () => {
    const { owner, stamps, mutations } = await harness();
    const path = `${ROOT}/deps`;
    owner.symlinkSync('node_modules', path);
    const before = owner.readFileBytesSync(installStampPath(ROOT));
    await expect(
      mutations.guardedMutation([{ kind: 'write', path }], async () => {
        await expect(stamps.check(PROJECT)).resolves.toMatchObject({ status: 'trusted' });
        linkView(owner).writeFileSync(path, enc.encode('x'));
      }),
    ).rejects.toMatchObject({ code: 'EISDIR' });
    expect(owner.readFileBytesSync(installStampPath(ROOT))).toEqual(before);
    await expect(stamps.check(PROJECT)).resolves.toMatchObject({ status: 'trusted' });
  });

  // Beside the row above: a write through a link to what the write does replace answers as before.
  it('a write through a link to the record itself stays EPERM and keeps the record', async () => {
    const { owner, stamps, mutations } = await harness();
    const path = `${ROOT}/record-link`;
    owner.symlinkSync('node_modules/.rifty-install-stamp.json', path);
    const before = owner.readFileBytesSync(installStampPath(ROOT));
    await expect(
      mutations.guardedMutation([{ kind: 'write', path }], async () =>
        linkView(owner).writeFileSync(path, enc.encode('x')),
      ),
    ).rejects.toMatchObject({ code: 'EPERM' });
    expect(owner.readFileBytesSync(installStampPath(ROOT))).toEqual(before);
    await expect(stamps.check(PROJECT)).resolves.toMatchObject({ status: 'trusted' });
  });

  it('a write through a link to a file in the tree writes it and keeps the claim (ADR-0307)', async () => {
    const { owner, stamps, mutations } = await harness();
    const path = `${ROOT}/index-link`;
    owner.symlinkSync('node_modules/pkg/index.js', path);
    await mutations.guardedMutation([{ kind: 'write', path }], async () =>
      linkView(owner).writeFileSync(path, enc.encode('edited')),
    );
    expect(dec.decode(owner.readFileBytesSync(`${ROOT}/node_modules/pkg/index.js`))).toBe('edited');
    await expect(stamps.check(PROJECT)).resolves.toMatchObject({ status: 'trusted' });
  });

  it('a write through a link to an absent node_modules of a known project revokes its root', () => {
    const { fsSync } = createMemoryFs();
    fsSync.mkdirSync(ROOT, {});
    fsSync.writeFileSync(`${ROOT}/package.json`, enc.encode(PACKAGE_JSON));
    fsSync.symlinkSync('node_modules', `${ROOT}/deps`);
    expect(
      discoverPackageMutationTransitions(
        fsSync,
        [PROJECT],
        [{ kind: 'write', path: `${ROOT}/deps` }],
      ),
    ).toEqual([{ mode: 'revoke', root: ROOT }]);
  });

  it('scans a pnpm link path where its bytes live and never walks a link', () => {
    const { fsSync } = createMemoryFs();
    fsSync.mkdirSync(`${ROOT}/node_modules/.pnpm/y@1/node_modules/y/node_modules`, {
      recursive: true,
    });
    fsSync.writeFileSync(`${ROOT}/package.json`, enc.encode(PACKAGE_JSON));
    fsSync.symlinkSync('.pnpm/y@1/node_modules/y', `${ROOT}/node_modules/y`);
    fsSync.symlinkSync('..', `${ROOT}/node_modules/loop`);
    const nested = `${ROOT}/node_modules/.pnpm/y@1/node_modules/y`;
    fsSync.writeFileSync(`${nested}/package.json`, enc.encode('{"name":"y"}\n'));
    // A physical claim that cannot be trusted: revoked when its tree changes.
    fsSync.writeFileSync(installStampPath(nested), enc.encode('{'));
    // `rm node_modules/y/node_modules/z` reaches the nested tree through the link.
    expect(
      discoverPackageMutationTransitions(
        fsSync,
        [],
        [{ kind: 'rm', path: `${ROOT}/node_modules/y/node_modules` }],
      ),
    ).toEqual([{ mode: 'revoke', root: nested }]);
    // A link removed is the link itself: no walk through `loop` back into the project.
    expect(
      discoverPackageMutationTransitions(
        fsSync,
        [],
        [{ kind: 'rm', path: `${ROOT}/node_modules/loop` }],
      ),
    ).toEqual([]);
  });
});

it('checks the full resolved contents batch before changing any install claim', async () => {
  const { mutations, stamps, owner } = await harness();
  const scope = [{ kind: 'replace-contents', path: ROOT }] as const;
  const path = installStampPath(ROOT);
  const original = owner.readFileBytesSync(path).slice();
  await expect(
    mutations.guardedMutation(scope, async (check) => {
      if (!check) throw new Error('Missing preflight');
      await check([`${ROOT}/package.json`, path]);
    }),
  ).rejects.toMatchObject({ code: 'EPERM', path });
  expect(owner.readFileBytesSync(path)).toEqual(original);
  await mutations.guardedMutation(scope, async (check) => {
    if (!check) throw new Error('Missing preflight');
    await check([`${ROOT}/a`]);
    expect(owner.readFileBytesSync(path)).toEqual(original);
  });
  await mutations.guardedMutation(scope, async (check) => {
    if (!check) throw new Error('Missing preflight');
    await check([`${ROOT}/package.json`]);
    expect(owner.readFileBytesSync(path)).not.toEqual(original);
    expect((await stamps.check({ root: ROOT, slug: PROJECT.slug })).status).not.toBe('trusted');
  });
});

it('defers mixed pathspec claims until the entire directory has been checked', async () => {
  const { mutations, owner } = await harness();
  const stamp = installStampPath(ROOT);
  const original = owner.readFileBytesSync(stamp).slice();
  await expect(
    mutations.guardedMutation(
      [
        { kind: 'write', path: `${ROOT}/.git` },
        { kind: 'replace-contents', path: ROOT },
        { kind: 'replace', path: `${ROOT}/package.json` },
      ],
      async (check) => {
        if (!check) throw new Error('Missing preflight');
        await check([`${ROOT}/package.json`, stamp]);
      },
    ),
  ).rejects.toMatchObject({ code: 'EPERM', path: stamp });
  expect(owner.readFileBytesSync(stamp)).toEqual(original);
});

it('cannot submit claims after leaving the FIFO slot or more than once', async () => {
  const { mutations, owner } = await harness();
  const stamp = installStampPath(ROOT);
  const original = owner.readFileBytesSync(stamp).slice();
  const late = await mutations.guardedMutation(
    [{ kind: 'replace-contents', path: ROOT }],
    async (check) => {
      if (!check) throw new Error('Missing preflight');
      return check;
    },
  );
  await expect(late([`${ROOT}/package.json`])).rejects.toThrow(/preflight/);
  await mutations.guardedMutation([{ kind: 'replace-contents', path: ROOT }], async (check) => {
    if (!check) throw new Error('Missing preflight');
    await check([`${ROOT}/ordinary`]);
    await expect(check([`${ROOT}/package.json`])).rejects.toThrow(/preflight/);
  });
  expect(owner.readFileBytesSync(stamp)).toEqual(original);
});

it('fences a producer that writes a manifest without submitting its contents plan', async () => {
  const { mutations, owner } = await harness();
  await expect(
    mutations.guardedMutation([{ kind: 'replace-contents', path: ROOT }], async () => {
      owner.writeFileSync(`${ROOT}/package.json`, enc.encode('{}'));
    }),
  ).rejects.toThrow(/preflight/i);
  expect(dec.decode(owner.readFileBytesSync(`${ROOT}/package.json`))).toBe(PACKAGE_JSON);
});

it('refuses ambiguous contents scopes before entering a producer', async () => {
  const { mutations } = await harness();
  await expect(
    mutations.guardedMutation(
      [
        { kind: 'replace-contents', path: ROOT },
        { kind: 'replace-contents', path: `${ROOT}/other` },
      ],
      async () => {
        throw new Error('entered producer');
      },
    ),
  ).rejects.toThrow(/multiple contents scopes/);
});

it('does not allow preparation outside a nested contents scope', async () => {
  const { mutations, owner } = await harness();
  await expect(
    mutations.guardedMutation(
      [{ kind: 'replace-contents', path: `${ROOT}/sub`, prepare: ['../package.json'] }],
      async () => owner.writeFileSync(`${ROOT}/package.json`, enc.encode('bad')),
    ),
  ).rejects.toThrow(/preflight/);
  expect(dec.decode(owner.readFileBytesSync(`${ROOT}/package.json`))).toBe(PACKAGE_JSON);
});
