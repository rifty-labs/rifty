import { RegistryClient } from '@riftydev/npm-client';
import { Shell } from '@riftydev/shell';
import type { VfsMutationIntent } from '@riftydev/vfs';
import { LinkResolvingFsSync, MemoryFsSync, createMemoryFs } from '@riftydev/vfs/internal';
import { describe, expect, it, vi } from 'vitest';
import type { HostCommitRequest } from '../glue/owner-vfs-protocol.ts';
import { collectFileUpdate, collectSnapshot } from '../glue/vfs-snapshot-port.ts';
import { ClosedHandleError } from '../workbench/errors.ts';
import { SnapshotFs } from '../workbench/internal/snapshot-fs.ts';
import { inspectOwnerProjectVfsFrame } from '../workbench/project-vfs-protocol.ts';
import type {
  OwnerProjectVfsFrame,
  PageProjectVfsFrame,
} from '../workbench/project-vfs-protocol.ts';
import { createGuestLayout } from './guest-layout.ts';
import { type OwnerPackageConfig, createOwnerPackageState } from './owner-package-state.ts';
import { followingOwnerAuthority } from './owner-vfs-authority-view.ts';
import { createOwnerVfsAuthorityComposition } from './owner-vfs-authority.ts';
import { playgroundMutationIsDirty } from './playground-package-mutations.ts';
import { createProjectTerminalNamespace } from './project-terminal-namespace.ts';
import { createWorkbenchProjectVfs } from './workbench-project-vfs.ts';

const ROOT = '/.rifty/workbench/v2/projects/project-a/tree';
const OUTSIDE = '/.rifty/workbench/v2/projects/project-b/tree';
const OWNER_EPOCH = 'workbench-project-vfs-test';
const encoder = new TextEncoder();
const packageJson = '{"name":"project-a","version":"1.0.0"}\n';
const bootstrapConfig: OwnerPackageConfig['cfg'] = {
  runtime: 'node-cli',
  root: ROOT,
  entryPath: `${ROOT}/src/main.ts`,
  packageName: 'project-a',
  packageVersion: '1.0.0',
  installDeps: {},
  packageJson,
  seedFiles: {},
};
const packageConfig: OwnerPackageConfig = {
  cfg: bootstrapConfig,
  templateId: 'project-vfs-test',
  slug: 'project-a',
  fromScratch: true,
};

class FaultInjectableMemoryFsSync extends MemoryFsSync {
  #readdirFailure: Error | null = null;
  readonly contentReads: string[] = [];
  readonly directoryReads: string[] = [];

  override readFileBytesSync(path: string): Uint8Array {
    this.contentReads.push(path);
    return super.readFileBytesSync(path);
  }

  failNextReaddir(error: Error): void {
    this.#readdirFailure = error;
  }

  override readdirSync(path: string) {
    this.directoryReads.push(path);
    const failure = this.#readdirFailure;
    this.#readdirFailure = null;
    if (failure !== null) throw failure;
    return super.readdirSync(path);
  }
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function isPending<T>(promise: Promise<T>): Promise<boolean> {
  const marker = Symbol('pending');
  return (await Promise.race([promise, Promise.resolve(marker)])) === marker;
}

/** What `run` throws in its own turn: a refusal answers in the call's turn (ADR-0667). */
function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('expected a throw in the call turn');
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
}

function harness(
  fatal: (error: Error) => void = (error) => {
    throw error;
  },
  onEmit: (frame: OwnerProjectVfsFrame) => void = () => {},
  recordMutation: (
    kind: 'guest' | 'file',
    treeRevision: number,
    intents: readonly VfsMutationIntent[],
  ) => Promise<void> = async () => {},
) {
  const memory = createMemoryFs();
  const rawFs = new FaultInjectableMemoryFsSync(memory.backend);
  const { authority, appliedMutations, installStampClaims } = createOwnerVfsAuthorityComposition(
    rawFs,
    {
      ownerEpoch: OWNER_EPOCH,
      initialRoots: ['/'],
    },
  );
  authority.mkdirSync(`${ROOT}/src/nested`, { recursive: true });
  authority.writeFileSync(`${ROOT}/src/main.ts`, encoder.encode('old'));
  authority.writeFileSync(`${ROOT}/src/nested/child.ts`, encoder.encode('child'));
  authority.mkdirSync(OUTSIDE, { recursive: true });
  authority.writeFileSync(`${OUTSIDE}/secret.ts`, encoder.encode('outside'));

  const packageState = createOwnerPackageState({
    initial: packageConfig,
    vfs: memory.vfs,
    fsSync: followingOwnerAuthority(authority, new LinkResolvingFsSync(authority)),
    installStampClaims,
    flush: () => authority.flush(),
    nodeWorkerRuntimeEnv: {},
    log: () => {},
    registry: new RegistryClient({
      baseUrl: 'https://example.test/registry',
      fetch: async () => new Response('', { status: 599 }),
    }),
    resolverUrl: () => undefined,
    resolverBundleBaseUrl: () => undefined,
    resolverPin: () => undefined,
  });
  const emitted: OwnerProjectVfsFrame[] = [];
  const vfs = createWorkbenchProjectVfs({
    projectRoot: ROOT,
    publicRoot: '/home/project',
    authority,
    appliedMutations,
    packageMutations: packageState.mutations,
    durability: 'ephemeral',
    emit: (frame) => {
      emitted.push(frame);
      onEmit(frame);
    },
    recordMutationNow: recordMutation,
    fatal,
  });
  return {
    authority,
    installStampClaims,
    packageMutations: packageState.mutations,
    emitted,
    vfs,
    contentReads: rawFs.contentReads,
    directoryReads: rawFs.directoryReads,
    failNextReaddir: (error: Error) => rawFs.failNextReaddir(error),
  };
}

function writeRequest(
  operationId: string,
  path: string,
  expectedVersion: string | null,
): HostCommitRequest {
  return {
    kind: 'write',
    operationId,
    path,
    data: encoder.encode('new'),
    expectedVersion,
  };
}

describe('Workbench project VFS owner adapter', () => {
  it('publishes only the changed file and ancestor versions before each guest reply', async () => {
    const h = harness();
    const path = `${ROOT}/src/out.bin`;
    h.vfs.publishSnapshot();
    const chunk = new Uint8Array(64 * 1024);
    const expected = new Uint8Array(4 * chunk.length);
    for (let index = 0; index < 4; index++) {
      const fromTreeRevision = h.authority.treeRevision;
      h.contentReads.length = 0;
      h.directoryReads.length = 0;
      chunk.fill(index + 1);
      expected.set(chunk, index * chunk.length);
      await h.vfs.mutationGuard([{ kind: 'write', path }], () => {
        if (index === 0) h.authority.writeFileSync(path, chunk);
        else h.authority.writeFileRangeSync(path, chunk, null);
      });
      const size = (index + 1) * chunk.length;
      const inline = size <= 128 * 1024;
      expect(h.contentReads).toEqual(inline ? [path] : []);
      expect(h.directoryReads).toEqual([]);
      expect(h.emitted.at(-1)).toMatchObject({
        type: 'workbench:project-vfs-state',
        fromTreeRevision,
        mutations: [],
        frame: {
          treeRevision: h.authority.treeRevision,
          entries: [
            { path: `${ROOT}/src`, kind: 'dir', version: h.authority.versionOf(`${ROOT}/src`) },
            {
              path,
              kind: 'file',
              version: h.authority.versionOf(path),
              size,
              ...(inline ? { content: expected.slice(0, size) } : { contentOmitted: 'size-cap' }),
            },
          ],
        },
      });
    }
    expect(h.authority.readFileBytesSync(path)).toEqual(expected);
    await h.vfs.close();
  });

  it('notifies one publication seam for host, guest/package, and owner-applied revisions', async () => {
    const h = harness();
    const revisions: number[] = [];
    const unsubscribe = h.vfs.subscribeRevisions((treeRevision) => {
      revisions.push(treeRevision);
    });
    const path = `${ROOT}/src/main.ts`;

    h.vfs.publishSnapshot();

    const hostVersion = h.authority.versionOf(path);
    if (hostVersion === null) throw new Error('test version missing');
    await h.vfs.handleFrame({
      type: 'rifty:owner-vfs-commit',
      request: writeRequest('publication-host', path, hostVersion),
    });

    await h.vfs.mutationGuard([{ kind: 'write', path }], () => {
      h.authority.writeFileSync(path, encoder.encode('guest-or-package'));
    });

    h.authority.writeFileSync(path, encoder.encode('owner-applied'));
    await h.vfs.publicationBarrier();

    expect(revisions).toEqual([expect.any(Number), expect.any(Number), expect.any(Number)]);
    expect(revisions).toEqual([...revisions].sort((left, right) => left - right));
    expect(new Set(revisions).size).toBe(revisions.length);

    unsubscribe();
    h.authority.writeFileSync(path, encoder.encode('after-unsubscribe'));
    await h.vfs.publicationBarrier();
    expect(revisions).toHaveLength(3);
  });

  it('records file and guest mutations before their publication settles', async () => {
    const events: string[] = [];
    const recordMutation = vi.fn(async (kind: string, treeRevision: number) => {
      events.push(`dirty:${kind}:${String(treeRevision)}`);
    });
    const h = harness(undefined, (frame) => events.push(`emit:${frame.type}`), recordMutation);
    const path = `${ROOT}/src/main.ts`;
    const expectedVersion = h.authority.versionOf(path);
    if (expectedVersion === null) throw new Error('test version missing');
    h.vfs.publishSnapshot();
    events.splice(0);

    await h.vfs.handleFrame({
      type: 'rifty:owner-vfs-commit',
      request: writeRequest('dirty-file', path, expectedVersion),
    });
    const fileRevision = h.authority.treeRevision;
    expect(events).toEqual([
      `dirty:file:${String(fileRevision)}`,
      'emit:workbench:project-vfs-state',
      'emit:rifty:owner-vfs-commit-ack',
    ]);

    events.splice(0);
    await h.vfs.mutationGuard([{ kind: 'write', path }], () => {
      h.authority.writeFileSync(path, encoder.encode('guest'));
    });
    const guestRevision = h.authority.treeRevision;
    expect(events).toEqual([
      `dirty:guest:${String(guestRevision)}`,
      'emit:workbench:project-vfs-state',
    ]);
    expect(recordMutation).toHaveBeenCalledTimes(2);
  });

  // ADR-0414: VFS forwards facts; the companion retains ADR-0307 dirty exclusions.
  it('does not record extraneous node_modules writes as dirtying mutations', async () => {
    const events: string[] = [];
    const recordMutation = vi.fn(
      async (
        kind: 'file' | 'guest',
        treeRevision: number,
        intents: readonly VfsMutationIntent[],
      ) => {
        if (!playgroundMutationIsDirty(kind, intents)) return;
        events.push(`dirty:${kind}:${String(treeRevision)}`);
      },
    );
    const h = harness(undefined, (frame) => events.push(`emit:${frame.type}`), recordMutation);
    const dir = `${ROOT}/node_modules/.vite-temp`;
    const temp = `${dir}/vite.config.ts.timestamp-1.mjs`;
    h.vfs.publishSnapshot();
    events.splice(0);

    await h.vfs.mutationGuard(
      [
        { kind: 'mkdir', path: dir },
        { kind: 'write', path: temp },
      ],
      () => {
        h.authority.mkdirSync(dir, { recursive: true });
        h.authority.writeFileSync(temp, encoder.encode('export default {}'));
      },
    );
    expect(events).toEqual(['emit:workbench:project-vfs-state']);

    events.splice(0);
    await h.vfs.handleFrame({
      type: 'rifty:owner-vfs-commit',
      request: writeRequest('extraneous-host-write', temp, h.authority.versionOf(temp)),
    });
    expect(events).toEqual(['emit:workbench:project-vfs-state', 'emit:rifty:owner-vfs-commit-ack']);
    expect(h.emitted.at(-2)).toMatchObject({
      type: 'workbench:project-vfs-state',
      frame: collectSnapshot(h.authority, ROOT),
    });
    expect(recordMutation).toHaveBeenCalledTimes(2);
    expect(recordMutation.mock.calls[0]?.[2]).toEqual([
      { kind: 'mkdir', path: dir },
      { kind: 'write', path: temp },
    ]);

    events.splice(0);
    const src = `${ROOT}/src/main.ts`;
    await h.vfs.mutationGuard([{ kind: 'write', path: src }], () => {
      h.authority.writeFileSync(src, encoder.encode('guest'));
    });
    expect(recordMutation).toHaveBeenCalledTimes(3);
    expect(events[0]).toMatch(/^dirty:guest:/);
  });

  it('publishes only the active source tree and reads atomically without unrelated content', () => {
    const h = harness();

    h.vfs.publishSnapshot();
    expect(h.emitted[0]).toMatchObject({
      type: 'workbench:project-vfs-snapshot',
      frame: {
        type: 'snapshot',
        root: ROOT,
        ownerEpoch: OWNER_EPOCH,
        entries: expect.arrayContaining([
          expect.objectContaining({ path: `${ROOT}/src`, kind: 'dir' }),
          expect.objectContaining({ path: `${ROOT}/src/main.ts`, kind: 'file' }),
        ]),
      },
    });
    expect(JSON.stringify(h.emitted[0])).not.toContain(OUTSIDE);

    h.contentReads.length = 0;
    h.vfs.handleFrame({
      type: 'workbench:project-vfs-read-file',
      requestId: 'read-file-1',
      path: `${ROOT}/src/main.ts`,
    });
    expect(h.contentReads).toEqual([`${ROOT}/src/main.ts`]);
    expect(h.emitted.at(-1)).toEqual({
      type: 'workbench:project-vfs-read-file-result',
      requestId: 'read-file-1',
      ok: true,
      ownerEpoch: OWNER_EPOCH,
      treeRevision: h.authority.treeRevision,
      entry: {
        path: `${ROOT}/src/main.ts`,
        kind: 'file',
        size: 3,
        content: encoder.encode('old'),
        version: h.authority.versionOf(`${ROOT}/src/main.ts`),
      },
    });

    h.contentReads.length = 0;
    h.vfs.handleFrame({
      type: 'workbench:project-vfs-read-directory',
      requestId: 'read-dir-1',
      path: `${ROOT}/src`,
    });
    expect(h.contentReads).toEqual([]);
    expect(h.emitted.at(-1)).toEqual({
      type: 'workbench:project-vfs-read-directory-result',
      requestId: 'read-dir-1',
      ok: true,
      ownerEpoch: OWNER_EPOCH,
      treeRevision: h.authority.treeRevision,
      entries: [
        {
          path: `${ROOT}/src/nested`,
          kind: 'dir',
          size: 0,
          version: h.authority.versionOf(`${ROOT}/src/nested`),
        },
        {
          path: `${ROOT}/src/main.ts`,
          kind: 'file',
          size: 3,
          version: h.authority.versionOf(`${ROOT}/src/main.ts`),
        },
      ],
    });
  });

  it('runs one commit terminal and durability through existing authorities', async () => {
    const h = harness();
    const path = `${ROOT}/src/main.ts`;
    const expectedVersion = h.authority.versionOf(path);
    if (expectedVersion === null) throw new Error('test version missing');
    h.vfs.publishSnapshot();
    const baselineRevision = h.authority.treeRevision;

    await h.vfs.handleFrame({
      type: 'rifty:owner-vfs-commit',
      request: writeRequest('write-1', path, expectedVersion),
    });

    expect(h.authority.readFileBytesSync(path)).toEqual(encoder.encode('new'));
    const terminal = h.emitted.find((frame) => frame.type === 'rifty:owner-vfs-commit-ack');
    if (terminal?.type !== 'rifty:owner-vfs-commit-ack') {
      throw new Error('commit terminal missing');
    }
    expect(h.emitted.map((frame) => frame.type)).toEqual([
      'workbench:project-vfs-snapshot',
      'workbench:project-vfs-state',
      'rifty:owner-vfs-commit-ack',
    ]);
    expect(h.emitted[1]).toEqual({
      type: 'workbench:project-vfs-state',
      fromTreeRevision: baselineRevision,
      mutations: [],
      frame: collectSnapshot(h.authority, ROOT),
    });
    expect(terminal).toMatchObject({
      operationId: 'write-1',
      ok: true,
      ack: {
        ownerEpoch: OWNER_EPOCH,
        versions: [{ path, version: h.authority.versionOf(path) }],
      },
    });
    const flush = vi.spyOn(h.authority, 'flush');
    await h.vfs.handleFrame({
      type: 'rifty:owner-vfs-durability',
      barrierId: 'durability-1',
      ownerEpoch: OWNER_EPOCH,
      treeRevision: h.authority.treeRevision,
    });
    expect(flush).toHaveBeenCalledTimes(1);
    expect(h.emitted.at(-1)).toEqual({
      type: 'rifty:owner-vfs-durability-ack',
      barrierId: 'durability-1',
      ok: true,
      receipt: {
        ownerEpoch: OWNER_EPOCH,
        treeRevision: h.authority.treeRevision,
        durability: 'ephemeral',
      },
    });
  });

  // Fault class: torn-state. Once bytes apply, both snapshot construction and
  // state delivery failures must retain applied evidence and terminate the owner.
  it.each([
    {
      name: 'construction',
      inject(h: ReturnType<typeof harness>, failure: Error) {
        h.failNextReaddir(failure);
      },
    },
    {
      name: 'delivery',
      inject(h: ReturnType<typeof harness>, failure: Error) {
        vi.spyOn(h.emitted, 'push').mockImplementation((...frames) => {
          if (frames.some((frame) => frame.type === 'workbench:project-vfs-snapshot')) {
            throw failure;
          }
          return Array.prototype.push.apply(h.emitted, frames);
        });
      },
    },
  ])(
    'fatally rejects owner lifetime when initial snapshot $name fails',
    async ({ inject, name }) => {
      const failure = new Error(`initial snapshot ${name} failed`);
      let rejectOwnerLifetime = (_error: Error): void => {};
      const ownerLifetime = new Promise<never>((_resolve, reject) => {
        rejectOwnerLifetime = reject;
      });
      void ownerLifetime.catch(() => {});
      const h = harness((error) => rejectOwnerLifetime(error));
      inject(h, failure);

      expect(() => h.vfs.publishSnapshot()).toThrow(failure);
      expect(h.emitted).toEqual([
        {
          type: 'workbench:project-vfs-fatal',
          error: { name: 'Error', message: failure.message },
        },
      ]);
      await expect(ownerLifetime).rejects.toBe(failure);
      expect(() => h.vfs.handleFrame({ type: 'workbench:project-vfs-snapshot-request' })).toThrow(
        ClosedHandleError,
      );
    },
  );

  it('preserves the initial snapshot failure when fatal-frame delivery also fails', async () => {
    const failure = new Error('initial snapshot delivery failed');
    const fatalDeliveryFailure = new Error('fatal frame delivery failed');
    const attempted: OwnerProjectVfsFrame['type'][] = [];
    let rejectOwnerLifetime = (_error: Error): void => {};
    const ownerLifetime = new Promise<never>((_resolve, reject) => {
      rejectOwnerLifetime = reject;
    });
    void ownerLifetime.catch(() => {});
    const h = harness((error) => rejectOwnerLifetime(error));
    vi.spyOn(h.emitted, 'push').mockImplementation((...frames) => {
      for (const frame of frames) {
        attempted.push(frame.type);
        if (frame.type === 'workbench:project-vfs-snapshot') throw failure;
        if (frame.type === 'workbench:project-vfs-fatal') throw fatalDeliveryFailure;
      }
      return Array.prototype.push.apply(h.emitted, frames);
    });

    expect(() => h.vfs.publishSnapshot()).toThrow(failure);
    expect(attempted).toEqual(['workbench:project-vfs-snapshot', 'workbench:project-vfs-fatal']);
    await expect(ownerLifetime).rejects.toBe(failure);
    expect(() => h.vfs.handleFrame({ type: 'workbench:project-vfs-snapshot-request' })).toThrow(
      ClosedHandleError,
    );
  });

  it('preserves a semantic state failure when fatal-frame delivery also fails', async () => {
    const stateFailure = new Error('semantic state delivery failed');
    const fatalDeliveryFailure = new Error('semantic fatal delivery failed');
    const attempted: OwnerProjectVfsFrame['type'][] = [];
    const fatalFailures: Error[] = [];
    const h = harness((error) => fatalFailures.push(error));
    const path = `${ROOT}/src/main.ts`;
    h.vfs.publishSnapshot();
    vi.spyOn(h.emitted, 'push').mockImplementation((...frames) => {
      for (const frame of frames) {
        attempted.push(frame.type);
        if (frame.type === 'workbench:project-vfs-state') throw stateFailure;
        if (frame.type === 'workbench:project-vfs-fatal') throw fatalDeliveryFailure;
      }
      return Array.prototype.push.apply(h.emitted, frames);
    });

    const operation = Promise.resolve(
      h.vfs.mutationGuard([{ kind: 'replace', path }], () => {
        h.authority.writeFileSync(path, encoder.encode('replacement'));
      }),
    );

    await expect(operation).rejects.toBe(stateFailure);
    expect(attempted).toEqual(['workbench:project-vfs-state', 'workbench:project-vfs-fatal']);
    expect(fatalFailures).toEqual([stateFailure]);
  });

  it('aggregates an admitted mutation failure with a concurrent pump failure on close', async () => {
    const stateFailure = new Error('background state delivery failed');
    const fatalFailures: Error[] = [];
    let closing: Promise<void> | null = null;
    const h = harness((error) => {
      fatalFailures.push(error);
      closing = h.vfs.close();
      void closing.catch(() => {});
    });
    h.vfs.publishSnapshot();
    vi.spyOn(h.emitted, 'push').mockImplementation((...frames) => {
      if (frames.some((frame) => frame.type === 'workbench:project-vfs-state')) {
        throw stateFailure;
      }
      return Array.prototype.push.apply(h.emitted, frames);
    });

    // A package operation holds the FIFO: the failing mutation is admitted and queued behind it
    // (ADR-0667: an idle one would throw in its call's turn).
    const holderEntered = deferred<void>();
    const releaseHolder = deferred<void>();
    const holder = h.packageMutations.guardedMutation([], async () => {
      holderEntered.resolve();
      await releaseHolder.promise;
    });
    await holderEntered.promise;
    let applied = false;
    const reply = h.vfs.mutationGuard([{ kind: 'replace', path: 'relative' }], () => {
      applied = true;
    });
    expect(reply).toBeInstanceOf(Promise);
    const mutation = Promise.resolve(reply);
    h.authority.writeFileSync(`${ROOT}/src/background.ts`, encoder.encode('background'));
    releaseHolder.resolve();
    await holder;

    await vi.waitFor(() => expect(closing).not.toBeNull());
    const admittedClose = closing;
    if (admittedClose === null) throw new Error('fatal close was not admitted');
    const [mutationResult, closeResult] = await Promise.allSettled([mutation, admittedClose]);
    expect(mutationResult.status).toBe('rejected');
    if (mutationResult.status !== 'rejected') throw new Error('mutation unexpectedly fulfilled');
    expect(closeResult.status).toBe('rejected');
    if (closeResult.status !== 'rejected') throw new Error('close unexpectedly fulfilled');
    expect(closeResult.reason).toBeInstanceOf(AggregateError);
    expect((closeResult.reason as AggregateError).errors).toEqual([
      mutationResult.reason,
      stateFailure,
    ]);
    // Its own failure, after admission: not the closed owner refusing it.
    expect(String(mutationResult.reason)).toMatch(/absolute/);
    expect(applied).toBe(false);
    expect(fatalFailures).toEqual([stateFailure]);
  });

  // Fault class: torn-state. A queued source must recheck owner lifetime at
  // the shared package-FIFO head, before transitions or bytes can apply.
  it('fences a queued semantic mutation after state delivery becomes fatal', async () => {
    const stateFailure = new Error('semantic state delivery failed');
    const fatalFailures: Error[] = [];
    const h = harness((error) => fatalFailures.push(error));
    const triggerPath = `${ROOT}/src/trigger.ts`;
    const queuedPath = `${ROOT}/src/queued.ts`;
    const entered = deferred<void>();
    const release = deferred<void>();
    h.vfs.publishSnapshot();
    vi.spyOn(h.emitted, 'push').mockImplementation((...frames) => {
      if (frames.some((frame) => frame.type === 'workbench:project-vfs-state')) {
        throw stateFailure;
      }
      return Array.prototype.push.apply(h.emitted, frames);
    });

    const trigger = Promise.resolve(
      h.vfs.mutationGuard([{ kind: 'write', path: triggerPath }], async () => {
        h.authority.writeFileSync(triggerPath, encoder.encode('trigger'));
        entered.resolve();
        await release.promise;
      }),
    );
    await entered.promise;
    const queued = Promise.resolve(
      h.vfs.mutationGuard([{ kind: 'write', path: queuedPath }], () => {
        h.authority.writeFileSync(queuedPath, encoder.encode('queued'));
      }),
    );
    const results = Promise.allSettled([trigger, queued]);
    await settle();
    expect(await isPending(queued)).toBe(true);

    release.resolve();
    await expect(results).resolves.toEqual([
      { status: 'rejected', reason: stateFailure },
      { status: 'rejected', reason: stateFailure },
    ]);
    expect(h.authority.existsSync(queuedPath)).toBe(false);
    expect(h.emitted.at(-1)).toEqual({
      type: 'workbench:project-vfs-fatal',
      error: { name: 'Error', message: stateFailure.message },
    });
    expect(fatalFailures).toEqual([stateFailure]);
  });

  it('fences a queued host commit after state delivery becomes fatal', async () => {
    const stateFailure = new Error('host state delivery failed');
    const fatalFailures: Error[] = [];
    const h = harness((error) => fatalFailures.push(error));
    const triggerPath = `${ROOT}/src/trigger.ts`;
    const hostPath = `${ROOT}/src/main.ts`;
    const hostVersion = h.authority.versionOf(hostPath);
    if (hostVersion === null) throw new Error('test version missing');
    const entered = deferred<void>();
    const release = deferred<void>();
    h.vfs.publishSnapshot();
    vi.spyOn(h.emitted, 'push').mockImplementation((...frames) => {
      if (frames.some((frame) => frame.type === 'workbench:project-vfs-state')) {
        throw stateFailure;
      }
      return Array.prototype.push.apply(h.emitted, frames);
    });

    const trigger = Promise.resolve(
      h.vfs.mutationGuard([{ kind: 'write', path: triggerPath }], async () => {
        h.authority.writeFileSync(triggerPath, encoder.encode('trigger'));
        entered.resolve();
        await release.promise;
      }),
    );
    await entered.promise;
    const queued = Promise.resolve(
      h.vfs.handleFrame({
        type: 'rifty:owner-vfs-commit',
        request: writeRequest('post-fatal-host-write', hostPath, hostVersion),
      }),
    );
    const results = Promise.allSettled([trigger, queued]);
    await settle();
    expect(await isPending(queued)).toBe(true);

    release.resolve();
    await expect(results).resolves.toEqual([
      { status: 'rejected', reason: stateFailure },
      { status: 'rejected', reason: stateFailure },
    ]);
    expect(h.authority.readFileBytesSync(hostPath)).toEqual(encoder.encode('old'));
    expect(h.emitted.at(-1)).toEqual({
      type: 'workbench:project-vfs-fatal',
      error: { name: 'Error', message: stateFailure.message },
    });
    expect(fatalFailures).toEqual([stateFailure]);
  });

  it.each([
    {
      name: 'snapshot construction',
      inject(h: ReturnType<typeof harness>, failure: Error) {
        h.failNextReaddir(failure);
      },
    },
    {
      name: 'state delivery',
      inject(h: ReturnType<typeof harness>, failure: Error) {
        vi.spyOn(h.emitted, 'push').mockImplementation((...frames) => {
          if (frames.some((frame) => frame.type === 'workbench:project-vfs-state')) {
            throw failure;
          }
          return Array.prototype.push.apply(h.emitted, frames);
        });
      },
    },
  ])(
    'retains an applied NACK and fatally rejects owner lifetime after $name failure',
    async ({ inject, name }) => {
      const failure = new Error(`${name} failed`);
      let rejectOwnerLifetime = (_error: Error): void => {};
      const ownerLifetime = new Promise<never>((_resolve, reject) => {
        rejectOwnerLifetime = reject;
      });
      void ownerLifetime.catch(() => {});
      const h = harness((error) => rejectOwnerLifetime(error));
      const path = `${ROOT}/src/main.ts`;
      const expectedVersion = h.authority.versionOf(path);
      if (expectedVersion === null) throw new Error('test version missing');
      h.vfs.publishSnapshot();
      inject(h, failure);

      await expect(
        h.vfs.handleFrame({
          type: 'rifty:owner-vfs-commit',
          request: writeRequest(`failed-${name}`, path, expectedVersion),
        }),
      ).resolves.toBeUndefined();

      expect(h.authority.readFileBytesSync(path)).toEqual(encoder.encode('new'));
      expect(h.emitted.map((frame) => frame.type)).toEqual([
        'workbench:project-vfs-snapshot',
        'rifty:owner-vfs-commit-ack',
        'workbench:project-vfs-fatal',
      ]);
      expect(h.emitted[1]).toMatchObject({
        type: 'rifty:owner-vfs-commit-ack',
        operationId: `failed-${name}`,
        ok: false,
        error: { kind: 'error', name: 'Error', message: failure.message },
        applied: {
          operationId: `failed-${name}`,
          ownerEpoch: OWNER_EPOCH,
          treeRevision: h.authority.treeRevision,
          versions: [{ path, version: h.authority.versionOf(path) }],
        },
      });
      expect(h.emitted[2]).toEqual({
        type: 'workbench:project-vfs-fatal',
        error: { name: 'Error', message: failure.message },
      });
      await expect(ownerLifetime).rejects.toBe(failure);
      expect(() => h.vfs.handleFrame({ type: 'workbench:project-vfs-snapshot-request' })).toThrow(
        ClosedHandleError,
      );
    },
  );

  it('auto-publishes direct authority write, rename, and remove revisions through the journal', async () => {
    const h = harness();
    h.vfs.publishSnapshot();
    const baselineRevision = h.authority.treeRevision;
    const generated = `${ROOT}/src/generated.ts`;
    const moved = `${ROOT}/src/moved.ts`;

    h.authority.writeFileSync(generated, encoder.encode('generated'));
    const writeRevision = h.authority.treeRevision;
    await vi.waitFor(() => expect(h.emitted).toHaveLength(2));
    expect(h.emitted[1]).toEqual({
      type: 'workbench:project-vfs-state',
      fromTreeRevision: baselineRevision,
      mutations: [],
      frame: collectSnapshot(h.authority, ROOT),
    });

    h.authority.renameSync(generated, moved);
    const renameRevision = h.authority.treeRevision;
    await vi.waitFor(() => expect(h.emitted).toHaveLength(3));
    expect(h.emitted[2]).toEqual({
      type: 'workbench:project-vfs-state',
      fromTreeRevision: writeRevision,
      mutations: [
        {
          kind: 'rename',
          treeRevision: renameRevision,
          sourcePath: generated,
          targetPath: moved,
        },
      ],
      frame: collectSnapshot(h.authority, ROOT),
    });

    h.authority.rmSync(moved, { recursive: false });
    const removeRevision = h.authority.treeRevision;
    await vi.waitFor(() => expect(h.emitted).toHaveLength(4));
    expect(h.emitted[3]).toEqual({
      type: 'workbench:project-vfs-state',
      fromTreeRevision: renameRevision,
      mutations: [
        {
          kind: 'remove',
          treeRevision: removeRevision,
          path: moved,
          recursive: false,
        },
      ],
      frame: collectSnapshot(h.authority, ROOT),
    });
  });

  it('publishes the current revision at the barrier and emits nothing when already current', async () => {
    const h = harness();
    h.vfs.publishSnapshot();
    const baselineRevision = h.authority.treeRevision;

    await expect(h.vfs.publicationBarrier()).resolves.toBeUndefined();
    expect(h.emitted).toHaveLength(1);

    h.authority.writeFileSync(`${ROOT}/src/barrier.ts`, encoder.encode('barrier'));
    const targetRevision = h.authority.treeRevision;
    await expect(h.vfs.publicationBarrier()).resolves.toBeUndefined();
    expect(h.emitted).toEqual([
      {
        type: 'workbench:project-vfs-snapshot',
        frame: expect.objectContaining({ treeRevision: baselineRevision }),
      },
      {
        type: 'workbench:project-vfs-state',
        fromTreeRevision: baselineRevision,
        mutations: [],
        frame: collectSnapshot(h.authority, ROOT),
      },
    ]);
    expect(h.emitted[1]).toMatchObject({ frame: { treeRevision: targetRevision } });

    await expect(h.vfs.publicationBarrier()).resolves.toBeUndefined();
    expect(h.emitted).toHaveLength(2);
  });

  it('publishes exact applied replacement evidence before its mutation guard settles', async () => {
    const h = harness();
    const source = `${ROOT}/src/main.ts`;
    const metadata = `${ROOT}/.git/index`;
    h.vfs.publishSnapshot();
    const baselineRevision = h.authority.treeRevision;

    await expect(
      h.vfs.mutationGuard(
        [
          { kind: 'replace', path: ROOT },
          { kind: 'write', path: `${ROOT}/.git` },
        ],
        () => {
          h.authority.mkdirSync(`${ROOT}/.git`, { recursive: true });
          h.authority.writeFileSync(metadata, encoder.encode('metadata'));
          h.authority.writeFileSync(source, encoder.encode('replaced'));
          return 'applied';
        },
      ),
    ).resolves.toBe('applied');

    const finalRevision = h.authority.treeRevision;
    expect(h.emitted).toEqual([
      {
        type: 'workbench:project-vfs-snapshot',
        frame: expect.objectContaining({ treeRevision: baselineRevision }),
      },
      {
        type: 'workbench:project-vfs-state',
        fromTreeRevision: baselineRevision,
        mutations: [{ kind: 'reset', treeRevision: finalRevision, rootPath: source }],
        frame: collectSnapshot(h.authority, ROOT),
      },
    ]);

    const emittedBeforeNoop = h.emitted.length;
    // Nothing to record or publish: answered in the call's turn (ADR-0667).
    expect(h.vfs.mutationGuard([{ kind: 'replace', path: source }], () => 'noop')).toBe('noop');
    expect(h.authority.treeRevision).toBe(finalRevision);
    expect(h.emitted).toHaveLength(emittedBeforeNoop);
  });

  it('publishes partial replacement evidence before the mutation guard rejects', async () => {
    const timeline: string[] = [];
    const h = harness(undefined, (frame) => {
      if (frame.type === 'workbench:project-vfs-state') timeline.push('state');
    });
    const path = `${ROOT}/src/partial.ts`;
    const failure = new Error('replacement failed after applying bytes');
    h.vfs.publishSnapshot();
    const baselineRevision = h.authority.treeRevision;

    const operation = Promise.resolve(
      h.vfs.mutationGuard([{ kind: 'replace', path }], () => {
        h.authority.writeFileSync(path, encoder.encode('partial'));
        throw failure;
      }),
    ).catch((error: unknown) => {
      timeline.push('rejection');
      throw error;
    });

    await expect(operation).rejects.toBe(failure);
    expect(timeline).toEqual(['state', 'rejection']);
    expect(h.emitted.at(-1)).toEqual({
      type: 'workbench:project-vfs-state',
      fromTreeRevision: baselineRevision,
      mutations: [
        {
          kind: 'reset',
          treeRevision: h.authority.treeRevision,
          rootPath: path,
        },
      ],
      frame: collectSnapshot(h.authority, ROOT),
    });
  });

  // Fault class: quota-perm-fail × recoverable owner transaction publication.
  it('suppresses a recovered transaction revision instead of publishing tentative Files state', async () => {
    const h = harness();
    const path = `${ROOT}/src/main.ts`;
    const failure = new Error('archive durability failed; private recovery retained');
    h.vfs.publishSnapshot();
    const baseline = h.emitted[0];

    await expect(
      h.vfs.recoverableMutation([{ kind: 'replace', path }], async () => {
        h.authority.writeFileSync(path, encoder.encode('tentative'));
        h.authority.writeFileSync(path, encoder.encode('old'));
        return { status: 'recoverable-failure', error: failure };
      }),
    ).rejects.toBe(failure);
    await settle();

    expect(h.authority.readFileBytesSync(path)).toEqual(encoder.encode('old'));
    expect(h.emitted).toEqual([baseline]);

    // Recovery restored the bytes, but the page has not seen the replacement versions.
    const next = `${ROOT}/src/after.ts`;
    await h.vfs.mutationGuard([{ kind: 'write', path: next }], () =>
      h.authority.writeFileSync(next, encoder.encode('after')),
    );
    expect(h.emitted.at(-1)).toMatchObject({
      type: 'workbench:project-vfs-state',
      frame: collectSnapshot(h.authority, ROOT),
    });
    await h.vfs.close();
  });

  // Fault class: hidden-ack. A pre-arm private write advances the shared owner
  // revision but changes no Files byte: no frame; the next project write still
  // chains from the page's baseline and carries the whole truth.
  it('publishes nothing for a private prepare that fails before arming, then chains the next project write', async () => {
    const h = harness();
    const failure = new Error('archive stage persistence failed');
    const path = `${ROOT}/src/after.ts`;
    let applied = false;
    h.vfs.publishSnapshot();
    const baseline = h.emitted[0];
    const baselineRevision = h.authority.treeRevision;

    await expect(
      h.vfs.recoverableProjectReplace(
        () => {
          h.authority.writeFileSync('/archive-stage', encoder.encode('private'));
          throw failure;
        },
        () => {
          applied = true;
          return { status: 'committed', value: undefined };
        },
      ),
    ).rejects.toBe(failure);
    await settle();

    expect(applied).toBe(false);
    expect(h.authority.treeRevision).toBeGreaterThan(baselineRevision);
    expect(h.emitted).toEqual([baseline]);
    // Consumed, not only acknowledged: a barrier with nothing new settles, no protocol error.
    await h.vfs.publicationBarrier();
    expect(h.emitted).toEqual([baseline]);

    await h.vfs.mutationGuard([{ kind: 'write', path }], () => {
      h.authority.writeFileSync(path, encoder.encode('after'));
    });
    await settle();

    expect(h.emitted).toEqual([
      baseline,
      {
        type: 'workbench:project-vfs-state',
        fromTreeRevision: baselineRevision,
        mutations: [],
        frame: collectFileUpdate(h.authority, ROOT, path),
      },
    ]);
  });

  // Fault class: torn-state. Once a recoverable replacement is armed and has
  // applied effects, startup recovery is the only authority allowed to continue.
  it('fatally fences the owner immediately after an armed recoverable project replacement fails', async () => {
    const failure = new Error('armed archive replacement failed');
    const fatalFailures: Error[] = [];
    const timeline: string[] = [];
    const h = harness(
      (error) => {
        fatalFailures.push(error);
        timeline.push('fatal-callback');
      },
      (frame) => {
        if (frame.type === 'workbench:project-vfs-fatal') timeline.push('fatal-frame');
      },
    );
    const path = `${ROOT}/src/main.ts`;
    let continued = false;
    h.vfs.publishSnapshot();
    const baseline = h.emitted[0];

    const replacement = h.vfs
      .recoverableProjectReplace(
        () => {
          h.authority.mkdirSync('/archive-transaction', { recursive: true });
          h.authority.writeFileSync('/archive-transaction/phase', encoder.encode('promoting\n'));
        },
        () => {
          h.authority.writeFileSync(path, encoder.encode('tentative'));
          return { status: 'recoverable-failure', error: failure };
        },
      )
      .catch((error: unknown) => {
        timeline.push('rejection');
        throw error;
      });

    await expect(replacement).rejects.toBe(failure);
    expect(timeline).toEqual(['fatal-frame', 'fatal-callback', 'rejection']);
    expect(h.emitted).toEqual([
      baseline,
      {
        type: 'workbench:project-vfs-fatal',
        error: { name: 'Error', message: failure.message },
      },
    ]);
    expect(fatalFailures).toEqual([failure]);

    expect(
      thrown(() =>
        h.vfs.mutationGuard([{ kind: 'write', path }], () => {
          continued = true;
          h.authority.writeFileSync(path, encoder.encode('silently continued'));
        }),
      ),
    ).toBe(failure);
    expect(continued).toBe(false);
    expect(h.authority.readFileBytesSync(path)).toEqual(encoder.encode('tentative'));
  });

  // Fault class: torn-state × quota-perm-fail × observable-order. Arming
  // precedes the first possibly durable roll-forward marker effect.
  it('fatally fences when the project replacement point of no return fails durably', async () => {
    const failure = new Error('phase marker durability failed');
    const fatalFailures: Error[] = [];
    const timeline: string[] = [];
    const h = harness(
      (error) => {
        fatalFailures.push(error);
        timeline.push('fatal-callback');
      },
      (frame) => {
        if (frame.type === 'workbench:project-vfs-fatal') timeline.push('fatal-frame');
      },
    );
    const path = `${ROOT}/src/main.ts`;
    let continued = false;
    h.vfs.publishSnapshot();

    const replacement = h.vfs
      .recoverableProjectReplace(
        (armPointOfNoReturn) => {
          h.authority.mkdirSync('/archive-transaction', { recursive: true });
          armPointOfNoReturn();
          h.authority.writeFileSync('/archive-transaction/phase', encoder.encode('promoting\n'));
          throw failure;
        },
        () => ({ status: 'committed', value: undefined }),
      )
      .catch((error: unknown) => {
        timeline.push('rejection');
        throw error;
      });

    await expect(replacement).rejects.toBe(failure);
    expect(timeline).toEqual(['fatal-frame', 'fatal-callback', 'rejection']);
    expect(fatalFailures).toEqual([failure]);
    expect(
      thrown(() =>
        h.vfs.mutationGuard([{ kind: 'write', path }], () => {
          continued = true;
        }),
      ),
    ).toBe(failure);
    expect(continued).toBe(false);
  });

  // Fault class: torn-state × semantic scope/background publisher.
  it('does not publish a torn journal while a semantic replacement scope is active', async () => {
    const fatalFailures: Error[] = [];
    const h = harness((error) => fatalFailures.push(error));
    h.vfs.publishSnapshot();
    const baselineRevision = h.authority.treeRevision;

    const replaced = `${ROOT}/src/main.ts`;
    const releaseReplacement = deferred<void>();
    const replacementEntered = deferred<void>();
    // A background write before the scope opens; one after its call lands inside it (next row).
    const prior = `${ROOT}/src/prior.ts`;
    h.authority.writeFileSync(prior, encoder.encode('prior'));
    const replacement = Promise.resolve(
      h.vfs.mutationGuard([{ kind: 'replace', path: replaced }], async () => {
        h.authority.writeFileSync(replaced, encoder.encode('replaced'));
        replacementEntered.resolve();
        await releaseReplacement.promise;
        return 'applied';
      }),
    );
    await replacementEntered.promise;
    const replacementRevision = h.authority.treeRevision;

    await settle();
    expect(await isPending(replacement)).toBe(true);
    expect(fatalFailures).toEqual([]);
    expect(h.emitted).toHaveLength(1);

    releaseReplacement.resolve();
    await expect(replacement).resolves.toBe('applied');
    expect(h.emitted).toEqual([
      {
        type: 'workbench:project-vfs-snapshot',
        frame: expect.objectContaining({ treeRevision: baselineRevision }),
      },
      {
        type: 'workbench:project-vfs-state',
        fromTreeRevision: baselineRevision,
        mutations: [{ kind: 'reset', treeRevision: replacementRevision, rootPath: replaced }],
        frame: collectSnapshot(h.authority, ROOT),
      },
    ]);

    h.authority.writeFileSync(`${ROOT}/src/after.ts`, encoder.encode('after'));
    await vi.waitFor(() => expect(h.emitted).toHaveLength(3));
    expect(h.emitted.at(-1)).toEqual({
      type: 'workbench:project-vfs-state',
      fromTreeRevision: replacementRevision,
      mutations: [],
      frame: collectSnapshot(h.authority, ROOT),
    });
    expect(fatalFailures).toEqual([]);
  });

  // ADR-0667: an idle guard opens its scope in the call's turn, so an owner write issued after
  // the call while its async apply runs lands inside the scope.
  it.each(['applied', 'fails'] as const)(
    'publishes an owner write that lands inside an open guest scope with it, as ordinary (%s)',
    async (outcome) => {
      const fatalFailures: Error[] = [];
      const h = harness((error) => fatalFailures.push(error));
      h.vfs.publishSnapshot();
      const baselineRevision = h.authority.treeRevision;
      const replaced = `${ROOT}/src/main.ts`;
      const owner = `${ROOT}/src/owner.ts`;
      const release = deferred<void>();
      const failure = new Error('replacement failed');
      let replacedRevision = -1;
      const replacement = Promise.resolve(
        h.vfs.mutationGuard([{ kind: 'replace', path: replaced }], async () => {
          h.authority.writeFileSync(replaced, encoder.encode('replaced'));
          replacedRevision = h.authority.treeRevision;
          await release.promise;
          if (outcome === 'fails') throw failure;
          return 'applied';
        }),
      );
      h.authority.writeFileSync(owner, encoder.encode('owner'));
      const ownerRevision = h.authority.treeRevision;
      expect(ownerRevision).toBeGreaterThan(replacedRevision);
      await settle();
      expect(h.emitted).toHaveLength(1);

      release.resolve();
      if (outcome === 'fails') await expect(replacement).rejects.toBe(failure);
      else await expect(replacement).resolves.toBe('applied');
      // One frame from the baseline through the owner write: its reset names only the guest's
      // replaced endpoint; the owner write stays, ordinary, whether the guest's apply failed.
      expect(h.emitted.slice(1)).toEqual([
        {
          type: 'workbench:project-vfs-state',
          fromTreeRevision: baselineRevision,
          mutations: [{ kind: 'reset', treeRevision: replacedRevision, rootPath: replaced }],
          frame: collectSnapshot(h.authority, ROOT),
        },
      ]);
      expect((h.emitted[1] as { frame: { treeRevision: number } }).frame.treeRevision).toBe(
        ownerRevision,
      );
      expect(h.authority.readFileBytesSync(owner)).toEqual(encoder.encode('owner'));
      expect(fatalFailures).toEqual([]);
    },
  );

  // Fault class: torn-state × provenance-lie. A separately proven whole-tree
  // replacement is one reset, not its incidental delete/write sequence.
  it('publishes one root reset for an explicit whole-project replacement', async () => {
    const h = harness();
    h.vfs.publishSnapshot();
    const baselineRevision = h.authority.treeRevision;

    await h.vfs.recoverableProjectReplace(
      () => undefined,
      () => {
        h.authority.rmSync(`${ROOT}/src`, { recursive: true, force: true });
        h.authority.mkdirSync(`${ROOT}/src`, { recursive: true });
        h.authority.writeFileSync(`${ROOT}/src/main.ts`, encoder.encode('replacement'));
        return { status: 'committed', value: undefined };
      },
    );

    expect(h.emitted).toEqual([
      {
        type: 'workbench:project-vfs-snapshot',
        frame: expect.objectContaining({ treeRevision: baselineRevision }),
      },
      {
        type: 'workbench:project-vfs-state',
        fromTreeRevision: baselineRevision,
        mutations: [{ kind: 'reset', treeRevision: h.authority.treeRevision, rootPath: ROOT }],
        frame: collectSnapshot(h.authority, ROOT),
      },
    ]);
  });

  // Fault class: torn-state × semantic scope/external publication barrier.
  it('holds an external publication barrier until semantic evidence is finalized', async () => {
    const fatalFailures: Error[] = [];
    const h = harness((error) => fatalFailures.push(error));
    const path = `${ROOT}/src/main.ts`;
    h.vfs.publishSnapshot();
    const baselineRevision = h.authority.treeRevision;
    const entered = deferred<void>();
    const release = deferred<void>();
    const mutation = Promise.resolve(
      h.vfs.mutationGuard([{ kind: 'replace', path }], async () => {
        h.authority.writeFileSync(path, encoder.encode('barrier replacement'));
        entered.resolve();
        await release.promise;
        return 'applied';
      }),
    );
    await entered.promise;
    const replacementRevision = h.authority.treeRevision;

    const barrier = h.vfs.publicationBarrier();
    await settle();
    const barrierWasPending = await isPending(barrier);
    release.resolve();
    const [mutationResult, barrierResult] = await Promise.allSettled([mutation, barrier]);

    expect(barrierWasPending).toBe(true);
    expect(mutationResult).toEqual({ status: 'fulfilled', value: 'applied' });
    expect(barrierResult).toEqual({ status: 'fulfilled', value: undefined });
    expect(h.emitted).toEqual([
      {
        type: 'workbench:project-vfs-snapshot',
        frame: expect.objectContaining({ treeRevision: baselineRevision }),
      },
      {
        type: 'workbench:project-vfs-state',
        fromTreeRevision: baselineRevision,
        mutations: [{ kind: 'reset', treeRevision: replacementRevision, rootPath: path }],
        frame: collectSnapshot(h.authority, ROOT),
      },
    ]);
    expect(fatalFailures).toEqual([]);
  });

  // Fault class: concurrent-same-key × owner writer/SCM reader.
  it('gives a consistent read one FIFO slot between prior and later project mutations', async () => {
    const h = harness();
    const path = `${ROOT}/src/main.ts`;
    h.vfs.publishSnapshot();
    const firstEntered = deferred<void>();
    const releaseFirst = deferred<void>();
    const first = Promise.resolve(
      h.vfs.mutationGuard([{ kind: 'write', path }], async () => {
        h.authority.writeFileSync(path, encoder.encode('first'));
        firstEntered.resolve();
        await releaseFirst.promise;
      }),
    );
    await firstEntered.promise;

    const readEntered = deferred<void>();
    const releaseRead = deferred<void>();
    const read = h.vfs.readConsistent(async () => {
      readEntered.resolve();
      await releaseRead.promise;
      return new TextDecoder().decode(h.authority.readFileBytesSync(path));
    });
    await settle();
    expect(await isPending(read)).toBe(true);

    releaseFirst.resolve();
    await first;
    await readEntered.promise;
    const later = Promise.resolve(
      h.vfs.mutationGuard([{ kind: 'write', path }], () => {
        h.authority.writeFileSync(path, encoder.encode('later'));
      }),
    );
    await settle();
    expect(await isPending(later)).toBe(true);

    releaseRead.resolve();
    await expect(read).resolves.toBe('first');
    await later;
    expect(new TextDecoder().decode(h.authority.readFileBytesSync(path))).toBe('later');
  });

  // Fault class: starvation/unbounded-read. A barrier closes the admission gate
  // synchronously, so later mutation traffic cannot extend its wait forever.
  it('admits a publication barrier before a later long-running mutation', async () => {
    const h = harness();
    const path = `${ROOT}/src/main.ts`;
    h.vfs.publishSnapshot();
    const firstEntered = deferred<void>();
    const releaseFirst = deferred<void>();
    const first = Promise.resolve(
      h.vfs.mutationGuard([{ kind: 'write', path }], async () => {
        firstEntered.resolve();
        await releaseFirst.promise;
      }),
    );
    await firstEntered.promise;

    const readEntered = deferred<void>();
    const releaseRead = deferred<void>();
    const read = h.vfs.readConsistent(async () => {
      readEntered.resolve();
      await releaseRead.promise;
      return 'consistent';
    });
    const laterEntered = deferred<void>();
    const releaseLater = deferred<void>();
    const later = Promise.resolve(
      h.vfs.mutationGuard([{ kind: 'write', path }], async () => {
        laterEntered.resolve();
        await releaseLater.promise;
      }),
    );

    releaseFirst.resolve();
    await first;
    await readEntered.promise;
    // The read holds its slot: the later mutation, called before it ran, still waits.
    await settle();
    expect(await isPending(laterEntered.promise)).toBe(true);
    releaseRead.resolve();
    await expect(read).resolves.toBe('consistent');
    await laterEntered.promise;

    releaseLater.resolve();
    await later;
  });

  it('publishes a same-revision empty state before ACK for a host no-op', async () => {
    const h = harness();
    const path = `${ROOT}/src/main.ts`;
    const version = h.authority.versionOf(path);
    if (version === null) throw new Error('test version missing');
    h.vfs.publishSnapshot();
    const baselineRevision = h.authority.treeRevision;

    await h.vfs.handleFrame({
      type: 'rifty:owner-vfs-commit',
      request: {
        kind: 'rename',
        operationId: 'same-path-rename',
        sourcePath: path,
        targetPath: path,
        expectedSourceVersion: version,
        expectedTargetVersion: version,
      },
    });

    expect(h.authority.treeRevision).toBe(baselineRevision);
    expect(h.emitted).toEqual([
      {
        type: 'workbench:project-vfs-snapshot',
        frame: expect.objectContaining({ treeRevision: baselineRevision }),
      },
      {
        type: 'workbench:project-vfs-state',
        fromTreeRevision: baselineRevision,
        mutations: [],
        frame: collectSnapshot(h.authority, ROOT),
      },
      {
        type: 'rifty:owner-vfs-commit-ack',
        operationId: 'same-path-rename',
        ok: true,
        ack: {
          operationId: 'same-path-rename',
          ownerEpoch: OWNER_EPOCH,
          treeRevision: baselineRevision,
          versions: [{ path, version }],
        },
      },
    ]);
  });

  it('does not deadlock or skip a journal revision when a source barrier races a queued host commit', async () => {
    const h = harness();
    const hostPath = `${ROOT}/src/main.ts`;
    const hostVersion = h.authority.versionOf(hostPath);
    if (hostVersion === null) throw new Error('test version missing');
    h.vfs.publishSnapshot();
    const baselineRevision = h.authority.treeRevision;
    const hostCommit = Promise.resolve(
      h.vfs.handleFrame({
        type: 'rifty:owner-vfs-commit',
        request: writeRequest('queued-host-write', hostPath, hostVersion),
      }),
    );
    const source = `${ROOT}/src/nested/child.ts`;
    const target = `${ROOT}/src/direct-child.ts`;
    h.authority.renameSync(source, target);
    const directRevision = h.authority.treeRevision;
    const barrier = h.vfs.publicationBarrier();

    await expect(Promise.all([barrier, hostCommit])).resolves.toEqual([undefined, undefined]);

    const finalRevision = h.authority.treeRevision;
    const states = h.emitted.filter((frame) => frame.type === 'workbench:project-vfs-state');
    expect(finalRevision).toBe(directRevision + 1);
    expect(states.length).toBeGreaterThanOrEqual(1);
    let expectedFrom = baselineRevision;
    for (const state of states) {
      expect(state.fromTreeRevision).toBe(expectedFrom);
      expectedFrom = state.frame.treeRevision;
    }
    expect(expectedFrom).toBe(finalRevision);
    expect(states.flatMap((state) => state.mutations)).toEqual([
      {
        kind: 'rename',
        treeRevision: directRevision,
        sourcePath: source,
        targetPath: target,
      },
    ]);
    expect(states.at(-1)?.frame).toEqual(collectSnapshot(h.authority, ROOT));
    expect(h.emitted.at(-1)).toMatchObject({
      type: 'rifty:owner-vfs-commit-ack',
      operationId: 'queued-host-write',
      ok: true,
      ack: { treeRevision: finalRevision },
    });
    expect(h.emitted.some((frame) => frame.type === 'workbench:project-vfs-fatal')).toBe(false);
  });

  it('returns an exact read failure without making a second authority observation', () => {
    const h = harness();
    h.contentReads.length = 0;

    h.vfs.handleFrame({
      type: 'workbench:project-vfs-read-file',
      requestId: 'missing-file',
      path: `${ROOT}/missing.ts`,
    });

    expect(h.contentReads).toEqual([]);
    expect(h.emitted).toEqual([
      {
        type: 'workbench:project-vfs-read-file-result',
        requestId: 'missing-file',
        ok: false,
        error: {
          name: 'Error',
          message: `No file exists at ${ROOT}/missing.ts`,
        },
      },
    ]);
  });

  it.each([
    writeRequest('outside-write', `${OUTSIDE}/new.ts`, null),
    {
      kind: 'mkdir',
      operationId: 'outside-mkdir',
      path: `${ROOT}/../escaped`,
      expectedVersion: null,
    },
    {
      kind: 'remove',
      operationId: 'outside-remove',
      path: `${ROOT}-sibling`,
      expectedVersion: 'forged-version',
    },
    {
      kind: 'rename',
      operationId: 'outside-rename-source',
      sourcePath: `${OUTSIDE}/secret.ts`,
      targetPath: `${ROOT}/src/moved.ts`,
      expectedSourceVersion: 'forged-version',
      expectedTargetVersion: null,
    },
    {
      kind: 'rename',
      operationId: 'outside-rename-target',
      sourcePath: `${ROOT}/src/main.ts`,
      targetPath: `${OUTSIDE}/moved.ts`,
      expectedSourceVersion: 'forged-version',
      expectedTargetVersion: null,
    },
  ] satisfies readonly HostCommitRequest[])(
    'rejects an out-of-project $kind before mutation',
    (request) => {
      const h = harness();
      const revision = h.authority.treeRevision;

      expect(() => h.vfs.handleFrame({ type: 'rifty:owner-vfs-commit', request })).toThrow(
        TypeError,
      );
      expect(h.authority.treeRevision).toBe(revision);
      expect(h.authority.readFileBytesSync(`${OUTSIDE}/secret.ts`)).toEqual(
        encoder.encode('outside'),
      );
      expect(h.emitted).toEqual([]);
    },
  );

  it.each([
    {
      type: 'workbench:project-vfs-read-file',
      requestId: 'outside-file',
      path: `${OUTSIDE}/secret.ts`,
    },
    {
      type: 'workbench:project-vfs-read-directory',
      requestId: 'outside-dir',
      path: `${ROOT}/../escaped`,
    },
  ] satisfies readonly PageProjectVfsFrame[])(
    'rejects an out-of-project read before observing authority',
    (frame) => {
      const h = harness();
      h.contentReads.length = 0;

      expect(() => h.vfs.handleFrame(frame)).toThrow(TypeError);
      expect(h.contentReads).toEqual([]);
      expect(h.emitted).toEqual([]);
    },
  );

  // Fault class: torn-state × close during an admitted semantic mutation.
  it('joins an admitted semantic replacement through publication before close settles', async () => {
    const h = harness();
    const path = `${ROOT}/src/main.ts`;
    h.vfs.publishSnapshot();
    const baselineRevision = h.authority.treeRevision;
    const entered = deferred<void>();
    const release = deferred<void>();
    const mutation = Promise.resolve(
      h.vfs.mutationGuard([{ kind: 'replace', path }], async () => {
        h.authority.writeFileSync(path, encoder.encode('closing replacement'));
        entered.resolve();
        await release.promise;
        return 'applied';
      }),
    );
    await entered.promise;

    const closing = h.vfs.close();
    const closeWasPending = await isPending(closing);
    const revisionWhileClosing = h.authority.treeRevision;
    await expect(
      Promise.resolve().then(() =>
        h.vfs.mutationGuard([{ kind: 'replace', path }], () => {
          h.authority.writeFileSync(path, encoder.encode('late'));
        }),
      ),
    ).rejects.toBeInstanceOf(ClosedHandleError);
    expect(h.authority.treeRevision).toBe(revisionWhileClosing);

    release.resolve();
    const [mutationResult, closeResult] = await Promise.allSettled([mutation, closing]);
    expect(closeWasPending).toBe(true);
    expect(mutationResult).toEqual({ status: 'fulfilled', value: 'applied' });
    expect(closeResult).toEqual({ status: 'fulfilled', value: undefined });
    expect(h.emitted).toEqual([
      {
        type: 'workbench:project-vfs-snapshot',
        frame: expect.objectContaining({ treeRevision: baselineRevision }),
      },
      {
        type: 'workbench:project-vfs-state',
        fromTreeRevision: baselineRevision,
        mutations: [{ kind: 'reset', treeRevision: revisionWhileClosing, rootPath: path }],
        frame: collectSnapshot(h.authority, ROOT),
      },
    ]);
  });

  it('fences new frames synchronously and joins an admitted delayed commit through terminal delivery', async () => {
    const h = harness();
    const path = `${ROOT}/src/main.ts`;
    const expectedVersion = h.authority.versionOf(path);
    if (expectedVersion === null) throw new Error('test version missing');
    h.vfs.publishSnapshot();
    const baselineRevision = h.authority.treeRevision;
    const originalGuard = h.vfs;
    // A package operation holds the FIFO: the commit is admitted and delayed behind it (ADR-0667:
    // an idle one enters the FIFO in its call's turn).
    const holderEntered = deferred<void>();
    const releaseHolder = deferred<void>();
    const holder = h.packageMutations.guardedMutation([], async () => {
      holderEntered.resolve();
      await releaseHolder.promise;
    });
    await holderEntered.promise;

    const applying = Promise.resolve(
      originalGuard.handleFrame({
        type: 'rifty:owner-vfs-commit',
        request: writeRequest('delayed-write', path, expectedVersion),
      }),
    );
    const closing = originalGuard.close();

    expect(await isPending(closing)).toBe(true);
    expect(() =>
      originalGuard.handleFrame({ type: 'workbench:project-vfs-snapshot-request' }),
    ).toThrow(ClosedHandleError);
    expect(h.emitted).toHaveLength(1);
    releaseHolder.resolve();
    await holder;

    await expect(applying).resolves.toBeUndefined();
    await expect(closing).resolves.toBeUndefined();
    expect(h.authority.readFileBytesSync(path)).toEqual(encoder.encode('new'));
    expect(h.emitted.map((frame) => frame.type)).toEqual([
      'workbench:project-vfs-snapshot',
      'workbench:project-vfs-state',
      'rifty:owner-vfs-commit-ack',
    ]);
    expect(h.emitted[1]).toEqual({
      type: 'workbench:project-vfs-state',
      fromTreeRevision: baselineRevision,
      mutations: [],
      frame: collectSnapshot(h.authority, ROOT),
    });

    const outputCount = h.emitted.length;
    expect(() =>
      originalGuard.handleFrame({
        type: 'rifty:owner-vfs-commit',
        request: writeRequest('late-write', path, h.authority.versionOf(path)),
      }),
    ).toThrow(ClosedHandleError);
    await settle();
    expect(h.authority.readFileBytesSync(path)).toEqual(encoder.encode('new'));
    expect(h.emitted).toHaveLength(outputCount);
  });

  it('joins delayed durability ACK delivery before close resolves and rejects late barriers', async () => {
    const h = harness();
    const flushed = deferred<undefined>();
    vi.spyOn(h.authority, 'flush').mockImplementation(() => flushed.promise);

    const durability = Promise.resolve(
      h.vfs.handleFrame({
        type: 'rifty:owner-vfs-durability',
        barrierId: 'delayed-durability',
        ownerEpoch: OWNER_EPOCH,
        treeRevision: h.authority.treeRevision,
      }),
    );
    const closing = h.vfs.close();

    expect(await isPending(closing)).toBe(true);
    expect(h.emitted).toEqual([]);
    expect(() =>
      h.vfs.handleFrame({
        type: 'rifty:owner-vfs-durability',
        barrierId: 'late-durability',
        ownerEpoch: OWNER_EPOCH,
        treeRevision: h.authority.treeRevision,
      }),
    ).toThrow(ClosedHandleError);

    flushed.resolve(undefined);
    await expect(durability).resolves.toBeUndefined();
    await expect(closing).resolves.toBeUndefined();
    expect(h.emitted).toEqual([
      {
        type: 'rifty:owner-vfs-durability-ack',
        barrierId: 'delayed-durability',
        ok: true,
        receipt: {
          ownerEpoch: OWNER_EPOCH,
          treeRevision: h.authority.treeRevision,
          durability: 'ephemeral',
        },
      },
    ]);
    await settle();
    expect(h.emitted).toHaveLength(1);
  });
});

// Reach: a revision that changes no Files byte is consumed without a frame;
// every frame still chains from the page's last accepted revision.
describe('Workbench project VFS reaction reach', () => {
  const PRIVATE = '/.rifty/workbench/v2/projects/project-a/guest/tmp';
  const BURST = 100;

  function stateFrames(h: ReturnType<typeof harness>) {
    return h.emitted.filter((frame) => frame.type === 'workbench:project-vfs-state');
  }

  function burst(h: ReturnType<typeof harness>, dir: string, tag: string): void {
    for (let index = 0; index < BURST; index += 1) {
      h.authority.writeFileSync(`${dir}/${tag}-${String(index)}.js`, encoder.encode(tag));
    }
  }

  it.each([
    ['owner private area outside the tree', PRIVATE],
    ['project node_modules', `${ROOT}/node_modules/pkg`],
    ['project dist', `${ROOT}/dist/assets`],
    ['project .git', `${ROOT}/.git/objects/ab`],
  ])('publishes no frame for %s writes the snapshot never reads', async (_row, dir) => {
    const h = harness();
    h.authority.mkdirSync(dir, { recursive: true });
    h.vfs.publishSnapshot();
    const consumed: number[] = [];
    h.vfs.subscribeRevisions((treeRevision) => consumed.push(treeRevision));

    burst(h, dir, 'outside');
    await h.vfs.publicationBarrier();

    expect(h.emitted).toHaveLength(1);
    expect(consumed.at(-1)).toBe(h.authority.treeRevision);
    // Reopen: a fresh snapshot is the tree the page already holds.
    h.vfs.publishSnapshot();
    const reopened = h.emitted[1];
    expect(reopened).toMatchObject({ type: 'workbench:project-vfs-state', mutations: [] });
    const baselineFrame =
      h.emitted[0]?.type === 'workbench:project-vfs-snapshot' ? h.emitted[0].frame : null;
    expect(reopened?.type === 'workbench:project-vfs-state' ? reopened.frame : null).toEqual({
      ...baselineFrame,
      treeRevision: h.authority.treeRevision,
    });
  });

  it('publishes writes the snapshot reads: a non-excluded dot dir and an excluded dir appearing', async () => {
    const h = harness();
    h.vfs.publishSnapshot();

    h.authority.mkdirSync(`${ROOT}/.vite/deps`, { recursive: true });
    burst(h, `${ROOT}/.vite/deps`, 'vite');
    await h.vfs.publicationBarrier();
    h.authority.mkdirSync(`${ROOT}/node_modules`, { recursive: false });
    await h.vfs.publicationBarrier();

    const frames = stateFrames(h);
    expect(frames.length).toBeGreaterThanOrEqual(2);
    expect(frames.at(-1)).toMatchObject({ frame: collectSnapshot(h.authority, ROOT) });
    expect(frames.at(-1)?.frame).toMatchObject({ type: 'snapshot', nodeModulesPresent: true });
  });

  // Fault class: lost-update. A project write landing right behind an
  // unpublished burst carries the whole truth and chains from the baseline.
  it('publishes a project write right after an unpublished burst, chained from the baseline', async () => {
    const h = harness();
    h.authority.mkdirSync(PRIVATE, { recursive: true });
    h.vfs.publishSnapshot();
    const baselineRevision = h.authority.treeRevision;

    burst(h, PRIVATE, 'before');
    h.authority.writeFileSync(`${ROOT}/src/after.ts`, encoder.encode('after'));
    await h.vfs.publicationBarrier();

    expect(stateFrames(h)).toEqual([
      {
        type: 'workbench:project-vfs-state',
        fromTreeRevision: baselineRevision,
        mutations: [],
        frame: collectSnapshot(h.authority, ROOT),
      },
    ]);
  });

  // Fault class: lost-update × reorder. Interleaved bursts inside and outside
  // the snapshot lose nothing and keep the frame chain unbroken.
  it('keeps the frame chain whole across interleaved bursts', async () => {
    const h = harness();
    h.authority.mkdirSync(PRIVATE, { recursive: true });
    h.authority.mkdirSync(`${ROOT}/node_modules/pkg`, { recursive: true });
    h.vfs.publishSnapshot();
    const baseline = h.emitted[0];
    let accepted =
      baseline?.type === 'workbench:project-vfs-snapshot' ? baseline.frame.treeRevision : -1;

    for (let round = 0; round < 10; round += 1) {
      burst(h, PRIVATE, `private-${String(round)}`);
      h.authority.writeFileSync(`${ROOT}/src/round-${String(round)}.ts`, encoder.encode('src'));
      burst(h, `${ROOT}/node_modules/pkg`, `pkg-${String(round)}`);
      if (round % 3 === 0) await settle();
    }
    await h.vfs.publicationBarrier();

    for (const frame of stateFrames(h)) {
      expect(frame.fromTreeRevision).toBe(accepted);
      accepted = frame.frame.treeRevision;
    }
    expect(stateFrames(h).at(-1)?.frame).toEqual({
      ...collectSnapshot(h.authority, ROOT),
      treeRevision: accepted,
    });
    for (let round = 0; round < 10; round += 1) {
      expect(stateFrames(h).at(-1)?.frame.entries).toContainEqual(
        expect.objectContaining({ path: `${ROOT}/src/round-${String(round)}.ts` }),
      );
    }
  });

  // Links resolve before the owner records a write, so its reach is the real path.
  it('publishes a write reached through a link from outside the tree', async () => {
    const h = harness();
    h.authority.mkdirSync(PRIVATE, { recursive: true });
    h.authority.symlinkSync(`${ROOT}/src`, `${PRIVATE}/src-link`);
    h.vfs.publishSnapshot();
    const baselineRevision = h.authority.treeRevision;

    new LinkResolvingFsSync(h.authority).writeFileSync(
      `${PRIVATE}/src-link/linked.ts`,
      encoder.encode('linked'),
    );
    await h.vfs.publicationBarrier();

    expect(stateFrames(h)).toEqual([
      expect.objectContaining({ fromTreeRevision: baselineRevision }),
    ]);
    expect(stateFrames(h)[0]?.frame.entries).toContainEqual(
      expect.objectContaining({ path: `${ROOT}/src/linked.ts` }),
    );
  });

  // Fault class: torn-read. A consistent read behind an unpublished burst
  // observes the latest owner revision, not the last published one.
  it('gives a consistent read the latest owner revision after an unpublished burst', async () => {
    const h = harness();
    h.authority.mkdirSync(PRIVATE, { recursive: true });
    h.vfs.publishSnapshot();

    burst(h, PRIVATE, 'burst');
    const latest = h.authority.treeRevision;
    const observed = await h.vfs.readConsistent(() => ({
      revision: h.authority.treeRevision,
      bytes: new TextDecoder().decode(h.authority.readFileBytesSync(`${PRIVATE}/burst-99.js`)),
    }));

    expect(observed).toEqual({ revision: latest, bytes: 'burst' });
    expect(h.emitted).toHaveLength(1);
  });
});

// Oracle for "the frame would be byte-identical": every op × location the
// owner consumes without a frame leaves a forced frame unchanged (revision aside).
describe('Workbench project VFS reaction reach: byte-identity oracle', () => {
  const HOME = '/home/guest';
  const LOCATIONS: readonly (readonly [string, string])[] = [
    ['/tmp', '/tmp/rows'],
    ['$HOME', `${HOME}/.npm/rows`],
    ['node_modules', `${ROOT}/node_modules/rows`],
    ['dist', `${ROOT}/dist/rows`],
    ['.git', `${ROOT}/.git/rows`],
    ['.vite', `${ROOT}/.vite/rows`],
    ['src/node_modules', `${ROOT}/src/node_modules/rows`],
  ];
  type Fs = LinkResolvingFsSync;
  const OPS: readonly (readonly [string, (fs: Fs, dir: string) => void])[] = [
    ['write', (fs, dir) => fs.writeFileSync(`${dir}/new.js`, encoder.encode('n'))],
    ['overwrite', (fs, dir) => fs.writeFileSync(`${dir}/base.js`, encoder.encode('over'))],
    ['mkdir', (fs, dir) => fs.mkdirSync(`${dir}/sub/deeper`, { recursive: true })],
    ['chmod', (fs, dir) => fs.chmodSync(`${dir}/base.js`, 0o755)],
    ['utimes', (fs, dir) => fs.utimes(`${dir}/base.js`, 1_000, 2_000)],
    ['symlink', (fs, dir) => fs.symlinkSync('base.js', `${dir}/link.js`)],
    ['remove', (fs, dir) => fs.rmSync(`${dir}/base.js`, {})],
    ['remove -r', (fs, dir) => fs.rmSync(`${dir}/tree`, { recursive: true })],
    ['rename', (fs, dir) => fs.renameSync(`${dir}/base.js`, `${dir}/moved.js`)],
    ['cp -r', (fs, dir) => fs.cpSync(`${dir}/tree`, `${dir}/copy`, { recursive: true })],
  ];
  const digest = (h: ReturnType<typeof harness>): string =>
    JSON.stringify({ ...collectSnapshot(h.authority, ROOT), treeRevision: 0 }, (_key, value) =>
      value instanceof Uint8Array ? Array.from(value) : value,
    );
  const states = (h: ReturnType<typeof harness>) =>
    h.emitted.filter((frame) => frame.type === 'workbench:project-vfs-state');

  const rows = LOCATIONS.flatMap(([where, dir]) => OPS.map(([op, run]) => [where, op, dir, run]));
  it.each(rows as [string, string, string, (fs: Fs, dir: string) => void][])(
    '%s %s: no frame only when a forced frame is byte-identical',
    async (_where, _op, dir, run) => {
      const h = harness();
      const fs = new LinkResolvingFsSync(h.authority);
      fs.mkdirSync(`${dir}/tree/inner`, { recursive: true });
      fs.writeFileSync(`${dir}/base.js`, encoder.encode('base'));
      fs.writeFileSync(`${dir}/tree/inner/leaf.js`, encoder.encode('leaf'));
      h.vfs.publishSnapshot();
      await h.vfs.publicationBarrier();
      const framesBefore = states(h).length;
      const before = digest(h);

      run(fs, dir);
      await h.vfs.publicationBarrier();

      const published = states(h).length > framesBefore;
      if (!published) expect(digest(h)).toBe(before);
      else expect(states(h).at(-1)?.frame).toEqual(collectSnapshot(h.authority, ROOT));
    },
  );

  // The excluded directory itself: its appearance, removal and renames.
  const NM = `${ROOT}/node_modules`;
  const SPECIAL: readonly (readonly [string, (fs: Fs) => void, ((fs: Fs) => void)?])[] = [
    ['first mkdir node_modules', (fs) => fs.mkdirSync(NM, {})],
    [
      'rm -r node_modules',
      (fs) => fs.rmSync(NM, { recursive: true }),
      (fs) => fs.mkdirSync(NM, {}),
    ],
    [
      'rename node_modules away',
      (fs) => fs.renameSync(NM, `${ROOT}/nm-away`),
      (fs) => fs.mkdirSync(`${NM}/pkg`, { recursive: true }),
    ],
    [
      'rename node_modules back',
      (fs) => fs.renameSync(`${ROOT}/nm-away`, NM),
      (fs) => fs.mkdirSync(`${ROOT}/nm-away/pkg`, { recursive: true }),
    ],
    [
      'rename into node_modules from /tmp',
      (fs) => fs.renameSync('/tmp/pkg', `${NM}/pkg`),
      (fs) => {
        fs.mkdirSync(NM, {});
        fs.mkdirSync('/tmp/pkg', { recursive: true });
      },
    ],
    [
      'rename out of node_modules to /tmp',
      (fs) => fs.renameSync(`${NM}/pkg`, '/tmp/pkg'),
      (fs) => fs.mkdirSync(`${NM}/pkg`, { recursive: true }),
    ],
    ['node_modules link created', (fs) => fs.symlinkSync('/tmp', NM)],
    ['nested src/node_modules first mkdir', (fs) => fs.mkdirSync(`${ROOT}/src/node_modules`, {})],
    ['dist as a file', (fs) => fs.writeFileSync(`${ROOT}/dist`, encoder.encode('file'))],
  ];
  it.each(SPECIAL as [string, (fs: Fs) => void, ((fs: Fs) => void)?][])(
    '%s: no frame only when a forced frame is byte-identical',
    async (_row, run, setup) => {
      const h = harness();
      const fs = new LinkResolvingFsSync(h.authority);
      fs.mkdirSync('/tmp', { recursive: true });
      setup?.(fs);
      h.vfs.publishSnapshot();
      await h.vfs.publicationBarrier();
      const framesBefore = states(h).length;
      const before = digest(h);

      run(fs);
      await h.vfs.publicationBarrier();

      const published = states(h).length > framesBefore;
      if (!published) expect(digest(h)).toBe(before);
      else expect(states(h).at(-1)?.frame).toEqual(collectSnapshot(h.authority, ROOT));
    },
  );
});

describe('guest file publication against full collection', () => {
  it('reflects every update atomically, including aliases, size-cap crossings and gaps', async () => {
    const h = harness();
    const fs = new LinkResolvingFsSync(h.authority);
    const dir = `${ROOT}/src/nested`;
    const path = `${dir}/a.bin`;
    fs.symlinkSync('nested/a.bin', `${ROOT}/src/alias`);
    fs.mkdirSync(`${dir}/node_modules`, {});
    fs.mkdirSync(`${ROOT}/node_modules`, {});
    h.vfs.publishSnapshot();
    const mirror = new SnapshotFs(ROOT);
    mirror.bindOwner(OWNER_EPOCH);
    mirror.update(collectSnapshot(h.authority, ROOT));
    const observed: string[][] = [];
    mirror.subscribe(() => observed.push(mirror.readdirSync(dir).map((entry) => entry.name)));
    let previous = h.authority.treeRevision;
    const apply = async (target: string, bytes: Uint8Array, type = 'file-update') => {
      const count = h.emitted.length;
      await h.vfs.mutationGuard([{ kind: 'write', path: target }], () =>
        fs.writeFileSync(target, bytes),
      );
      expect(h.emitted).toHaveLength(count + 1);
      const state = inspectOwnerProjectVfsFrame(structuredClone(h.emitted.at(-1)));
      if (state.type !== 'workbench:project-vfs-state') throw new Error('missing state');
      expect(state.fromTreeRevision).toBe(previous);
      expect(state.frame.type).toBe(type);
      mirror.update(state.frame);
      previous = h.authority.treeRevision;
      const truth = collectSnapshot(h.authority, ROOT);
      const sorted = (view: SnapshotFs) =>
        view.entries().sort((a, b) => a.path.localeCompare(b.path));
      const expected = new SnapshotFs(ROOT);
      expected.bindOwner(OWNER_EPOCH);
      expected.update(truth);
      expect(sorted(mirror)).toEqual(sorted(expected));
      expect(mirror.nodeModulesPresent).toBe(expected.nodeModulesPresent);
      expect(observed.at(-1)).toEqual(expected.readdirSync(dir).map((entry) => entry.name));
    };
    await apply(path, encoder.encode('hello'));
    await apply(path, encoder.encode('hello'));
    await apply(`${ROOT}/src/alias`, new Uint8Array(131072).fill(42));
    await apply(path, new Uint8Array(131073));
    await apply(path, encoder.encode('small again'));
    await apply(`${dir}/A.bin`, encoder.encode('distinct'));
    expect(mirror.readFileBytesSync(`${ROOT}/src/alias`)).toEqual(encoder.encode('small again'));
    await apply(`${dir}/node_modules/private`, encoder.encode('hidden'), 'dir-versions');
    await h.vfs.mutationGuard([{ kind: 'write', path: `${ROOT}/node_modules/hidden` }], () =>
      fs.writeFileSync(`${ROOT}/node_modules/hidden`, encoder.encode('private')),
    );
    await apply(path, encoder.encode('after a hidden write'));
    await apply(path, encoder.encode('after an update'));
    expect(observed).toHaveLength(9);
    await h.vfs.close();
  });
});

// Unpacking a repository makes its directories one by one: each sent the page every file (ADR-0741).
describe('publication of one new entry', () => {
  const opened = () => {
    const h = harness();
    h.vfs.publishSnapshot();
    const mirror = new SnapshotFs(ROOT);
    mirror.bindOwner(OWNER_EPOCH);
    mirror.update(collectSnapshot(h.authority, ROOT));
    const apply = async (intent: VfsMutationIntent, mutate: () => void) => {
      const count = h.emitted.length;
      h.directoryReads.length = 0;
      await h.vfs.mutationGuard([intent], mutate);
      expect(h.emitted).toHaveLength(count + 1);
      const state = inspectOwnerProjectVfsFrame(structuredClone(h.emitted[count]));
      if (state.type !== 'workbench:project-vfs-state') throw new Error('missing state');
      const walked = h.directoryReads.includes(ROOT);
      mirror.update(state.frame);
      const expected = new SnapshotFs(ROOT);
      expected.bindOwner(OWNER_EPOCH);
      expected.update(collectSnapshot(h.authority, ROOT));
      expect(mirror.entries()).toEqual(expected.entries());
      expect(mirror.nodeModulesPresent).toBe(expected.nodeModulesPresent);
      for (const entry of expected.entries())
        if (entry.kind === 'dir')
          expect(mirror.readdirSync(entry.path)).toEqual(expected.readdirSync(entry.path));
      expect(mirror.readdirSync(ROOT)).toEqual(expected.readdirSync(ROOT));
      return { type: state.frame.type, paths: state.frame.entries.map((e) => e.path), walked };
    };
    return { h, fs: h.authority, apply };
  };
  const src = `${ROOT}/src`;
  const made = `${src}/made`;

  it('sends a new directory, a new link and what is made in them as themselves', async () => {
    const { h, fs, apply } = opened();
    const own = { type: 'file-update', walked: false };
    const mkdir = (path: string) =>
      apply({ kind: 'mkdir', path }, () => fs.mkdirSync(path, { recursive: true }));
    const link = (path: string, target: string) =>
      apply({ kind: 'symlink', path }, () => fs.symlinkSync(target, path));
    expect(await mkdir(`${ROOT}/top`)).toEqual({ ...own, paths: [`${ROOT}/top`] });
    expect(await mkdir(made)).toEqual({ ...own, paths: [src, made] });
    expect(await mkdir(`${made}/in`)).toEqual({ ...own, paths: [src, made, `${made}/in`] });
    expect(await link(`${made}/to`, 'in')).toEqual({ ...own, paths: [src, made, `${made}/to`] });
    // Metadata of either, once the page has it.
    expect(
      await apply({ kind: 'write', path: `${made}/in` }, () =>
        fs.utimes(`${made}/in`, 1_000, 1_000),
      ),
    ).toEqual({ ...own, paths: [src, made, `${made}/in`] });
    expect(
      await apply({ kind: 'write', path: `${made}/to` }, () =>
        fs.lutimesSync(`${made}/to`, 1_000, 1_000),
      ),
    ).toEqual({ ...own, paths: [src, made, `${made}/to`] });
    // A link is its own entry whatever it names: a directory, nothing, by the name of an excluded one.
    expect(await link(`${made}/node_modules`, 'gone')).toMatchObject(own);
    expect(
      await apply({ kind: 'write', path: `${made}/in/a` }, () =>
        fs.writeFileSync(`${made}/in/a`, encoder.encode('a')),
      ),
    ).toMatchObject(own);
    await h.vfs.close();
  });

  it('sends the full tree for a directory that holds something, or that the page leaves out', async () => {
    const { h, fs, apply } = opened();
    const full = { type: 'snapshot', walked: true };
    const mkdir = (path: string) =>
      apply({ kind: 'mkdir', path }, () => fs.mkdirSync(path, { recursive: true }));
    expect(await mkdir(`${made}/two/levels`)).toMatchObject(full);
    expect(await mkdir(`${src}/node_modules`)).toMatchObject(full);
    expect(await mkdir(`${ROOT}/dist`)).toMatchObject(full);
    // `made` is in the page's tree and is not empty.
    expect(
      await apply({ kind: 'write', path: made }, () => fs.utimes(made, 1_000, 1_000)),
    ).toMatchObject(full);
    await h.vfs.close();
  });

  it('matches full collection over random directories, links, files, moves and removals', async () => {
    const { h, fs, apply } = opened();
    let seed = 741;
    const random = (limit: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 2 ** 32) * limit);
    };
    const types = new Map<string, number>();
    for (let i = 0; i < 400; i++) {
      const held = collectSnapshot(fs, ROOT).entries;
      const dirs = [ROOT, ...held.filter((e) => e.kind === 'dir').map((e) => e.path)];
      const dir = dirs[random(dirs.length)] as string;
      const name = ['a', 'B', 'c', 'dist', 'node_modules'][random(5)] as string;
      const path = `${dir}/${name}`;
      const kind = random(4);
      let type: string;
      // A write of the store between two, read by the owner or not.
      fs.writeFileSync(`${OUTSIDE}/secret.ts`, encoder.encode(`${i}`));
      if (random(2)) await h.vfs.publicationBarrier();
      if (fs.versionOf(path) !== null) {
        const to = `${dir}/moved-${i}`;
        type = (
          random(2)
            ? await apply({ kind: 'rm', path }, () => fs.rmSync(path, { recursive: true }))
            : await apply({ kind: 'rename', sourcePath: path, targetPath: to }, () =>
                fs.renameSync(path, to),
              )
        ).type;
      } else if (kind === 0) {
        type = (
          await apply({ kind: 'write', path }, () => fs.writeFileSync(path, encoder.encode(path)))
        ).type;
      } else if (kind === 1) {
        type = (await apply({ kind: 'symlink', path }, () => fs.symlinkSync(`x${i}`, path))).type;
      } else {
        const made = random(4) ? path : `${path}/deep`;
        type = (
          await apply({ kind: 'mkdir', path: made }, () => fs.mkdirSync(made, { recursive: true }))
        ).type;
      }
      types.set(type, (types.get(type) ?? 0) + 1);
    }
    expect(types.get('file-update')).toBeGreaterThan(100);
    expect(types.get('snapshot')).toBeGreaterThan(50);
    await h.vfs.close();
  });

  it('refuses an update that leaves out a parent the page does not have', () => {
    const { h } = opened();
    const mirror = new SnapshotFs(ROOT);
    mirror.bindOwner(OWNER_EPOCH);
    const at = collectSnapshot(h.authority, ROOT);
    mirror.update(at);
    const dir = (path: string) => ({ path, kind: 'dir', size: 0, version: `new:${path}` }) as const;
    expect(() =>
      mirror.update({
        type: 'file-update',
        root: ROOT,
        ownerEpoch: OWNER_EPOCH,
        treeRevision: at.treeRevision + 1,
        entries: [dir(`${ROOT}/lost`), dir(`${ROOT}/lost/leaf`)],
      }),
    ).toThrow('conflicts');
    expect(mirror.existsSync(`${ROOT}/lost`)).toBe(false);
  });
});

describe('nested excluded directory publication', () => {
  const app = `${ROOT}/src`;
  const modules = `${app}/node_modules`;
  const path = `${modules}/x`;

  it.each(['recovered', 'failed recording', 'claim'] as const)(
    'publishes a complete snapshot for %s revisions',
    async (fault) => {
      const failure = new Error(fault);
      const h = harness(undefined, undefined, async () => {
        if (fault === 'failed recording') throw failure;
      });
      const fs = h.authority;
      fs.mkdirSync(modules, {});
      h.vfs.publishSnapshot();
      const fromTreeRevision = fs.treeRevision;
      const write = () => fs.writeFileSync(path, encoder.encode('new'));
      const intents = [{ kind: 'write', path }] as const;
      if (fault === 'recovered') {
        await expect(
          h.vfs.recoverableMutation(intents, () => {
            write();
            fs.rmSync(path, {});
            return { status: 'recoverable-failure', error: failure };
          }),
        ).rejects.toBe(failure);
      }
      if (fault === 'failed recording') {
        await expect(h.vfs.mutationGuard(intents, write)).rejects.toBe(failure);
        await h.vfs.publicationBarrier();
      } else if (fault === 'claim') {
        await h.vfs.mutationGuard(intents, () =>
          h.installStampClaims.write(app, encoder.encode('claim'), { mkdirTree: false }),
        );
      } else {
        expect(h.emitted).toHaveLength(1);
        await h.vfs.mutationGuard(intents, write);
      }
      expect(h.emitted.slice(1)).toEqual([
        {
          type: 'workbench:project-vfs-state',
          fromTreeRevision,
          mutations: [],
          frame: collectSnapshot(fs, ROOT),
        },
      ]);
      await h.vfs.close();
    },
  );

  // ADR-0741: an install writes its store and `app/node_modules` in turns.
  it.each(['read by the owner', 'not read yet'] as const)(
    'publishes only what changed past hidden revisions %s',
    async (when) => {
      const h = harness();
      const fs = h.authority;
      fs.mkdirSync(modules, {});
      fs.mkdirSync(`${ROOT}/node_modules`, {});
      h.vfs.publishSnapshot();
      h.contentReads.length = 0;
      h.directoryReads.length = 0;
      let fromTreeRevision = fs.treeRevision;
      for (const [target, type, entries] of [
        [path, 'dir-versions', [app]],
        [`${app}/main.ts`, 'file-update', [app, `${app}/main.ts`]],
        [`${modules}/y`, 'dir-versions', [app]],
      ] as const) {
        fs.writeFileSync(`${OUTSIDE}/secret.ts`, encoder.encode(target));
        fs.renameSync(`${OUTSIDE}/secret.ts`, `${OUTSIDE}/moved.ts`);
        fs.writeFileSync(`${ROOT}/node_modules/hidden`, encoder.encode(target));
        if (when === 'read by the owner') await h.vfs.publicationBarrier();
        await h.vfs.mutationGuard([{ kind: 'write', path: target }], () =>
          fs.writeFileSync(target, encoder.encode(target)),
        );
        const state = h.emitted.at(-1);
        if (state?.type !== 'workbench:project-vfs-state') throw new Error('missing state');
        expect(state).toMatchObject({ fromTreeRevision, mutations: [], frame: { type } });
        expect(state.frame.entries.map((entry) => entry.path)).toEqual(entries);
        fromTreeRevision = fs.treeRevision;
      }
      expect(h.emitted).toHaveLength(4);
      expect(h.directoryReads).not.toContain(ROOT);
      expect(h.contentReads).not.toContain(`${app}/nested/child.ts`);
      await h.vfs.close();
    },
  );

  // pnpm moves each package into place so; an open document of it hears of the move.
  it('publishes a move and a removal inside the excluded directory of the root as facts alone', async () => {
    const h = harness();
    const fs = h.authority;
    const stage = `${ROOT}/node_modules/.pnpm/a_stage`;
    const placed = `${ROOT}/node_modules/.pnpm/a`;
    fs.mkdirSync(stage, { recursive: true });
    fs.writeFileSync(`${stage}/index.js`, encoder.encode('a'));
    h.vfs.publishSnapshot();
    const mirror = new SnapshotFs(ROOT);
    mirror.bindOwner(OWNER_EPOCH);
    mirror.update(collectSnapshot(fs, ROOT));
    h.directoryReads.length = 0;
    const apply = async (intent: VfsMutationIntent, mutate: () => void, fact: object) => {
      const from = fs.treeRevision;
      await h.vfs.mutationGuard([intent], mutate);
      const state = inspectOwnerProjectVfsFrame(structuredClone(h.emitted.at(-1)));
      if (state.type !== 'workbench:project-vfs-state') throw new Error('missing state');
      expect(state).toMatchObject({
        fromTreeRevision: from,
        mutations: [fact],
        frame: { type: 'dir-versions', entries: [] },
      });
      mirror.update(state.frame);
      expect(h.directoryReads).not.toContain(ROOT);
    };
    await apply(
      { kind: 'rename', sourcePath: stage, targetPath: placed },
      () => fs.renameSync(stage, placed),
      { kind: 'rename', sourcePath: stage, targetPath: placed },
    );
    await apply({ kind: 'rm', path: placed }, () => fs.rmSync(placed, { recursive: true }), {
      kind: 'remove',
      path: placed,
      recursive: true,
    });
    const expected = new SnapshotFs(ROOT);
    expected.bindOwner(OWNER_EPOCH);
    expected.update(collectSnapshot(fs, ROOT));
    expect(mirror.entries()).toEqual(expected.entries());
    expect(mirror.nodeModulesPresent).toBe(true);
    // The directory itself is on the page.
    const modulesOfRoot = `${ROOT}/node_modules`;
    await h.vfs.mutationGuard([{ kind: 'rm', path: modulesOfRoot }], () =>
      fs.rmSync(modulesOfRoot, { recursive: true }),
    );
    expect(h.emitted.at(-1)).toMatchObject({ frame: { type: 'snapshot' } });
    await h.vfs.close();
  });

  it('publishes the full tree past hidden revisions behind a change nobody told of', async () => {
    const failure = new Error('recovered');
    const h = harness();
    const fs = h.authority;
    fs.mkdirSync(modules, {});
    h.vfs.publishSnapshot();
    const fromTreeRevision = fs.treeRevision;
    const intents = [{ kind: 'write', path }] as const;
    await expect(
      h.vfs.recoverableMutation(intents, () => {
        fs.writeFileSync(path, encoder.encode('tentative'));
        return { status: 'recoverable-failure', error: failure };
      }),
    ).rejects.toBe(failure);
    fs.writeFileSync(`${OUTSIDE}/secret.ts`, encoder.encode('hidden'));
    await h.vfs.publicationBarrier();
    const write = (text: string) =>
      h.vfs.mutationGuard(intents, () => fs.writeFileSync(path, encoder.encode(text)));
    await write('first');
    expect(h.emitted.slice(1)).toEqual([
      {
        type: 'workbench:project-vfs-state',
        fromTreeRevision,
        mutations: [],
        frame: collectSnapshot(fs, ROOT),
      },
    ]);
    // The page has it all again.
    await write('second');
    expect(h.emitted.at(-1)).toMatchObject({ frame: { type: 'dir-versions' } });
    await h.vfs.close();
  });

  it('publishes the full tree when the next admitted write overtakes failed recording', async () => {
    const failure = new Error('recording failed');
    const entered = deferred<void>();
    const release = deferred<void>();
    const h = harness(undefined, undefined, async (_kind, _revision, intents) => {
      if (intents.some((intent) => 'path' in intent && intent.path === path)) {
        throw failure;
      }
    });
    h.authority.mkdirSync(modules, {});
    h.vfs.publishSnapshot();
    const fromTreeRevision = h.authority.treeRevision;
    const write = (file: string) =>
      h.vfs.mutationGuard([{ kind: 'write', path: file }], async () => {
        h.authority.writeFileSync(file, encoder.encode(file));
        if (file === path) {
          entered.resolve();
          await release.promise;
        }
      });
    const first = write(path);
    await entered.promise;
    const second = write(`${modules}/y`);
    release.resolve();
    await expect(first).rejects.toBe(failure);
    await second;
    expect(h.emitted.slice(1)).toEqual([
      {
        type: 'workbench:project-vfs-state',
        fromTreeRevision,
        mutations: [],
        frame: collectSnapshot(h.authority, ROOT),
      },
    ]);
    await h.vfs.close();
  });

  it('matches full collection at every revision across mixed hidden and visible changes', async () => {
    const h = harness();
    const fs = new LinkResolvingFsSync(h.authority);
    const dist = `${app}/nested/dist`;
    const other = `${ROOT}/other/node_modules`;
    for (const dir of [modules, dist, other]) fs.mkdirSync(dir, { recursive: true });
    h.vfs.publishSnapshot();
    const mirror = new SnapshotFs(ROOT);
    mirror.bindOwner(OWNER_EPOCH);
    mirror.update(collectSnapshot(h.authority, ROOT));
    let revision = h.authority.treeRevision;
    mirror.subscribeRevisions((frame) => {
      revision = frame.treeRevision;
    });
    let hidden = async (): Promise<void> => {};
    const hide = () => hidden();
    const types: string[] = [];
    const apply = async (
      intents: readonly VfsMutationIntent[],
      mutate: () => void,
      failure?: string,
    ) => {
      const count = h.emitted.length;
      await hide();
      expect(h.emitted).toHaveLength(count);
      h.contentReads.length = 0;
      h.directoryReads.length = 0;
      const result = h.vfs.mutationGuard(intents, mutate);
      if (failure) await expect(result).rejects.toMatchObject({ code: failure });
      else await result;
      expect(h.emitted).toHaveLength(count + 1);
      const state = inspectOwnerProjectVfsFrame(structuredClone(h.emitted[count]));
      if (state.type !== 'workbench:project-vfs-state') throw new Error('missing state');
      expect(state.fromTreeRevision).toBe(revision);
      if (state.frame.type === 'dir-versions') {
        expect(h.directoryReads).not.toContain(ROOT);
        expect(h.contentReads).not.toContain(`${app}/nested/child.ts`);
      }
      mirror.update(state.frame);
      const full = collectSnapshot(h.authority, ROOT);
      expect(revision).toBe(full.treeRevision);
      const expected = new SnapshotFs(ROOT);
      expected.bindOwner(OWNER_EPOCH);
      expected.update(full);
      expect(mirror.entries()).toEqual(expected.entries());
      expect(mirror.nodeModulesPresent).toBe(full.nodeModulesPresent);
      types.push(state.frame.type);
      return state.frame;
    };

    const paths = [path, `${dist}/x`, `${other}/x`];
    const batch = await apply(
      paths.map((path) => ({ kind: 'write', path })),
      () => {
        for (const file of paths) fs.writeFileSync(file, encoder.encode('first'));
      },
    );
    expect(batch.type).toBe('dir-versions');
    expect(batch.entries.map((entry) => entry.path)).toEqual([
      app,
      `${app}/nested`,
      `${ROOT}/other`,
    ]);

    // The failed removal must not contribute an unchanged /other to the applied copy.
    const copied = `${dist}/copied`;
    const missing = `${other}/missing`;
    const partial = await apply(
      [
        { kind: 'copy', sourcePath: path, targetPath: copied },
        { kind: 'rm', path: missing },
      ],
      () => {
        fs.copyFileSync(path, copied);
        fs.rmSync(missing, {});
      },
      'ENOENT',
    );
    expect(partial.type).toBe('dir-versions');
    expect(partial.entries.map((entry) => entry.path)).toEqual([app, `${app}/nested`]);

    const remove = (path: string) =>
      apply([{ kind: 'rm', path }], () => fs.rmSync(path, { recursive: true }));
    const link = (path: string, target: string) =>
      apply([{ kind: 'symlink', path }], () => fs.symlinkSync(target, path));
    const write = (path: string) =>
      apply([{ kind: 'write', path }], () => fs.writeFileSync(path, encoder.encode(path)));
    await remove(other);
    expect((await remove(modules)).type).toBe('snapshot');
    expect(mirror.nodeModulesPresent).toBe(false);
    await link(modules, 'nested');
    expect(mirror.readlinkSync(modules)).toBe('nested');
    await write(`${modules}/visible`);
    await remove(modules);
    await write(modules);
    expect(mirror.readFileBytesSync(modules)).toEqual(encoder.encode(modules));
    await remove(modules);

    let seed = 611;
    const random = (limit: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 2 ** 32) * limit);
    };
    // Between any two: writes the page has no part of, read by the owner before the next one or not.
    const store = `${OUTSIDE}/store`;
    fs.mkdirSync(store, {});
    hidden = async () => {
      for (let left = random(4); left > 0; left--) {
        const file = `${store}/s${random(3)}`;
        if (random(3) === 0 && fs.existsSync(file)) fs.renameSync(file, `${store}/renamed`);
        else fs.writeFileSync(file, encoder.encode(`${left}`));
        if (random(2)) await h.vfs.publicationBarrier();
      }
    };
    types.length = 0;
    for (let i = 0; i < 400; i++) {
      const dirs = [modules, other, dist];
      const dir = dirs[random(dirs.length)] as string;
      const file = `${dir}/f${random(4)}`;
      const action = random(9);
      if (action === 8) {
        // Over the border, both ways.
        fs.writeFileSync(`${store}/crossing`, encoder.encode(`${i}`));
        const inside = `${fs.existsSync(dir) ? dir : app}/crossed`;
        for (const [sourcePath, targetPath] of [
          [`${store}/crossing`, inside],
          [inside, `${store}/crossing`],
        ] as const) {
          await apply([{ kind: 'rename', sourcePath, targetPath }], () =>
            fs.renameSync(sourcePath, targetPath),
          );
        }
      } else if (!fs.existsSync(dir)) {
        const frame = await apply([{ kind: 'mkdir', path: dir }], () => fs.mkdirSync(dir, {}));
        expect(frame.type).toBe('snapshot');
      } else if (action === 0) {
        expect((await remove(dir)).type).toBe('snapshot');
      } else if (action === 1 && !fs.existsSync(file)) {
        await link(file, `${app}/main.ts`);
      } else if (action === 2 && fs.existsSync(file)) {
        await remove(file);
      } else if (action <= 4 && fs.existsSync(file)) {
        const target = `${random(2) && fs.existsSync(dist) ? dist : app}/moved-${i}`;
        await apply([{ kind: 'rename', sourcePath: file, targetPath: target }], () =>
          fs.renameSync(file, target),
        );
      } else {
        await write(file);
      }
    }
    for (const type of ['dir-versions', 'file-update', 'snapshot']) expect(types).toContain(type);
    await h.vfs.close();
  });
});

it.each(['src/main.ts', '.git/index', '.git/HEAD'])(
  'refuses a contents write to %s when a producer omits preflight',
  async (name) => {
    const h = harness();
    h.authority.mkdirSync(`${ROOT}/.git`, {});
    h.vfs.publishSnapshot();
    const revision = h.authority.treeRevision;
    await expect(
      h.vfs.mutationGuard(
        [
          { kind: 'write', path: `${ROOT}/.git` },
          { kind: 'replace-contents', path: ROOT },
        ],
        () => h.authority.writeFileSync(`${ROOT}/${name}`, encoder.encode('early')),
      ),
    ).rejects.toThrow(/preflight/i);
    expect(h.authority.treeRevision).toBe(revision);
  },
);

function gitTerminal(h: ReturnType<typeof harness>) {
  const cwd = '/home/project';
  const ns = createProjectTerminalNamespace({
    layout: createGuestLayout(cwd, ROOT),
    fileSystem: h.authority,
    mutationGuard: h.vfs.mutationGuard,
    assertPortablePaths: (paths) => h.authority.assertPortablePaths(paths),
  });
  const shell = new Shell({
    cwd,
    fileSystem: ns.fileSystem,
    mutationGuard: ns.mutationGuard,
    assertPortablePaths: ns.assertPortablePaths,
    env: {
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
  return { shell, fs: ns.fileSystem, cwd };
}

// git 2.56.1 writes through no link of a directory: its own answer comes before the guard's.
it.each([
  ['node_modules', '/home/project/node_modules/.rifty-install-stamp.json'],
  ['z', "error: affected file 'z/.rifty-install-stamp.json' is beyond a symbolic link"],
])('keeps the stamp from a patch that names it below %s', async (dir, said) => {
  const h = harness();
  h.vfs.publishSnapshot();
  const { shell, fs, cwd } = gitTerminal(h);
  expect((await shell.run('git init')).exitCode).toBe(0);
  fs.mkdirSync(`${cwd}/node_modules`, {});
  fs.symlinkSync('node_modules', `${cwd}/z`);
  const path = `${dir}/.rifty-install-stamp.json`;
  fs.writeFileSync(
    `${cwd}/p`,
    encoder.encode(
      [
        'diff --git a/a b/a',
        'new file mode 100644',
        '--- /dev/null',
        '+++ b/a',
        '@@ -0,0 +1 @@',
        '+first',
        `diff --git a/${path} b/${path}`,
        'new file mode 100644',
        '--- /dev/null',
        `+++ b/${path}`,
        '@@ -0,0 +1 @@',
        '+incoming',
        '',
      ].join('\n'),
    ),
  );
  const result = await shell.run('git apply p');
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr).toContain(said);
  expect(fs.existsSync(`${cwd}/a`)).toBe(false);
  expect(fs.existsSync(`${cwd}/node_modules/.rifty-install-stamp.json`)).toBe(false);
});

it('a failed contents operation with only a claim transition does not mark the project dirty', async () => {
  const recorded: number[] = [];
  const h = harness(undefined, undefined, async (_, revision) => {
    recorded.push(revision);
  });
  h.authority.mkdirSync(`${ROOT}/node_modules`, {});
  h.installStampClaims.write(ROOT, encoder.encode('invalid'), { mkdirTree: false });
  h.vfs.publishSnapshot();
  const before = h.emitted.length;
  await expect(
    h.vfs.mutationGuard([{ kind: 'replace-contents', path: ROOT }], async (check) => {
      if (!check) throw new Error('Missing preflight');
      await check([`${ROOT}/package.json`]);
      throw new Error('conflict');
    }),
  ).rejects.toThrow('conflict');
  expect(h.installStampClaims.read(ROOT)).toBeNull();
  expect(recorded).toEqual([]);
  expect(h.emitted.length).toBe(before);
});

// git 2.56.1 takes a link for a file that holds its target: the patch fails and nothing is written.
it.each([
  ['package.json', 0, '{"name":"updated"}\n'],
  ['alias', 1, '{}\n'],
])('a patch of the manifest by the name %s', async (name, code, manifest) => {
  const h = harness();
  h.vfs.publishSnapshot();
  const { shell, fs, cwd } = gitTerminal(h);
  expect((await shell.run('git init')).exitCode).toBe(0);
  fs.mkdirSync(`${cwd}/node_modules`, {});
  fs.writeFileSync(`${cwd}/package.json`, encoder.encode('{}\n'));
  fs.symlinkSync('package.json', `${cwd}/alias`);
  h.installStampClaims.write(ROOT, encoder.encode('invalid'), { mkdirTree: false });
  fs.writeFileSync(
    `${cwd}/p`,
    encoder.encode(
      `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1 +1 @@\n-{}\n+{"name":"updated"}\n`,
    ),
  );
  const result = await shell.run('git apply p');
  expect(result.exitCode, result.stderr).toBe(code);
  expect(fs.readFileBytesSync(`${cwd}/package.json`)).toEqual(encoder.encode(manifest));
  expect(fs.lstatSync(`${cwd}/alias`).isSymbolicLink).toBe(true);
  expect(h.installStampClaims.read(ROOT)).toEqual(code ? encoder.encode('invalid') : null);
});

it.each(['restore --source HEAD -- package.json missing', 'checkout -- node_modules'])(
  'keeps the claim on an unmatched path in %s',
  async (cmd) => {
    const h = harness();
    h.vfs.publishSnapshot();
    const { shell, fs, cwd } = gitTerminal(h);
    fs.writeFileSync(`${cwd}/package.json`, encoder.encode('{}\n'));
    for (const command of ['git init', 'git add package.json', 'git commit -m base']) {
      const result = await shell.run(command);
      expect(result.exitCode, result.stderr).toBe(0);
    }
    fs.mkdirSync(`${cwd}/node_modules`, {});
    h.installStampClaims.write(ROOT, encoder.encode('invalid'), { mkdirTree: false });
    const result = await shell.run(`git ${cmd}`);
    expect(result.stderr).toContain('pathspec');
    expect(h.installStampClaims.read(ROOT)).toEqual(encoder.encode('invalid'));
  },
);

it('keeps two terminals serialized after a conflicting merge', async () => {
  const h = harness();
  h.vfs.publishSnapshot();
  const { shell, fs, cwd } = gitTerminal(h);
  const second = gitTerminal(h).shell;
  const write = (value: string) => fs.writeFileSync(`${cwd}/file`, encoder.encode(value));
  const run = async (command: string) => {
    const result = await shell.run(`git ${command}`);
    expect(result.exitCode, result.stderr).toBe(0);
  };
  await run('init');
  write('base\n');
  await run('add file');
  await run('commit -m base');
  await run('checkout -b feature');
  write('feature\n');
  await run('add file');
  await run('commit -m feature');
  await run('switch main');
  write('main\n');
  await run('add file');
  await run('commit -m main');
  const conflict = await shell.run('git merge feature');
  expect(conflict.exitCode).not.toBe(0);
  expect(conflict.stderr).toMatch(/conflict/i);
  expect(fs.readFileBytesSync(`${cwd}/file`)).toEqual(encoder.encode('main\n'));
  const results = await Promise.all([
    shell.run('git switch feature'),
    second.run('git switch main'),
  ]);
  for (const result of results) expect(result.exitCode, result.stderr).toBe(0);
  expect(fs.readFileBytesSync(`${cwd}/file`)).toEqual(encoder.encode('main\n'));
  expect((await second.run('git branch')).stdout).toContain('* main');
});

// Declared gap (backlog `shell/git-ignore-matching`): git replaces ignored node_modules without
// `-f` too (`git`); rifty refuses and touches no file (`rifty`).
// The stamp goes either way: it is dropped when git names the paths, before it can refuse.
const REPLACED = { a: 'old', installed: false, stamp: false };
const REFUSED = { a: 'new', installed: true, stamp: false };
it.each([
  { command: 'checkout -f old', git: REPLACED, rifty: REPLACED },
  { command: 'checkout old', git: REPLACED, rifty: REFUSED },
  { command: 'checkout -b n old', git: REPLACED, rifty: REFUSED },
])(
  'git $command over ignored node_modules: an install stamp never outlives the files',
  async ({ command, git, rifty }) => {
    const h = harness();
    h.vfs.publishSnapshot();
    const { shell, fs, cwd } = gitTerminal(h);
    const run = async (line: string) => {
      const result = await shell.run(`git ${line}`);
      expect(result.exitCode, result.stderr).toBe(0);
    };
    await run('init');
    fs.writeFileSync(`${cwd}/a`, encoder.encode('old'));
    fs.writeFileSync(`${cwd}/node_modules`, encoder.encode('a file once'));
    await run('add a node_modules');
    await run('commit -m old');
    await run('tag old');
    await run('rm node_modules');
    fs.writeFileSync(`${cwd}/a`, encoder.encode('new'));
    fs.writeFileSync(`${cwd}/.gitignore`, encoder.encode('node_modules'));
    await run('add a .gitignore');
    await run('commit -m new');
    fs.mkdirSync(`${cwd}/node_modules/dep`, { recursive: true });
    fs.writeFileSync(`${cwd}/node_modules/dep/index.js`, encoder.encode('installed'));
    h.installStampClaims.write(ROOT, encoder.encode('stamp'), { mkdirTree: false });
    const state = () => ({
      a: new TextDecoder().decode(fs.readFileBytesSync(`${cwd}/a`)),
      installed: fs.existsSync(`${cwd}/node_modules/dep/index.js`),
      stamp: h.installStampClaims.read(ROOT) !== null,
    });
    const result = await shell.run(`git ${command}`);
    expect(result.exitCode, result.stderr).toBe(rifty === git ? 0 : 1);
    if (rifty !== git) {
      expect(result.stderr).toContain('would lose untracked files in them:\n\tnode_modules\n');
    }
    expect(state()).toEqual(rifty);
    if (rifty !== git) await run('checkout -f old');
    expect(state()).toEqual(git);
    expect(fs.readFileBytesSync(`${cwd}/node_modules`)).toEqual(encoder.encode('a file once'));
  },
);

it('checks an alias below a directory also named in the tree union', async () => {
  const h = harness();
  h.vfs.publishSnapshot();
  const { shell, fs, cwd } = gitTerminal(h);
  const first = `${cwd}/00-first`;
  const dir = `${cwd}/a`;
  const child = `${dir}/b`;
  const stamp = '.rifty-install-stamp.json';
  const run = async (line: string) => {
    const result = await shell.run(line);
    expect(result.exitCode, result.stderr).toBe(0);
  };
  await run('git init');
  fs.writeFileSync(first, encoder.encode('target'));
  fs.writeFileSync(dir, encoder.encode('file'));
  await run('git add 00-first a');
  await run('git commit -m base');
  await run('git checkout -b current');
  await run('git rm a');
  fs.mkdirSync(child, { recursive: true });
  fs.writeFileSync(`${child}/${stamp}`, encoder.encode('tracked'));
  fs.writeFileSync(first, encoder.encode('current'));
  await run(`git add 00-first a/b/${stamp}`);
  await run('git commit -m current');
  fs.rmSync(child, { recursive: true });
  fs.mkdirSync(`${cwd}/node_modules`, {});
  fs.symlinkSync('../node_modules', child);
  h.installStampClaims.write(ROOT, encoder.encode('stamp'), { mkdirTree: false });
  const index = fs.readFileBytesSync(`${cwd}/.git/index`).slice();
  const result = await shell.run('git reset --hard main');
  expect(result.stderr).toContain(`${cwd}/node_modules/${stamp}`);
  expect(fs.readFileBytesSync(first)).toEqual(encoder.encode('current'));
  expect(fs.readFileBytesSync(`${cwd}/.git/index`)).toEqual(index);
  expect(h.installStampClaims.read(ROOT)).toEqual(encoder.encode('stamp'));
});

it.each(['file', 'dangling', 'loop'])(
  'unstages a missing addition behind a %s without disturbing its parent',
  async (kind) => {
    const h = harness();
    h.vfs.publishSnapshot();
    const { shell, fs, cwd } = gitTerminal(h);
    for (const cmd of [
      'git init',
      'git add src/main.ts',
      'git commit -m base',
      'git add src/nested/child.ts',
    ]) {
      const result = await shell.run(cmd);
      expect(result.exitCode, result.stderr).toBe(0);
    }
    const dir = `${cwd}/src/nested`;
    fs.rmSync(dir, { recursive: true });
    if (kind === 'file') fs.writeFileSync(dir, encoder.encode('other'));
    else fs.symlinkSync(kind === 'loop' ? 'nested' : 'gone', dir);
    const result = await shell.run('git restore -S -W -- .');
    expect(result.exitCode, result.stderr).toBe(0);
    expect(fs.lstatSync(dir).isDirectory).toBe(false);
    expect((await shell.run('git show :src/nested/child.ts')).exitCode).not.toBe(0);
  },
);

it('a nested contents operation cannot write the enclosing project before preflight', async () => {
  const h = harness();
  h.vfs.publishSnapshot();
  await expect(
    h.vfs.mutationGuard([{ kind: 'replace-contents', path: `${ROOT}/src` }], () => {
      h.authority.writeFileSync(`${ROOT}/package.json`, encoder.encode('{}'));
    }),
  ).rejects.toThrow(/preflight/);
  expect(h.authority.existsSync(`${ROOT}/package.json`)).toBe(false);
});

it('reset treats --hard after the delimiter as an index path', async () => {
  const h = harness();
  h.vfs.publishSnapshot();
  const { shell, fs, cwd } = gitTerminal(h);
  fs.writeFileSync(`${cwd}/--hard`, encoder.encode('staged'));
  for (const cmd of [
    'git init',
    'git add src/main.ts',
    'git commit -m base',
    'git add -- --hard',
    'git reset -- --hard',
  ]) {
    const result = await shell.run(cmd);
    expect(result.exitCode, cmd + result.stderr).toBe(0);
  }
  expect((await shell.run('git show :--hard')).exitCode).not.toBe(0);
});

it('removes the index entry behind an obstructing file on forced git rm', async () => {
  const h = harness();
  h.vfs.publishSnapshot();
  const { shell, fs, cwd } = gitTerminal(h);
  for (const cmd of ['git init', 'git add src/nested/child.ts', 'git commit -m base']) {
    const result = await shell.run(cmd);
    expect(result.exitCode, result.stderr).toBe(0);
  }
  const dir = `${cwd}/src/nested`;
  fs.rmSync(dir, { recursive: true });
  fs.writeFileSync(dir, encoder.encode('other'));
  const result = await shell.run('git rm -f src/nested/child.ts');
  expect(result.exitCode, result.stderr).toBe(0);
  expect(fs.readFileBytesSync(dir)).toEqual(encoder.encode('other'));
  expect((await shell.run('git show :src/nested/child.ts')).exitCode).not.toBe(0);
});

it('publishes physical replacement facts for a repository opened through a link', async () => {
  const h = harness();
  h.vfs.publishSnapshot();
  const { shell, fs, cwd } = gitTerminal(h);
  fs.symlinkSync('src', `${cwd}/alias`);
  for (const command of ['cd alias', 'git init', 'git add main.ts', 'git commit -m base']) {
    const result = await shell.run(command);
    expect(result.exitCode, result.stderr).toBe(0);
  }
  fs.writeFileSync(`${cwd}/src/main.ts`, encoder.encode('edit'));
  const result = await shell.run('git restore .');
  expect(result.exitCode, result.stderr).toBe(0);
  expect(h.emitted.at(-1)).toMatchObject({
    type: 'workbench:project-vfs-state',
    mutations: [{ kind: 'reset', rootPath: `${ROOT}/src/main.ts` }],
  });
});

it('hard reset never unlinks a removed child through an obstructing parent link', async () => {
  const h = harness();
  h.vfs.publishSnapshot();
  const { shell, fs, cwd } = gitTerminal(h);
  const run = async (command: string) => {
    const result = await shell.run(`git ${command}`);
    expect(result.exitCode, result.stderr).toBe(0);
  };
  await run('init');
  fs.writeFileSync(`${cwd}/a`, encoder.encode('base'));
  await run('add a');
  await run('commit -m base');
  await run('checkout -b current');
  await run('rm a');
  fs.mkdirSync(`${cwd}/a`, {});
  fs.writeFileSync(`${cwd}/a/package.json`, encoder.encode('tracked'));
  await run('add a/package.json');
  await run('commit -m current');
  fs.rmSync(`${cwd}/a`, { recursive: true });
  fs.writeFileSync(`${cwd}/package.json`, encoder.encode('protected'));
  fs.symlinkSync('.', `${cwd}/a`);
  fs.mkdirSync(`${cwd}/node_modules`, {});
  h.installStampClaims.write(ROOT, encoder.encode('stamp'), { mkdirTree: false });
  await run('reset --hard main');
  expect(fs.readFileBytesSync(`${cwd}/package.json`)).toEqual(encoder.encode('protected'));
  expect(h.installStampClaims.read(ROOT)).toEqual(encoder.encode('stamp'));
  expect(fs.readFileBytesSync(`${cwd}/a`)).toEqual(encoder.encode('base'));
});

it.each(['merge feature', 'stash apply', 'stash pop'])(
  'refuses git %s through a link to a missing node_modules before the first file',
  async (command) => {
    const h = harness();
    h.vfs.publishSnapshot();
    const { shell, fs, cwd } = gitTerminal(h);
    const run = async (args: string) => {
      const result = await shell.run(`git ${args}`);
      expect(result.exitCode, result.stderr).toBe(0);
    };
    const first = `${cwd}/00-first`;
    const dir = `${cwd}/sub`;
    await run('init');
    fs.writeFileSync(first, encoder.encode('base'));
    await run('add 00-first');
    await run('commit -m base');
    const stash = command.startsWith('stash ');
    if (!stash) await run('checkout -b feature');
    fs.writeFileSync(first, encoder.encode('feature'));
    fs.mkdirSync(dir, {});
    fs.writeFileSync(`${dir}/.rifty-install-stamp.json`, encoder.encode('foreign'));
    await run('add 00-first sub');
    if (stash) await run('stash push -m feature');
    else {
      await run('commit -m feature');
      await run('checkout main');
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(`${cwd}/node_modules`, { recursive: true, force: true });
    fs.symlinkSync(`${cwd}/node_modules`, dir);
    const index = fs.readFileBytesSync(`${cwd}/.git/index`).slice();
    const head = fs.readFileBytesSync(`${cwd}/.git/refs/heads/main`).slice();
    const saved = stash && fs.readFileBytesSync(`${cwd}/.git/refs/stash`).slice();
    const result = await shell.run(`git ${command}`);
    if (saved) expect(fs.readFileBytesSync(`${cwd}/.git/refs/stash`)).toEqual(saved);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain('node_modules/.rifty-install-stamp.json');
    expect(fs.readFileBytesSync(first)).toEqual(encoder.encode('base'));
    expect(fs.readFileBytesSync(`${cwd}/.git/index`)).toEqual(index);
    expect(fs.readFileBytesSync(`${cwd}/.git/refs/heads/main`)).toEqual(head);
  },
);

it.each(['restore --source feature -- .', 'reset --hard feature', 'checkout -f feature'])(
  'git %s replaces a link to node_modules and writes nothing through it',
  async (command) => {
    const h = harness();
    h.vfs.publishSnapshot();
    const { shell, fs, cwd } = gitTerminal(h);
    const run = async (args: string) => {
      const result = await shell.run(`git ${args}`);
      expect(result.exitCode, result.stderr).toBe(0);
    };
    const dir = `${cwd}/sub`;
    await run('init');
    fs.writeFileSync(`${cwd}/first`, encoder.encode('base'));
    await run('add first');
    await run('commit -m base');
    await run('checkout -b feature');
    fs.mkdirSync(dir, {});
    fs.writeFileSync(`${dir}/.rifty-install-stamp.json`, encoder.encode('foreign'));
    await run('add sub');
    await run('commit -m feature');
    await run('checkout main');
    fs.mkdirSync(`${cwd}/node_modules`, { recursive: true });
    fs.symlinkSync(`${cwd}/node_modules`, dir);
    h.installStampClaims.write(ROOT, encoder.encode('stamp'), { mkdirTree: false });
    await run(command);
    expect(fs.lstatSync(dir).isDirectory).toBe(true);
    expect(fs.readFileBytesSync(`${dir}/.rifty-install-stamp.json`)).toEqual(
      encoder.encode('foreign'),
    );
    expect(h.installStampClaims.read(ROOT)).toEqual(encoder.encode('stamp'));
  },
);

it.each(['restore .', 'checkout -- .', 'checkout HEAD -- .', 'reset --hard', 'checkout -f'])(
  'git %s puts a file back in the place of an installed node_modules',
  async (command) => {
    const h = harness();
    h.vfs.publishSnapshot();
    const { shell, fs, cwd } = gitTerminal(h);
    const run = async (args: string) => {
      const result = await shell.run(`git ${args}`);
      expect(result.exitCode, result.stderr).toBe(0);
    };
    const modules = `${cwd}/node_modules`;
    await run('init');
    fs.rmSync(modules, { recursive: true, force: true });
    fs.writeFileSync(modules, encoder.encode('a file'));
    await run('add -f node_modules');
    await run('commit -m base');
    fs.rmSync(modules, {});
    fs.mkdirSync(`${modules}/ms`, { recursive: true });
    h.installStampClaims.write(ROOT, encoder.encode('stamp'), { mkdirTree: false });
    await run(command);
    expect(fs.readFileBytesSync(modules)).toEqual(encoder.encode('a file'));
    expect(h.installStampClaims.read(ROOT)).toBeNull();
  },
);

it('git mv through a private alias publishes project facts', async () => {
  const h = harness();
  const { shell, fs, cwd } = gitTerminal(h);
  fs.writeFileSync(`${cwd}/package.json`, encoder.encode('{}'));
  fs.mkdirSync(`${cwd}/node_modules`, { recursive: true });
  h.installStampClaims.write(ROOT, encoder.encode('stamp'), { mkdirTree: false });
  h.vfs.publishSnapshot();
  for (const command of ['git init', 'git add package.json', 'git commit -m base']) {
    const result = await shell.run(command);
    expect(result.exitCode, result.stderr).toBe(0);
  }
  fs.symlinkSync(cwd, '/tmp/alias');
  const run = async (command: string) => {
    const before = h.emitted.length;
    const result = await shell.run(command);
    expect(result.exitCode, result.stderr).toBe(0);
    return JSON.stringify(h.emitted.slice(before));
  };
  await run('cd /tmp/alias');
  expect(h.installStampClaims.read(ROOT)).toEqual(encoder.encode('stamp'));
  expect(await run('git mv package.json moved.json')).toContain(`${ROOT}/moved.json`);
  expect(fs.existsSync(`${cwd}/package.json`)).toBe(false);
  expect(h.installStampClaims.read(ROOT)).not.toEqual(encoder.encode('stamp'));
});

it.each(['/tmp', '/home/rifty'])(
  'checks private stamp aliases in %s before the first file',
  async (mount) => {
    const h = harness();
    h.vfs.publishSnapshot();
    const { shell, fs, cwd } = gitTerminal(h);
    const stamp = '.rifty-install-stamp.json';
    const first = `${cwd}/00-first`;
    const dir = `${cwd}/sub`;
    fs.writeFileSync(first, encoder.encode('base'));
    fs.mkdirSync(dir, {});
    fs.writeFileSync(`${dir}/${stamp}`, encoder.encode('foreign'));
    const run = async (command: string) => {
      const result = await shell.run(`git ${command}`);
      expect(result.exitCode, result.stderr).toBe(0);
    };
    await run('init');
    await run('add 00-first sub');
    await run('commit -m base');
    fs.writeFileSync(first, encoder.encode('stashed'));
    fs.writeFileSync(`${dir}/${stamp}`, encoder.encode('stashed'));
    await run('stash push -m work');
    fs.writeFileSync(first, encoder.encode('base'));
    fs.rmSync(dir, { recursive: true });
    fs.mkdirSync(`${mount}/node_modules`, { recursive: true });
    fs.symlinkSync(`${mount}/node_modules`, dir);
    const before = fs.readFileBytesSync(`${cwd}/.git/index`).slice();
    const result = await shell.run('git stash apply');
    expect(result.stderr).toContain(`${mount}/node_modules/${stamp}`);
    expect(fs.readFileBytesSync(first)).toEqual(encoder.encode('base'));
    expect(fs.readFileBytesSync(`${cwd}/.git/index`)).toEqual(before);
    // It replaces the link, as git does: nothing goes through.
    await run('reset --hard HEAD');
    expect(fs.lstatSync(dir).isDirectory).toBe(true);
    expect(fs.readFileBytesSync(`${dir}/${stamp}`)).toEqual(encoder.encode('foreign'));
    expect(fs.readdirSync(`${mount}/node_modules`)).toEqual([]);
  },
);

it.each(['apply', 'pop'])(
  'empty stash %s returns the Git error without starting background log writes',
  async (op) => {
    const h = harness();
    h.vfs.publishSnapshot();
    const { shell, fs, cwd } = gitTerminal(h);
    for (const command of ['git init', 'git add src/main.ts', 'git commit -m base']) {
      const result = await shell.run(command);
      expect(result.exitCode, result.stderr).toBe(0);
    }
    const before = h.authority.treeRevision;
    const unhandled: unknown[] = [];
    const capture = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', capture);
    try {
      const result = await shell.run(`git stash ${op}`);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toBe('No stash entries found.\n');
    } finally {
      process.off('unhandledRejection', capture);
    }
    expect(h.authority.treeRevision).toBe(before);
    expect(fs.existsSync(`${cwd}/.git/logs`)).toBe(false);
  },
);

it.each(['mixed', 'soft'])('reset --hard --%s uses the final mode for admission', async (mode) => {
  const h = harness();
  h.vfs.publishSnapshot();
  const { shell } = gitTerminal(h);
  for (const cmd of [
    'git init',
    'git add src/main.ts',
    'git commit -m base',
    `git reset --hard --${mode} HEAD`,
  ]) {
    const result = await shell.run(cmd);
    expect(result.exitCode, result.stderr).toBe(0);
  }
});

it('a metadata pathspec misses before touching the worktree', async () => {
  const h = harness();
  h.vfs.publishSnapshot();
  const { shell } = gitTerminal(h);
  expect((await shell.run('git init')).exitCode).toBe(0);
  const result = await shell.run('git restore -- .git');
  expect(result.stderr).toContain("pathspec '.git'");
});
