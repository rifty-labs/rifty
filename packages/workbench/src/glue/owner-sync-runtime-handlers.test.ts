import {
  SabRing,
  SyncRpcDispatcher,
  type SyncRpcReply,
  createSabRing,
  decodeReply,
  encodeBinaryRequest,
  encodeRequest,
} from '@riftydev/kernel';
import { planAppliedShadowSubstitutions } from '@riftydev/npm-client/internal';
import { FS_METHODS } from '@riftydev/runtime-js/internal';
import type { VfsMutationGuard, VfsMutationIntent } from '@riftydev/vfs';
import { createMemoryFs } from '@riftydev/vfs/internal';
import { afterAll, describe, expect, it } from 'vitest';
import type { OwnerProjectVfsFrame } from '../workbench/project-vfs-protocol.ts';
import { createOwnerVfsAuthorityComposition } from '../workers/owner-vfs-authority.ts';
import {
  type PackageAcquisitionProject,
  createPackageAcquisitionAuthority,
} from '../workers/package-acquisition-authority.ts';
import {
  restoreErrorPrototype,
  startCounting,
  stopCounting,
} from '../workers/test-fixtures/error-frames-probe.ts';
import { createWorkbenchOwnerChildVfsMutationGuard } from '../workers/workbench-owner-child-vfs.ts';
import { createWorkbenchProjectVfs } from '../workers/workbench-project-vfs.ts';
import { installArtifactIdentity } from './install-artifact-identity.ts';
import { createInstallStampAuthority } from './install-stamp-authority.ts';
import {
  FRAMELESS_FS_READS,
  installOwnerSyncRuntimeHandlers,
} from './owner-sync-runtime-handlers.ts';
import {
  type PackageEditPreflight,
  type PackageMutationExecutor,
  type PackageMutationTarget,
  applyPackageAwareVfsMutations,
  packageMutationTransitionsForProjects,
} from './package-mutation-executor.ts';

const ROOT = '/workspace';
const PACKAGE_JSON = '{"name":"app","dependencies":{"pkg":"1.0.0"}}\n';
const enc = new TextEncoder();
const dec = new TextDecoder();
const PROJECT: PackageAcquisitionProject = {
  projectId: 'app',
  root: ROOT,
  slug: 'app',
  identity: installArtifactIdentity,
};

/** A whole-file `fs.writeChunk` body: f64LE NaN (first piece, no mode) + u32LE path length + path as a JSON string + bytes. */
function firstChunk(path: string, text: string): Uint8Array {
  const pathBytes = enc.encode(JSON.stringify(path));
  const data = enc.encode(text);
  const body = new Uint8Array(12 + pathBytes.length + data.length);
  const view = new DataView(body.buffer);
  view.setFloat64(0, Number.NaN, true);
  view.setUint32(8, pathBytes.length, true);
  body.set(pathBytes, 12);
  body.set(data, 12 + pathBytes.length);
  return body;
}

function mutationExecutor(
  packages: ReturnType<typeof createPackageAcquisitionAuthority>,
): PackageMutationExecutor {
  return {
    guardedMutationNow(intents, mutate, preflight) {
      return this.guardedMutation(intents, async () => mutate(), preflight);
    },
    async guardedMutation<T>(
      intents: readonly VfsMutationIntent[],
      mutate: () => Promise<T>,
      preflight?: PackageEditPreflight<T>,
    ): Promise<T> {
      let completed = false;
      let value!: T;
      await packages.dispatch({
        type: 'guarded-mutation',
        ...(preflight
          ? {
              preflightNow: async () => {
                const result = await preflight();
                if (result.status === 'ready') return true;
                value = result.value;
                completed = true;
                return false;
              },
            }
          : {}),
        resolveTransitions: () => packageMutationTransitionsForProjects(intents, [PROJECT]),
        mutateNow: async () => {
          value = await mutate();
          completed = true;
        },
      });
      if (!completed) throw new Error('guarded mutation did not settle');
      return value;
    },
    reset: (target, prepare) => packages.dispatch({ type: 'reset', target, prepare }),
    async packageJsonEdit<T>(
      target: PackageMutationTarget,
      mutate: () => Promise<T>,
      preflight?: PackageEditPreflight<T>,
    ): Promise<T> {
      let completed = false;
      let value!: T;
      await packages.dispatch({
        type: 'package-json-edit',
        project: PROJECT,
        ...(preflight
          ? {
              preflight: async () => {
                const result = await preflight();
                if (result.status === 'ready') return true;
                value = result.value;
                completed = true;
                return false;
              },
            }
          : {}),
        mutate: async () => {
          value = await mutate();
          completed = true;
        },
      });
      if (!completed) throw new Error(`package.json edit did not run for ${target.root}`);
      return value;
    },
  };
}

async function roundTrip(
  dispatcher: SyncRpcDispatcher,
  method: string,
  payload: unknown,
): Promise<SyncRpcReply> {
  const { sab, ring } = createSabRing({ payloadCapacity: 2_048 });
  const caller = SabRing.attach(sab, 2_048);
  caller.writeRequest(
    payload instanceof Uint8Array
      ? encodeBinaryRequest(method, payload)
      : encodeRequest({ method, payload }),
  );
  dispatcher.pumpOnce(ring);
  return decodeReply(await caller.waitReplyAsync(5_000));
}

/** One caller's ring: its calls in turn, each pumped and answered. */
function ringOf(dispatcher: SyncRpcDispatcher) {
  const { sab, ring } = createSabRing({ payloadCapacity: 2_048 });
  const caller = SabRing.attach(sab, 2_048);
  return async (method: string, payload: unknown): Promise<SyncRpcReply> => {
    caller.writeRequest(encodeRequest({ method, payload }));
    dispatcher.pumpOnce(ring);
    return decodeReply(await caller.waitReplyAsync(5_000));
  };
}

async function harness(
  options: {
    readonly parkInstall?: boolean;
    readonly projectPublication?: boolean;
    readonly projectFrame?: (frame: OwnerProjectVfsFrame) => void;
    readonly projectFatal?: (error: Error) => void;
    /** Each batch the guard is asked to admit, before it runs. */
    readonly guarded?: (intents: readonly VfsMutationIntent[]) => void;
  } = {},
) {
  const { vfs, fsSync } = createMemoryFs();
  fsSync.mkdirSync(`${ROOT}/node_modules/pkg`, { recursive: true });
  fsSync.writeFileSync(`${ROOT}/package.json`, enc.encode(PACKAGE_JSON));
  fsSync.writeFileSync(`${ROOT}/node_modules/pkg/index.js`, enc.encode('trusted'));
  fsSync.writeFileSync(`${ROOT}/before.txt`, enc.encode('before'));
  const {
    authority: owner,
    appliedMutations,
    installStampClaims,
  } = createOwnerVfsAuthorityComposition(fsSync, {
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

  let failTransitions = false;
  const transitionFailure = new Error('durable package transition failed');
  let releaseInstall!: () => void;
  let installStarted!: () => void;
  const installStart = new Promise<void>((resolve) => {
    installStarted = resolve;
  });
  const installGate = new Promise<void>((resolve) => {
    releaseInstall = resolve;
  });
  const packages = createPackageAcquisitionAuthority({
    stamps,
    stampTransition: {
      flush: async () => {
        if (failTransitions) throw transitionFailure;
        return { failures: [], total: 0 };
      },
    },
    adapter: {
      planSnapshotRestore: async () => ({ status: 'rejected', reason: 'unused' }),
      install: async () => {
        installStarted();
        if (options.parkInstall) await installGate;
        return {
          status: 'noop',
          packageJsonText: null,
          shadowPlan: planAppliedShadowSubstitutions([]),
        };
      },
      reset: async () => {},
      switchProject: async () => {},
    },
  });
  const mutations = mutationExecutor(packages);
  const projectVfs = options.projectPublication
    ? createWorkbenchProjectVfs({
        projectRoot: ROOT,
        publicRoot: '/home/project',
        authority: owner,
        appliedMutations,
        packageMutations: mutations,
        durability: 'ephemeral',
        emit: options.projectFrame ?? (() => {}),
        fatal: options.projectFatal ?? (() => {}),
      })
    : null;
  projectVfs?.publishSnapshot();
  const policy: VfsMutationGuard =
    projectVfs === null
      ? (intents, apply) => applyPackageAwareVfsMutations(mutations, ROOT, intents, apply)
      : createWorkbenchOwnerChildVfsMutationGuard({
          activeProject: () => ({ root: ROOT, vfs: projectVfs }),
        });
  const mutationGuard: VfsMutationGuard = (intents, apply) => {
    options.guarded?.(intents);
    return policy(intents, apply);
  };
  const dispatcher = new SyncRpcDispatcher({ pollIntervalMs: 60_000 });
  installOwnerSyncRuntimeHandlers(dispatcher, () => owner, mutationGuard);

  return {
    owner,
    stamps,
    packages,
    projectVfs,
    dispatcher,
    installStart,
    releaseInstall,
    failTransitions: () => {
      failTransitions = true;
    },
  };
}

async function expectUntrusted(
  stamps: Awaited<ReturnType<typeof harness>>['stamps'],
): Promise<void> {
  await expect(stamps.check({ root: ROOT, slug: PROJECT.slug })).resolves.not.toMatchObject({
    status: 'trusted',
  });
}

describe('owner sync runtime package mutation guard', () => {
  it('publishes a real child rename state before the sync-RPC success reply', async () => {
    const timeline: string[] = [];
    const frames: OwnerProjectVfsFrame[] = [];
    const { owner, dispatcher } = await harness({
      projectPublication: true,
      projectFrame: (frame) => {
        frames.push(frame);
        if (frame.type === 'workbench:project-vfs-state') timeline.push('project-state');
      },
    });

    const reply = await roundTrip(dispatcher, FS_METHODS.rename, {
      src: `${ROOT}/before.txt`,
      dst: `${ROOT}/after.txt`,
    }).then((value) => {
      timeline.push(value.ok ? 'rpc-success' : 'rpc-error');
      return value;
    });

    expect(reply).toEqual({ ok: true, value: null });
    expect(timeline).toEqual(['project-state', 'rpc-success']);
    expect(owner.existsSync(`${ROOT}/before.txt`)).toBe(false);
    expect(owner.readFileBytesSync(`${ROOT}/after.txt`)).toEqual(enc.encode('before'));
    expect(frames.find((frame) => frame.type === 'workbench:project-vfs-state')).toMatchObject({
      type: 'workbench:project-vfs-state',
      mutations: [
        {
          kind: 'rename',
          sourcePath: `${ROOT}/before.txt`,
          targetPath: `${ROOT}/after.txt`,
        },
      ],
    });
  });

  // Fault classes: observable-order + torn-state. Applied child bytes cannot
  // receive a success reply when their owner state failed to reach the page.
  it('returns an RPC error and fatally ends the owner when child state publication fails', async () => {
    const failure = new Error('child project state delivery failed');
    const timeline: string[] = [];
    let ownerFatal: Error | null = null;
    const { owner, dispatcher } = await harness({
      projectPublication: true,
      projectFrame: (frame) => {
        if (frame.type === 'workbench:project-vfs-state') {
          timeline.push('project-state-attempt');
          throw failure;
        }
        if (frame.type === 'workbench:project-vfs-fatal') timeline.push('project-fatal');
      },
      projectFatal: (error) => {
        ownerFatal = error;
        timeline.push('owner-fatal');
      },
    });

    const reply = await roundTrip(dispatcher, FS_METHODS.rename, {
      src: `${ROOT}/before.txt`,
      dst: `${ROOT}/after.txt`,
    }).then((value) => {
      timeline.push(value.ok ? 'rpc-success' : 'rpc-error');
      return value;
    });

    expect(reply).toMatchObject({ ok: false });
    expect(timeline).toEqual([
      'project-state-attempt',
      'project-fatal',
      'owner-fatal',
      'rpc-error',
    ]);
    expect(ownerFatal).toBe(failure);
    expect(owner.existsSync(`${ROOT}/before.txt`)).toBe(false);
    expect(owner.readFileBytesSync(`${ROOT}/after.txt`)).toEqual(enc.encode('before'));
  });

  it('fences a real child package.json write through package trust transition', async () => {
    const { owner, stamps, dispatcher } = await harness();
    const path = `${ROOT}/package.json`;
    const text = '{"name":"changed"}\n';

    const reply = await roundTrip(dispatcher, FS_METHODS.writeChunk, firstChunk(path, text));

    expect(reply).toEqual({ ok: true, value: null });
    expect(dec.decode(owner.readFileBytesSync(path))).toBe(text);
    await expectUntrusted(stamps);
  });

  // ADR-0307: a child write inside the tree is extraneous — it applies with no
  // trust transition, matching real npm/Node.
  it('applies a child node_modules write without any trust transition', async () => {
    const { owner, stamps, dispatcher } = await harness();
    const path = `${ROOT}/node_modules/pkg/index.js`;

    const reply = await roundTrip(dispatcher, FS_METHODS.writeChunk, firstChunk(path, 'changed'));

    expect(reply).toEqual({ ok: true, value: null });
    expect(dec.decode(owner.readFileBytesSync(path))).toBe('changed');
    await expect(stamps.check({ root: ROOT, slug: PROJECT.slug })).resolves.toMatchObject({
      status: 'trusted',
    });
  });

  it.each([
    ['rm', FS_METHODS.rm, { path: ROOT, recursive: true, force: false }, false, ROOT],
    ['rename', FS_METHODS.rename, { src: ROOT, dst: '/moved-workspace' }, true, '/moved-workspace'],
  ])(
    'revokes before an ancestor %s dispatched through the real owner handler',
    async (_label, method, payload, expectedExists, expectedPath) => {
      const { owner, stamps, dispatcher } = await harness();

      const reply = await roundTrip(dispatcher, method, payload);

      expect(reply).toEqual({ ok: true, value: null });
      expect(owner.existsSync(ROOT)).toBe(false);
      expect(owner.existsSync(expectedPath)).toBe(expectedExists);
      await expectUntrusted(stamps);
    },
  );

  it('leaves an unrelated child path synchronous with package trust unchanged', async () => {
    const { owner, stamps, dispatcher } = await harness();

    const reply = await roundTrip(
      dispatcher,
      FS_METHODS.writeChunk,
      firstChunk('/outside.txt', 'outside'),
    );

    expect(reply).toEqual({ ok: true, value: null });
    expect(dec.decode(owner.readFileBytesSync('/outside.txt'))).toBe('outside');
    await expect(stamps.check({ root: ROOT, slug: PROJECT.slug })).resolves.toMatchObject({
      status: 'trusted',
    });
  });

  it('parks an external child tree write behind an in-flight terminal install', async () => {
    const { owner, packages, dispatcher, installStart, releaseInstall } = await harness({
      parkInstall: true,
    });
    const install = packages.dispatch({
      type: 'terminal-install',
      project: PROJECT,
      argv: [],
    });
    await installStart;

    let writeSettled = false;
    const write = roundTrip(
      dispatcher,
      FS_METHODS.writeChunk,
      firstChunk(`${ROOT}/node_modules/pkg/index.js`, 'after-install'),
    ).then((reply) => {
      writeSettled = true;
      return reply;
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(writeSettled).toBe(false);
    expect(dec.decode(owner.readFileBytesSync(`${ROOT}/node_modules/pkg/index.js`))).toBe(
      'trusted',
    );

    releaseInstall();
    await expect(install).resolves.toBeUndefined();
    await expect(write).resolves.toEqual({ ok: true, value: null });
    expect(dec.decode(owner.readFileBytesSync(`${ROOT}/node_modules/pkg/index.js`))).toBe(
      'after-install',
    );
  });

  it('returns the exact revoke proof failure and never applies the ancestor rm', async () => {
    const { owner, dispatcher, failTransitions } = await harness();
    failTransitions();

    const reply = await roundTrip(dispatcher, FS_METHODS.rm, {
      path: ROOT,
      recursive: true,
      force: false,
    });

    expect(reply).toEqual({
      ok: false,
      error: {
        name: 'InstallStampAuthorityError',
        message: 'install-stamp revoke durability check failed',
        code: 'INSTALL_STAMP_REVOKE_UNPROVEN',
      },
    });
    expect(dec.decode(owner.readFileBytesSync(`${ROOT}/node_modules/pkg/index.js`))).toBe(
      'trusted',
    );
  });
});

it('serves fs by the paths of the store it was given, unrooted', async () => {
  const { fsSync: relay } = createMemoryFs();
  const child = '/private/project/child.mjs';
  relay.mkdirSync('/private/project', { recursive: true });
  relay.writeFileSync(child, enc.encode(''));
  const dispatcher = new SyncRpcDispatcher({ pollIntervalMs: 60_000 });
  installOwnerSyncRuntimeHandlers(dispatcher, () => relay);
  for (const [path, value] of [
    [child, true],
    ['/child.mjs', false],
  ] as const)
    await expect(roundTrip(dispatcher, 'fs.exists', { path })).resolves.toEqual({
      ok: true,
      value,
    });
});

it('denies direct child RPC writes to the owner twin cache and its commit record', async () => {
  const { owner, dispatcher } = await harness({ projectPublication: true });
  const dir = '/.twin+scope+@rollup+wasm-node@4.63.1';
  owner.mkdirSync(dir, { recursive: true });
  const file = `${dir}/.rifty-twin-ready.json`;
  owner.writeFileSync(file, enc.encode('verified'));
  const reply = await roundTrip(dispatcher, FS_METHODS.rename, {
    src: file,
    dst: `${dir}/elsewhere`,
  });
  expect(reply).toMatchObject({ ok: false, error: { code: 'EROFS' } });
  expect(owner.readFileBytesSync(file)).toEqual(enc.encode('verified'));
});

it('protects the twin cache when a child targets the memory store root', async () => {
  const { owner, dispatcher } = await harness({ projectPublication: true });
  const cache = '/.twin+scope+@rollup+wasm-node@4.63.1';
  owner.mkdirSync(cache, { recursive: true });
  const reply = await roundTrip(dispatcher, FS_METHODS.rm, {
    path: '/',
    recursive: true,
    force: false,
  });
  expect(reply).toMatchObject({ ok: false, error: { code: 'EROFS' } });
  expect(owner.existsSync(cache)).toBe(true);
});

describe('a read-only fs method: frameless, its reply the only destination', () => {
  afterAll(restoreErrorPrototype);

  async function project() {
    const fatal: Error[] = [];
    const frames: OwnerProjectVfsFrame[] = [];
    const guarded: (readonly VfsMutationIntent[])[] = [];
    const { owner, dispatcher } = await harness({
      projectPublication: true,
      projectFatal: (error) => fatal.push(error),
      projectFrame: (frame) => frames.push(frame),
      guarded: (intents) => guarded.push(intents),
    });
    owner.mkdirSync(`${ROOT}/dir`, {});
    owner.writeFileSync(`${ROOT}/dir/f`, enc.encode('f'));
    // Links stay unresolved in the store a caller reads (ADR-0596): every read through one fails.
    owner.symlinkSync('dir', `${ROOT}/through`);
    const sinks = () => ({
      fatal,
      fatalFrames: frames.filter((frame) => frame.type === 'workbench:project-vfs-fatal'),
      guarded,
    });
    return { owner, call: ringOf(dispatcher), sinks };
  }

  // The set itself: a method added to it gets its row.
  it.each([...FRAMELESS_FS_READS])('%s', async (method) => {
    const { owner, call, sinks } = await project();
    startCounting();
    const reply = await call(method, { path: `${ROOT}/through/f`, offset: 0, length: 1 });
    const owned = stopCounting();
    expect(reply).toEqual({
      ok: false,
      error: {
        name: 'VfsError',
        message: expect.any(String),
        code: 'ELINK',
        path: expect.any(String),
      },
    });
    expect(owned.framed).toBe(0);
    expect(owned.frameless).toBeGreaterThan(0);
    // Nothing but the reply saw it: no fatal edge, no fatal frame, no guarded batch, no failed persist.
    expect(sinks()).toEqual({ fatal: [], fatalFrames: [], guarded: [] });
    expect((await owner.flush?.())?.total ?? 0).toBe(0);
    // The ring and the project go on: a read, then a write the guard admits and publishes.
    await expect(call(FS_METHODS.stat, { path: `${ROOT}/dir/f` })).resolves.toMatchObject({
      ok: true,
    });
    await expect(call(FS_METHODS.mkdir, { path: `${ROOT}/after` })).resolves.toEqual({
      ok: true,
      value: null,
    });
    expect(owner.existsSync(`${ROOT}/after`)).toBe(true);
    expect(sinks()).toMatchObject({ fatal: [], fatalFrames: [], guarded: [[{ kind: 'mkdir' }]] });
  });

  it.each([
    ['mkdir of a present directory', FS_METHODS.mkdir, { path: `${ROOT}/dir` }, 'EEXIST'],
    ['rm of a missing name', FS_METHODS.rm, { path: `${ROOT}/nope` }, 'ENOENT'],
  ])('a mutating miss keeps its frames: %s', async (_name, method, payload, code) => {
    const { call } = await project();
    startCounting();
    const reply = await call(method, payload);
    const owned = stopCounting();
    expect(reply).toMatchObject({ ok: false, error: { code } });
    expect(owned).toMatchObject({ frameless: 0 });
    expect(owned.framed).toBeGreaterThan(0);
  });
});
