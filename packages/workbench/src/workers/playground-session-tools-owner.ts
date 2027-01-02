import type { GitIdentity, makeGit } from '@riftydev/git';
import type { SpawnWorkerSpec } from '@riftydev/kernel';
import { queuedRepositoryTurn } from '@riftydev/shell/child-commands';
import type { Vfs, VfsMutationIntent } from '@riftydev/vfs';
import { serializeWorkbenchOwnerError } from '../workbench/errors.ts';
import { ClosedHandleError } from '../workbench/errors.ts';
import {
  type PlaygroundScm,
  type PlaygroundScmSnapshot,
  createPlaygroundScmAdapter,
} from '../workbench/internal/playground-scm.ts';
import {
  type OwnerPlaygroundSessionToolsFrame,
  PLAYGROUND_PERSISTENCE_FAILURE_NAME,
  type PagePlaygroundSessionToolsFrame,
  type PlaygroundSessionToolOperation,
  type PlaygroundSessionToolResult,
  type PlaygroundSessionToolsOperationalHealth,
  assertSessionToolsTsRequestScope,
  inspectOwnerPlaygroundSessionToolsFrame,
  inspectPagePlaygroundSessionToolsFrame,
  operationalHealthForScmSnapshot,
} from '../workbench/internal/playground-session-tools-transport.ts';
import {
  formatProjectPersistenceFailure,
  toOwnerProjectPath,
} from '../workbench/project-file-boundary.ts';
import { createGuestLayout } from './guest-layout.ts';
import { linkMounts } from './owner-link-realm.ts';
import type { OwnerPackageState } from './owner-package-state.ts';
import type { OwnerVfsAuthorityComposition } from './owner-vfs-authority.ts';
import {
  createOwnerPlaygroundArchive,
  recoverOwnerPlaygroundArchiveTransaction,
  runPlaygroundArchivePublicOperation,
} from './playground-archive-integration.ts';
import { ProjectTerminalFsSync } from './project-terminal-namespace.ts';
import { createScmRevisionReach, gitDirIndirect } from './scm-revision-reach.ts';
import { type TsLspChildHandle, createTsLspOwnerRelay } from './ts-lsp-owner-relay.ts';
import type { WorkbenchProjectVfs } from './workbench-project-vfs.ts';

export interface CreateOwnerPlaygroundSessionToolsOptions {
  readonly projectRoot: string;
  /** The guest mount point of `projectRoot` (ADR-0531). */
  readonly publicRoot: string;
  readonly owner: OwnerVfsAuthorityComposition;
  readonly packages: OwnerPackageState;
  readonly projectVfs: WorkbenchProjectVfs;
  readonly vfs: Vfs;
  readonly git: ReturnType<typeof makeGit>;
  readonly commitIdentity: () => Promise<GitIdentity>;
  readonly tsWorkerUrl: string;
  readonly nodeWorkerRuntimeEnv: Readonly<Record<string, string>>;
  readonly send: (frame: OwnerPlaygroundSessionToolsFrame) => boolean | undefined;
  /** Invariant failure sink; operational SCM failures use the health stream. */
  readonly fatal: (error: Error) => void;
  /** Exact companion catalog reflection; absent for non-companion fixtures. */
  readonly recordMutation?: (kind: 'scm' | 'archive', treeRevision: number) => Promise<void>;
  readonly log: (line: string) => void;
  /** Test seam at the real kernel worker-spawn boundary. */
  readonly spawnTsWorker?: (spec: SpawnWorkerSpec) => TsLspChildHandle;
}

export interface OwnerPlaygroundSessionTools {
  readonly closing: boolean;
  readonly initialScmSnapshot: PlaygroundScmSnapshot;
  /** Once the page has the project: it takes no frame before. */
  publishInitialFailure(): void;
  handle(frame: PagePlaygroundSessionToolsFrame): Promise<void>;
  close(): Promise<void>;
}

function persistenceFailure(
  report: Awaited<ReturnType<OwnerVfsAuthorityComposition['authority']['flush']>>,
  operation: 'SCM' | 'save',
  projectRoot: string,
): Error | null {
  if (report === undefined || report.total === 0) return null;
  const sample = report.failures
    .map((failure) => formatProjectPersistenceFailure(projectRoot, failure))
    .join('; ');
  const error = new Error(
    `Playground ${operation} persistence failed with ${String(report.total)} unhealed persistence failure(s)${sample.length > 0 ? `: ${sample}` : ''}`,
  );
  error.name = PLAYGROUND_PERSISTENCE_FAILURE_NAME;
  return error;
}

function errorFrom(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function scmSnapshotSignature(snapshot: PlaygroundScmSnapshot): string {
  return JSON.stringify([
    snapshot.branch ?? null,
    snapshot.history.map((entry) => entry.oid),
    snapshot.changes.map((change) =>
      'rawStatusMatrixCode' in change
        ? [change.path, 'unsupported', change.rawStatusMatrixCode]
        : [change.path, change.code, change.area],
    ),
  ]);
}

/** One owner-side authority for the finite TS/SCM/archive session companion. */
export async function createOwnerPlaygroundSessionTools(
  options: CreateOwnerPlaygroundSessionToolsOptions,
): Promise<OwnerPlaygroundSessionTools> {
  await recoverOwnerPlaygroundArchiveTransaction({
    projectRoot: options.projectRoot,
    owner: options.owner,
    packages: options.packages,
  });
  let scmRefreshFailure = null as Error | null;
  const scm: PlaygroundScm = await createPlaygroundScmAdapter({
    projectRoot: options.projectRoot,
    vfs: options.vfs,
    git: options.git,
    commitIdentity: options.commitIdentity,
    onRefreshFailure(error) {
      scmRefreshFailure = errorFrom(error);
    },
  });
  const archive = await createOwnerPlaygroundArchive({
    projectRoot: options.projectRoot,
    owner: options.owner,
    packages: options.packages,
    projectVfs: options.projectVfs,
  });

  const emit = (frame: OwnerPlaygroundSessionToolsFrame): void => {
    const inspected = inspectOwnerPlaygroundSessionToolsFrame(frame);
    if (options.send(inspected) === false) {
      throw new Error('Playground session tools owner transport refused a frame');
    }
  };

  const layout = createGuestLayout(
    options.publicRoot,
    options.projectRoot,
    !!options.nodeWorkerRuntimeEnv.RIFTY_NPM_IMAGE,
  );
  // As the terminal's git and a program name it.
  const repository = {
    fileSystem: new ProjectTerminalFsSync(options.owner.authority, layout),
    root: layout.publicRoot,
  };
  const ts = createTsLspOwnerRelay({
    projectRoot: options.projectRoot,
    guestMounts: linkMounts(layout),
    workerUrl: options.tsWorkerUrl,
    nodeWorkerRuntimeEnv: options.nodeWorkerRuntimeEnv,
    packages: options.packages,
    send: (message) =>
      options.send(
        inspectOwnerPlaygroundSessionToolsFrame({
          type: 'workbench:playground-session-tools-ts-response',
          message,
        }),
      ),
    log: options.log,
    ...(options.spawnTsWorker === undefined ? {} : { spawnWorker: options.spawnTsWorker }),
  });

  const initialScmSnapshot = scm.snapshot();
  const initialScmFailure = scmRefreshFailure;
  // Its first call is the initial snapshot: it must not clear the initial failure.
  const unsubscribeScm = scm.subscribe(() => {
    scmRefreshFailure = null;
  });
  scmRefreshFailure = initialScmFailure;
  const seenRequestIds = new Set<string>();
  let accepting = true;
  let draining = false;
  let tail: Promise<void> = Promise.resolve();
  let closePromise: Promise<void> | null = null;
  const scmReach = createScmRevisionReach(
    options.projectRoot,
    (path) => options.git.statusSkips(path),
    () => gitDirIndirect(options.owner.authority, `${options.projectRoot}/.git`),
  );
  // Paths of consumed revisions that may change SCM's answer, since the last read began.
  let scmDirty: string[] | 'all' | null = null;
  let publishedScmSignature = scmSnapshotSignature(initialScmSnapshot);
  let automaticRefreshQueued = false;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let nextRefreshAt = 0;
  let invariantFailure: Error | null = null;

  const revision = () =>
    Object.freeze({
      ownerEpoch: options.owner.authority.ownerEpoch,
      treeRevision: options.owner.authority.treeRevision,
    });

  const publishOperationalHealth = (health: PlaygroundSessionToolsOperationalHealth): void => {
    emit({
      type: 'workbench:playground-session-tools-operational-health',
      health,
    });
  };

  const publishDegradedScm = (error: Error): void => {
    publishOperationalHealth(
      Object.freeze({
        scope: 'scm',
        status: 'degraded',
        error: serializeWorkbenchOwnerError(error),
      }),
    );
  };

  const settleScmMutation = async (): Promise<void> => {
    const failed = persistenceFailure(
      await options.owner.authority.flush(),
      'SCM',
      options.projectRoot,
    );
    if (failed !== null) throw failed;
    await options.projectVfs.publicationBarrier();
  };

  const flushDurability = async (): Promise<void> => {
    await options.projectVfs.publicationBarrier();
    const failed = persistenceFailure(
      await options.owner.authority.flush(),
      'save',
      options.projectRoot,
    );
    if (failed !== null) throw failed;
  };

  const readScmConsistent = <T>(operation: () => Promise<T>): Promise<T> =>
    options.projectVfs.readConsistent(operation);

  /** Inside a consistent read: the refresh's failure, or `null`. */
  const refreshInRead = async (): Promise<Error | null> => {
    scmReach.forget();
    try {
      await scm.refresh();
      return null;
    } catch (error) {
      // The consistent read already attempted every pending revision. Retry only on new work.
      scmDirty = null;
      scmRefreshFailure = errorFrom(error);
      return scmRefreshFailure;
    }
  };

  const settleSuccessfulRefresh = (force: boolean): PlaygroundScmSnapshot => {
    const snapshot = scm.snapshot();
    const signature = scmSnapshotSignature(snapshot);
    if (force || signature !== publishedScmSignature) {
      emit({ type: 'workbench:playground-session-tools-scm-snapshot', snapshot });
      publishedScmSignature = signature;
    }
    publishOperationalHealth(operationalHealthForScmSnapshot(snapshot));
    return snapshot;
  };

  const refreshScm = async (): Promise<PlaygroundScmSnapshot | Error> => {
    const failure = await readScmConsistent(refreshInRead);
    if (failure !== null) {
      publishDegradedScm(failure);
      return failure;
    }
    return settleSuccessfulRefresh(true);
  };

  const failInvariant = (error: unknown): void => {
    if (invariantFailure !== null) return;
    invariantFailure = errorFrom(error);
    accepting = false;
    try {
      options.fatal(invariantFailure);
    } catch {
      // Owner termination already received the exact invariant failure.
    }
  };

  /** Refresh only when a dirty path can change the answer. */
  const refreshPublishedRevisions = async (): Promise<void> => {
    if (scmDirty === null) return;
    let started = 0;
    const failure = await readScmConsistent(async () => {
      const dirty = scmDirty;
      scmDirty = null;
      if (dirty === null) return undefined;
      try {
        if (dirty !== 'all' && (await scmReach.unreported(dirty))) return undefined;
      } catch {
        // An unreadable prune fact proves nothing: the refresh reports the failure.
      }
      started = performance.now();
      return refreshInRead();
    });
    if (failure === undefined) return;
    if (failure !== null) publishDegradedScm(failure);
    else settleSuccessfulRefresh(false);
    // Include publication. Later writes join the same deadline, never extend it.
    const finished = performance.now();
    nextRefreshAt = finished + Math.min(500, 8 * (finished - started));
  };

  const queueAutomaticRefresh = (immediate = false): void => {
    if (!accepting || automaticRefreshQueued || scmDirty === null) return;
    if (refreshTimer !== undefined) {
      if (!immediate) return;
      clearTimeout(refreshTimer);
      refreshTimer = undefined;
    }
    const delay = nextRefreshAt - performance.now();
    if (!immediate && delay > 0) {
      refreshTimer = setTimeout(() => {
        refreshTimer = undefined;
        queueAutomaticRefresh(true);
      }, Math.ceil(delay));
      return;
    }
    automaticRefreshQueued = true;
    const operation = tail.then(refreshPublishedRevisions);
    tail = operation.then(
      () => {
        automaticRefreshQueued = false;
        if (accepting && scmDirty !== null) queueAutomaticRefresh();
      },
      (error: unknown) => {
        automaticRefreshQueued = false;
        failInvariant(error);
      },
    );
  };

  const noteProjectRevision = (_treeRevision: number, reach: readonly string[] | null): void => {
    if (!accepting || reach?.length === 0) return;
    const candidates = scmRefreshFailure !== null ? 'all' : scmReach.candidates(reach);
    if (candidates !== 'all' && candidates.length === 0) return;
    if (candidates === 'all') scmDirty = 'all';
    else if (scmDirty !== 'all') {
      scmDirty ??= [];
      for (const path of candidates) scmDirty.push(path);
    }
    queueAutomaticRefresh();
  };

  const unsubscribeProjectPublications = options.projectVfs.subscribeRevisions(noteProjectRevision);

  const scmMetadataIntent = Object.freeze({
    kind: 'write' as const,
    path: `${options.projectRoot}/.git`,
  });
  const mutateScm = async <T>(
    intents: readonly VfsMutationIntent[],
    operation: () => Promise<T>,
  ): Promise<T> => {
    let priorTreeRevision = options.owner.authority.treeRevision;
    let finalTreeRevision = priorTreeRevision;
    let recorded: Promise<void> | undefined;
    const result = await queuedRepositoryTurn<T>(repository, async (admit) => {
      const value = await options.packages.mutations.guardedMutation(intents, () =>
        admit(async () => {
          priorTreeRevision = options.owner.authority.treeRevision;
          const value = await operation();
          finalTreeRevision = options.owner.authority.treeRevision;
          return value;
        }),
      );
      // Before the queue's next entry; a failure is this operation's, below.
      if (finalTreeRevision > priorTreeRevision) {
        recorded = options.recordMutation?.('scm', finalTreeRevision);
        recorded?.catch(() => {});
      }
      return value;
    });
    try {
      await recorded;
      await settleScmMutation();
    } finally {
      if (scmRefreshFailure !== null) {
        // The barrier may have queued this very revision. Keep any newer work.
        if (options.owner.authority.treeRevision === finalTreeRevision) scmDirty = null;
        publishDegradedScm(scmRefreshFailure);
      }
    }
    if (scmRefreshFailure === null) settleSuccessfulRefresh(true);
    return result;
  };

  const execute = async (
    operation: Exclude<PlaygroundSessionToolOperation, { readonly type: 'close' }>,
  ): Promise<PlaygroundSessionToolResult> => {
    switch (operation.type) {
      case 'scm:refresh': {
        const snapshot = await refreshScm();
        if (snapshot instanceof Error) throw snapshot;
        return Object.freeze({ type: 'scm:snapshot', snapshot });
      }
      case 'scm:diff':
        return Object.freeze({
          type: 'scm:diff',
          diff: await readScmConsistent(() => scm.diff(operation.change)),
        });
      case 'scm:stage':
        await mutateScm([scmMetadataIntent], () => scm.stage(operation.path));
        return Object.freeze({ type: 'scm:void' });
      case 'scm:unstage':
        await mutateScm([scmMetadataIntent], () => scm.unstage(operation.path));
        return Object.freeze({ type: 'scm:void' });
      case 'scm:discard':
        await mutateScm(
          [
            scmMetadataIntent,
            { kind: 'replace', path: toOwnerProjectPath(options.projectRoot, operation.path) },
          ],
          () => scm.discard(operation.path),
        );
        return Object.freeze({ type: 'scm:revision', revision: revision() });
      case 'scm:commit': {
        const oid = await mutateScm([scmMetadataIntent], () => scm.commit(operation.message));
        return Object.freeze({ type: 'scm:commit', oid });
      }
      case 'archive:export':
        return Object.freeze({ type: 'archive:export', archiveJson: await archive.export() });
      case 'archive:import':
        return runPlaygroundArchivePublicOperation(options.projectRoot, async () => {
          const priorTreeRevision = options.owner.authority.treeRevision;
          await archive.import(operation.archiveJson, () => {});
          if (options.owner.authority.treeRevision > priorTreeRevision) {
            await options.recordMutation?.('archive', options.owner.authority.treeRevision);
          }
          await options.projectVfs.publicationBarrier();
          // A failed derived read degrades SCM. Documents still need the applied revision.
          await refreshScm();
          return Object.freeze({ type: 'archive:import', revision: revision() });
        });
      case 'durability:flush':
        await flushDurability();
        return Object.freeze({ type: 'durability:void' });
    }
  };

  const respond = async (
    requestId: string,
    operation: Exclude<PlaygroundSessionToolOperation, { readonly type: 'close' }>,
  ): Promise<void> => {
    try {
      emit({
        type: 'workbench:playground-session-tools-response',
        requestId,
        response: { ok: true, result: await execute(operation) },
      });
    } catch (error) {
      emit({
        type: 'workbench:playground-session-tools-response',
        requestId,
        response: { ok: false, error: serializeWorkbenchOwnerError(error) },
      });
    }
  };

  const beginClose = (prior: Promise<void>): Promise<void> => {
    if (closePromise !== null) return closePromise;
    accepting = false;
    clearTimeout(refreshTimer);
    closePromise = (async () => {
      const failures: unknown[] = [];

      try {
        unsubscribeProjectPublications();
      } catch (error) {
        failures.push(error);
      }
      try {
        await prior;
        if (invariantFailure !== null) failures.push(invariantFailure);
        else await refreshPublishedRevisions();
      } catch (error) {
        failures.push(error);
      }
      try {
        unsubscribeScm();
      } catch (error) {
        failures.push(error);
      }
      try {
        await ts.close();
      } catch (error) {
        failures.push(error);
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) {
        throw new AggregateError(failures, 'Playground session tools owner close failed');
      }
    })();
    return closePromise;
  };

  const handle = (candidate: PagePlaygroundSessionToolsFrame): Promise<void> => {
    let frame: PagePlaygroundSessionToolsFrame;
    try {
      frame = inspectPagePlaygroundSessionToolsFrame(candidate);
    } catch (error) {
      return Promise.reject(error);
    }
    if (!accepting) return Promise.reject(new ClosedHandleError('Playground session tools owner'));
    if (frame.type === 'workbench:playground-session-tools-draining') {
      draining = true;
      return Promise.resolve();
    }
    if (frame.type === 'workbench:playground-session-tools-ts-request') {
      try {
        assertSessionToolsTsRequestScope(frame.message, options.projectRoot);
      } catch (error) {
        return Promise.reject(error);
      }
      return ts.handle(frame.message);
    }
    if (seenRequestIds.has(frame.requestId)) {
      return Promise.reject(
        new TypeError(`Playground session tools duplicate request id ${frame.requestId}`),
      );
    }
    seenRequestIds.add(frame.requestId);
    const requestedOperation = frame.operation;
    if (requestedOperation.type === 'close') {
      const closing = beginClose(tail);
      const response = closing.then(
        () =>
          emit({
            type: 'workbench:playground-session-tools-response',
            requestId: frame.requestId,
            response: { ok: true, result: { type: 'closed' } },
          }),
        (error: unknown) =>
          emit({
            type: 'workbench:playground-session-tools-response',
            requestId: frame.requestId,
            response: { ok: false, error: serializeWorkbenchOwnerError(error) },
          }),
      );
      tail = response.catch(() => {});
      return response;
    }

    // A pending publication keeps its place ahead of explicit requests.
    queueAutomaticRefresh(true);
    const operation = tail.then(() => respond(frame.requestId, requestedOperation));
    tail = operation.catch(() => {});
    return operation;
  };

  return Object.freeze({
    get closing() {
      return draining || !accepting;
    },
    initialScmSnapshot,
    publishInitialFailure() {
      // A refresh that already answered owns the health.
      if (initialScmFailure !== null && scmRefreshFailure === initialScmFailure) {
        publishDegradedScm(initialScmFailure);
      }
    },
    handle,
    close: () => beginClose(tail),
  });
}
