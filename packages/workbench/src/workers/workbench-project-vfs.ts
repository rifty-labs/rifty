import type { VfsMutationGuard, VfsMutationIntent, VfsPathPreflight } from '@riftydev/vfs';
import { isAbsolute, normalizePath } from '@riftydev/vfs/internal';
import { isInstallStampPath } from '../glue/install-stamp.ts';
import {
  handleOwnerVfsCommitRequest,
  handleOwnerVfsDurabilityRequest,
} from '../glue/owner-vfs-ipc.ts';
import type {
  HostCommitAck,
  HostCommitRequest,
  OwnerVfsDurabilityReceipt,
} from '../glue/owner-vfs-protocol.ts';
import { VfsCommitAppliedError, VfsCommitProtocolError } from '../glue/owner-vfs-protocol.ts';
import {
  type PackageMutationExecutor,
  applyPackageAwareHostCommit,
  hostCommitMutationIntent,
} from '../glue/package-mutation-executor.ts';
import { deferred } from '../glue/pty-client-pending.ts';
import { collectSnapshot } from '../glue/vfs-snapshot-port.ts';
import { ClosedHandleError } from '../workbench/errors.ts';
import type {
  OwnerProjectVfsFrame,
  PageProjectVfsFrame,
} from '../workbench/project-vfs-protocol.ts';
import { type MaybeSync, always, chain, later, onLater } from './maybe-sync.ts';
import {
  type OwnerVfsAppliedMutations,
  type OwnerVfsAppliedRevision,
  unionReach,
} from './owner-vfs-applied-journal.ts';
import { projectState } from './project-revision-reach.ts';
import {
  type ProjectReadOptions,
  assertProjectPath,
  errorFrom,
  projectReads,
  readDirectoryResult,
  readError,
  readFileResult,
} from './workbench-project-vfs-reads.ts';

export interface WorkbenchProjectVfsOptions extends ProjectReadOptions {
  readonly appliedMutations: OwnerVfsAppliedMutations;
  readonly packageMutations: PackageMutationExecutor;
  readonly durability: OwnerVfsDurabilityReceipt['durability'];
  readonly emit: (frame: OwnerProjectVfsFrame) => void;
  /** Companion metadata reflection, settled before the originating mutation settles. */
  readonly recordMutationNow?: (
    kind: 'guest' | 'file',
    treeRevision: number,
    intents: readonly VfsMutationIntent[],
  ) => MaybeSync<void>;
  /** Delivery failure must end the owner lifetime; stale project state cannot continue. */
  readonly fatal: (error: Error) => void;
}

export interface WorkbenchProjectVfs {
  handleFrame(frame: PageProjectVfsFrame): void | Promise<void>;
  publishSnapshot(): void;
  /** Every consumed revision, after its corresponding state frame when due. */
  subscribeRevisions(listener: RevisionListener): () => void;
  /** Package FIFO + applied semantic evidence + publication before settlement. */
  readonly mutationGuard: VfsMutationGuard;
  /** Owner-private transaction: an explicitly recoverable failure advances no page state. */
  recoverableMutation<T>(
    intents: readonly VfsMutationIntent[],
    apply: () =>
      | WorkbenchRecoverableMutationResult<T>
      | Promise<WorkbenchRecoverableMutationResult<T>>,
  ): Promise<T>;
  /** FIFO-head prepare, package-authority reset, then recoverable whole-project replace. */
  recoverableProjectReplace<T>(
    prepare: (armPointOfNoReturn: () => void) => void | Promise<void>,
    apply: () =>
      | WorkbenchRecoverableMutationResult<T>
      | Promise<WorkbenchRecoverableMutationResult<T>>,
  ): Promise<T>;
  /** Join publication of every owner revision already applied at call time. */
  publicationBarrier(): Promise<void>;
  /** Join admitted writes, then hold the owner writer FIFO for one consistent read. */
  readConsistent<T>(read: () => T | Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export type RevisionListener = (treeRevision: number, reach: readonly string[] | null) => void;

export type WorkbenchRecoverableMutationResult<T> =
  | { readonly status: 'committed'; readonly value: T }
  | { readonly status: 'recoverable-failure'; readonly error: Error };

function assertProjectRoot(options: WorkbenchProjectVfsOptions): string {
  const root = options.projectRoot;
  if (
    typeof root !== 'string' ||
    root === '/' ||
    !isAbsolute(root) ||
    root.includes('\0') ||
    normalizePath(root) !== root ||
    options.authority.statSyncOrNull(root)?.isDirectory !== true
  ) {
    throw new TypeError('Workbench Project VFS root must be an existing canonical directory');
  }
  if (options.durability !== 'durable' && options.durability !== 'ephemeral') {
    throw new TypeError('Workbench Project VFS durability is invalid');
  }
  return root;
}

function commitPaths(request: HostCommitRequest): readonly string[] {
  return request.kind === 'rename' ? [request.sourcePath, request.targetPath] : [request.path];
}

type PublicationAdmission = { enter(): void; leave(): void };

/** Active-project namespace gate over the lifetime owner VFS authorities. */
export function createWorkbenchProjectVfs(
  options: WorkbenchProjectVfsOptions,
): WorkbenchProjectVfs {
  const projectRoot = assertProjectRoot(options);
  const reads = projectReads(options);
  const cursor = options.appliedMutations.openCursor();
  const pending = new Set<Promise<void>>();
  let accepting = true;
  let closePromise: Promise<void> | null = null;
  // Page baseline vs journal cursor: a revision the frame cannot show is consumed unpublished.
  let publishedRevision: number | null = null;
  let consumedRevision: number | null = null;
  const publicationAdmissions = new Set<PublicationAdmission>();
  let resolvePublicationIdle: (() => void) | null = null;
  /** While a barrier holds admission: what arrived, in arrival order. */
  let gated: (() => void)[] | null = null;
  /** The list `openGate` runs: what arrives meanwhile joins its end. */
  let opening: (() => void)[] | null = null;
  let barrierRequests = 0;
  let barrierTail: Promise<void> = Promise.resolve();
  let fatalError: Error | null = null;
  let pump: Promise<void> | null = null;
  const revisionListeners = new Set<RevisionListener>();

  const assertAccepting = (): void => {
    if (!accepting) throw new ClosedHandleError('Workbench Project VFS');
  };

  const consume = (records: readonly OwnerVfsAppliedRevision[], treeRevision: number): void => {
    cursor.acknowledge(treeRevision);
    consumedRevision = treeRevision;
    const reach = unionReach(records);
    const failures: unknown[] = [];
    for (const listener of [...revisionListeners]) {
      try {
        listener(treeRevision, reach);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
      throw new AggregateError(failures, 'Workbench Project VFS publication listeners failed');
    }
  };

  const emitInitialSnapshot = (): void => {
    const frame = collectSnapshot(options.authority, projectRoot);
    options.emit({ type: 'workbench:project-vfs-snapshot', frame });
    cursor.acknowledge(frame.treeRevision);
    publishedRevision = frame.treeRevision;
    consumedRevision = frame.treeRevision;
  };

  /** Unconsumed journal records, proven to end at the owner's current revision. */
  const pendingRecords = (): readonly OwnerVfsAppliedRevision[] => {
    if (publishedRevision === null || consumedRevision === null) {
      throw new Error('Project VFS page baseline is not ready');
    }
    const fromTreeRevision = consumedRevision;
    const records = cursor.peek();
    if (records.some((record) => record.treeRevision <= fromTreeRevision)) {
      throw new VfsCommitProtocolError('Project VFS journal replayed an acknowledged revision');
    }
    const finalJournalRevision = records.at(-1)?.treeRevision ?? fromTreeRevision;
    if (options.authority.treeRevision !== finalJournalRevision) {
      throw new VfsCommitProtocolError(
        `Project VFS journal ended at ${String(finalJournalRevision)} for owner revision ${String(options.authority.treeRevision)}`,
      );
    }
    return records;
  };

  const rawPublishCurrent = (mode: 'force' | 'guarded' | 'background' = 'force'): void => {
    const records = pendingRecords();
    const state = projectState(
      options.authority,
      projectRoot,
      publishedRevision as number,
      records,
      mode,
    );
    if (state === null) {
      consume(records, options.authority.treeRevision);
      return;
    }
    options.emit(state);
    publishedRevision = state.frame.treeRevision;
    consume(records, state.frame.treeRevision);
  };

  const failOwner = (error: Error): void => {
    if (fatalError !== null) return;
    fatalError = error;
    accepting = false;
    try {
      options.emit({ type: 'workbench:project-vfs-fatal', error: readError(error) });
    } finally {
      options.fatal(error);
    }
  };

  const failOwnerPreserving = (error: unknown): Error => {
    const failure = errorFrom(error);
    try {
      failOwner(failure);
    } catch {
      // Owner termination already received the source failure.
    }
    return failure;
  };

  const publishSnapshot = (): void => {
    assertAccepting();
    try {
      if (publishedRevision === null) emitInitialSnapshot();
      else rawPublishCurrent();
    } catch (error) {
      throw failOwnerPreserving(error);
    }
  };

  const publishThroughCurrent = async (admitted: boolean, guardStart?: number) =>
    publishThroughCurrentSync(admitted, guardStart);

  const publishThroughCurrentSync = (admitted: boolean, guardStart?: number): void => {
    if (admitted) {
      if (fatalError !== null) throw fatalError;
    } else {
      assertAccepting();
    }
    const targetRevision = options.authority.treeRevision;
    if (consumedRevision !== null && consumedRevision >= targetRevision) return;
    try {
      rawPublishCurrent(guardStart === publishedRevision ? 'guarded' : 'background');
    } catch (error) {
      throw failOwnerPreserving(error);
    }
    if (consumedRevision === null || consumedRevision < targetRevision) {
      const error = new VfsCommitProtocolError(
        `Project VFS publication stopped before revision ${String(targetRevision)}`,
      );
      throw failOwnerPreserving(error);
    }
  };

  const withPublicationBarrier = <T>(
    critical: () => T | Promise<T>,
    shouldPublish: () => boolean = () => true,
  ): Promise<T> => {
    assertAccepting();
    barrierRequests += 1;
    if (barrierRequests === 1) gated = [];
    const operation = barrierTail.then(async () => {
      assertAccepting();
      while (publicationAdmissions.size > 0) {
        await awaitPublicationIdle();
        assertAccepting();
      }
      if (shouldPublish()) await publishThroughCurrent(false);
      return critical();
    });
    barrierTail = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation.finally(() => {
      barrierRequests -= 1;
      if (barrierRequests !== 0) return;
      openGate();
    });
  };

  /** Each waiter in this turn, in order, so it reaches the package FIFO before anything that
   * arrives after it; one arriving meanwhile runs after the rest, and a barrier one of them
   * requests holds the rest again. */
  const openGate = (): void => {
    const waiting = gated ?? [];
    gated = null;
    opening = waiting;
    try {
      for (let index = 0; index < waiting.length; ) {
        const next = waiting[index];
        index += 1;
        next?.();
        // `next` may request a barrier: narrowing does not see it.
        const heldAgain = gated as (() => void)[] | null;
        if (heldAgain !== null) {
          const rest = waiting.slice(index);
          for (const arrived of heldAgain) rest.push(arrived);
          gated = rest;
          return;
        }
      }
    } finally {
      opening = null;
    }
  };

  /** `work` now, or once the barrier holding admission opens (ADR-0667). */
  const afterGateNow = <R>(work: () => MaybeSync<R>): MaybeSync<R> => {
    const waiting = gated ?? opening;
    if (waiting === null) return work();
    return new Promise<R>((resolve) => {
      waiting.push(() => resolve(later(work)));
    });
  };

  const publicationBarrier = (): Promise<void> => withPublicationBarrier(() => undefined);

  const readConsistent = async <T>(read: () => T | Promise<T>): Promise<T> => {
    assertAccepting();
    if (typeof read !== 'function')
      throw new TypeError('Project VFS consistent read must be a function');
    return withPublicationBarrier(() =>
      activePackageMutations.guardedMutation([], async () => {
        assertAccepting();
        return read();
      }),
    );
  };

  /** Counted till `leave`, but not while a running install keeps it in the package queue: a barrier
   * that waits for it would stop every other writer too. */
  const enterAdmission = (): PublicationAdmission => {
    assertAccepting();
    const admission: PublicationAdmission = {
      enter: () => void publicationAdmissions.add(admission),
      leave: () => finishPublicationAdmission(admission),
    };
    admission.enter();
    return admission;
  };

  const awaitPublicationIdle = (): Promise<void> => {
    if (publicationAdmissions.size === 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const prior = resolvePublicationIdle;
      resolvePublicationIdle = () => {
        prior?.();
        resolve();
      };
    });
  };

  const finishPublicationAdmission = (admission: PublicationAdmission): void => {
    if (!publicationAdmissions.delete(admission) || publicationAdmissions.size > 0) return;
    const resolve = resolvePublicationIdle;
    resolvePublicationIdle = null;
    resolve?.();
  };

  const track = (task: Promise<void>): Promise<void> => {
    pending.add(task);
    void task.then(
      () => pending.delete(task),
      () => pending.delete(task),
    );
    return task;
  };

  const queueOf = (admission?: PublicationAdmission): PackageMutationExecutor => {
    const guardedMutationNow: PackageMutationExecutor['guardedMutationNow'] = (
      intents,
      mutate,
      preflight,
    ) =>
      options.packageMutations.guardedMutationNow(
        intents,
        mutate,
        () => {
          admission?.enter();
          if (fatalError !== null) throw fatalError;
          return preflight ? preflight() : { status: 'ready' };
        },
        admission?.leave,
      );
    return {
      ...options.packageMutations,
      guardedMutationNow,
      guardedMutation: (intents, mutate, preflight) =>
        later(() => guardedMutationNow(intents, mutate, preflight)),
      reset(target, prepare) {
        const start: typeof prepare = async () => {
          admission?.enter();
          if (fatalError !== null) throw fatalError;
          const plan = await prepare();
          if (fatalError !== null) throw fatalError;
          if (plan.status === 'noop') return plan;
          return {
            ...plan,
            mutate: async (resetDependencyTree) => {
              if (fatalError !== null) throw fatalError;
              await plan.mutate(resetDependencyTree);
            },
          };
        };
        return options.packageMutations.reset(target, start, admission?.leave);
      },
    };
  };
  const activePackageMutations = queueOf();

  type MutationOutcome<T> =
    | { readonly kind: 'publish-success'; readonly value: T }
    | { readonly kind: 'publish-failure'; readonly error: unknown }
    | { readonly kind: 'suppress-failure'; readonly error: Error };

  type AppliedEvidenceMode = 'semantic-replacements' | 'whole-project-reset';

  const settleMutationOutcome = <T>(outcome: MutationOutcome<T>): T => {
    if (outcome.kind === 'publish-success') return outcome.value;
    throw outcome.error;
  };

  const applyMutationNow = <T>(
    intents: readonly VfsMutationIntent[],
    mutationKind: 'guest' | null,
    apply: () => MaybeSync<MutationOutcome<T>>,
    evidenceMode: AppliedEvidenceMode = 'semantic-replacements',
  ): MaybeSync<MutationOutcome<T>> => {
    const priorTreeRevision = options.authority.treeRevision;
    return chain(
      () =>
        evidenceMode === 'whole-project-reset'
          ? options.appliedMutations.withStructuralResetNow(projectRoot, apply)
          : options.appliedMutations.withSemanticReplacementsNow(intents, apply),
      (scoped) => {
        if (scoped.kind === 'suppress-failure') {
          // The caller has retained enough private durable state for startup
          // recovery. No tentative/recovered revision crosses to the page.
          cursor.acknowledge(options.authority.treeRevision);
          consumedRevision = options.authority.treeRevision;
          return scoped;
        }
        return chain(
          () =>
            mutationKind === null
              ? undefined
              : recordAppliedMutationNow(mutationKind, priorTreeRevision, intents),
          () => {
            publishThroughCurrentSync(true, priorTreeRevision);
            return scoped;
          },
        );
      },
    );
  };

  const recordAppliedMutationNow = (
    kind: 'guest' | 'file',
    priorTreeRevision: number,
    intents: readonly VfsMutationIntent[],
  ): MaybeSync<void> => {
    const treeRevision = options.authority.treeRevision;
    if (treeRevision <= priorTreeRevision) return;
    if (
      intents.some((i) => i.kind === 'replace-contents') &&
      cursor
        .peek()
        .every((r) => r.treeRevision <= priorTreeRevision || r.paths?.every(isInstallStampPath))
    )
      return;
    return options.recordMutationNow?.(kind, treeRevision, intents);
  };

  /** Admission, the package FIFO slot, applied evidence, publication: in this turn when each
   * answers in it (ADR-0667). */
  const admitMutationNow = <T>(
    intents: readonly VfsMutationIntent[],
    mutationKind: 'guest' | null,
    apply: (preflight?: VfsPathPreflight) => MaybeSync<MutationOutcome<T>>,
    /** Inside its own barrier's critical step: ahead of what that barrier holds. */
    entryNow: <R>(work: () => MaybeSync<R>) => MaybeSync<R> = afterGateNow,
  ): MaybeSync<T> => {
    if (fatalError !== null) throw fatalError;
    return onLater(
      () =>
        entryNow(() =>
          chain(enterAdmission, (admission) =>
            always(
              () =>
                chain(
                  () =>
                    queueOf(admission).guardedMutationNow(intents, (preflight) => {
                      const check: VfsPathPreflight = async (paths) => {
                        if (fatalError !== null) throw fatalError;
                        await preflight?.(paths);
                      };
                      return applyMutationNow(intents, mutationKind, () =>
                        apply(preflight && check),
                      );
                    }),
                  settleMutationOutcome,
                ),
              () => admission.leave(),
            ),
          ),
        ),
      (pending) => track(pending.then(() => undefined)),
    );
  };

  const mutationGuard: VfsMutationGuard = <T>(
    intents: readonly VfsMutationIntent[],
    apply: (preflight?: VfsPathPreflight) => T | Promise<T>,
  ) =>
    admitMutationNow<T>(intents, 'guest', (preflight) =>
      chain<T, MutationOutcome<T>>(
        () => apply(preflight),
        (value) => ({ kind: 'publish-success', value }),
        (error) => ({ kind: 'publish-failure', error }),
      ),
    );

  const recoverableMutation = async <T>(
    intents: readonly VfsMutationIntent[],
    apply: () =>
      | WorkbenchRecoverableMutationResult<T>
      | Promise<WorkbenchRecoverableMutationResult<T>>,
  ): Promise<T> => {
    // Admitted in the barrier's critical step: ahead of the writes the barrier held.
    const { result } = await withPublicationBarrier(() => ({
      result: later(() =>
        admitMutationNow(
          intents,
          null,
          async () => {
            const result = await apply();
            return result.status === 'committed'
              ? { kind: 'publish-success' as const, value: result.value }
              : { kind: 'suppress-failure' as const, error: result.error };
          },
          (work) => work(),
        ),
      ),
    }));
    return result;
  };

  const recoverableProjectReplace = async <T>(
    prepare: (armPointOfNoReturn: () => void) => void | Promise<void>,
    apply: () =>
      | WorkbenchRecoverableMutationResult<T>
      | Promise<WorkbenchRecoverableMutationResult<T>>,
  ): Promise<T> => {
    const intents = Object.freeze([{ kind: 'replace' as const, path: projectRoot }]);
    // Admitted and in the package FIFO in the barrier's critical step: ahead of the writes the
    // barrier held.
    const { operation } = await withPublicationBarrier(() => {
      const operation = replaceProject(enterAdmission());
      track(operation.then(() => undefined));
      return { operation };
    });
    return operation;

    async function replaceProject(admission: PublicationAdmission): Promise<T> {
      let outcome: MutationOutcome<T> | undefined;
      let armed = false;
      const armPointOfNoReturn = (): void => {
        armed = true;
      };
      try {
        await queueOf(admission).reset({ root: projectRoot }, async () => {
          await prepare(armPointOfNoReturn);
          armPointOfNoReturn();
          return {
            status: 'ready',
            resetDependencyTree: true,
            mutate: async (resetDependencyTree) => {
              outcome = await later(() =>
                applyMutationNow(
                  intents,
                  null,
                  async () => {
                    try {
                      if (resetDependencyTree === undefined) {
                        throw new Error('recoverable project replacement package reset is missing');
                      }
                      await resetDependencyTree();
                      const result = await apply();
                      return result.status === 'committed'
                        ? { kind: 'publish-success', value: result.value }
                        : { kind: 'suppress-failure', error: result.error };
                    } catch (error) {
                      return { kind: 'suppress-failure', error: errorFrom(error) };
                    }
                  },
                  'whole-project-reset',
                ),
              );
            },
          };
        });
        if (outcome === undefined) {
          throw new Error('recoverable project replacement did not apply');
        }
        return settleMutationOutcome(outcome);
      } catch (error) {
        if (armed) throw failOwnerPreserving(error);
        // Pre-arm work is ordinary owner state (usually a private stage). Keep
        // the live session coherent by advancing the page publication cursor.
        await publishThroughCurrent(true);
        throw error;
      } finally {
        admission.leave();
      }
    }
  };

  const startPump = (): void => {
    if (pump !== null) return;
    pump = (async () => {
      while (accepting) {
        try {
          await cursor.wait();
        } catch (error) {
          if (!accepting) return;
          throw error;
        }
        try {
          await withPublicationBarrier(
            () => undefined,
            () => cursor.peek().length > 0,
          );
        } catch (error) {
          if (fatalError !== null) throw error;
          if (!accepting) return;
          throw failOwnerPreserving(error);
        }
      }
    })();
    void pump.catch((error: unknown) => {
      failOwnerPreserving(error);
    });
  };

  const handleCommit = async (
    frame: Extract<PageProjectVfsFrame, { readonly type: 'rifty:owner-vfs-commit' }>,
  ): Promise<void> => {
    let publicationFailure: Error | null = null;
    const completed = deferred<void>();
    // Before the first wait: a `close` in this turn waits for it too.
    const task = track(completed.promise);
    const commit = (admission: PublicationAdmission): void => {
      try {
        handleOwnerVfsCommitRequest({
          message: frame,
          admit: (request) =>
            options.authority.admitHostCommit(
              request,
              async (candidate, apply) => {
                let applied: HostCommitAck | null = null;
                try {
                  return await applyPackageAwareHostCommit(
                    {
                      validateHostCommit: (request) =>
                        options.authority.validateHostCommit(request),
                      // Published in its place in the queue: the next write moves the revision on.
                      applyHostCommit: async (request) => {
                        const priorTreeRevision = options.authority.treeRevision;
                        applied = apply(request);
                        await later(() =>
                          recordAppliedMutationNow('file', priorTreeRevision, [
                            hostCommitMutationIntent(candidate),
                          ]),
                        );
                        try {
                          rawPublishCurrent();
                        } catch (error) {
                          publicationFailure = errorFrom(error);
                        }
                        return applied;
                      },
                    },
                    queueOf(admission),
                    projectRoot,
                    candidate,
                  );
                } catch (error) {
                  if (applied !== null) {
                    throw new VfsCommitAppliedError(applied, errorFrom(error));
                  }
                  throw error;
                }
              },
              () => {
                if (publicationFailure !== null) throw publicationFailure;
              },
            ),
          send: (terminal) => {
            try {
              if (fatalError !== null) throw fatalError;
              options.emit(terminal);
              if (publicationFailure !== null) failOwner(publicationFailure);
              completed.resolve();
            } catch (error) {
              try {
                failOwner(errorFrom(error));
              } catch {
                // The fatal callback owns owner termination after transport failure.
              }
              completed.reject(errorFrom(error));
            } finally {
              admission.leave();
            }
          },
          reportError: (error) => {
            admission.leave();
            completed.reject(error);
          },
        });
      } catch (error) {
        admission.leave();
        completed.reject(errorFrom(error));
      }
    };
    // Admitted and in the package FIFO in one turn (ADR-0667).
    await later(() =>
      afterGateNow(() => {
        let admission: PublicationAdmission;
        try {
          admission = enterAdmission();
        } catch (error) {
          completed.resolve();
          throw error;
        }
        commit(admission);
      }),
    );
    return task;
  };

  return Object.freeze({
    handleFrame(frame: PageProjectVfsFrame): void | Promise<void> {
      assertAccepting();
      switch (frame.type) {
        case 'rifty:owner-vfs-commit':
          for (const path of commitPaths(frame.request)) {
            assertProjectPath(projectRoot, path, false);
          }
          return handleCommit(frame);
        case 'rifty:owner-vfs-durability':
          return track(
            handleOwnerVfsDurabilityRequest({
              message: frame,
              current: () => ({
                ownerEpoch: options.authority.ownerEpoch,
                treeRevision: options.authority.treeRevision,
              }),
              durability: options.durability,
              flush: () => options.authority.flush(),
              send: options.emit,
            }),
          );
        case 'workbench:project-vfs-snapshot-request':
          publishSnapshot();
          startPump();
          return;
        case 'workbench:project-vfs-read-file':
          options.emit(readFileResult(reads, projectRoot, frame));
          return;
        case 'workbench:project-vfs-read-directory':
          options.emit(readDirectoryResult(reads, projectRoot, frame));
          return;
        default: {
          const unsupported: never = frame;
          throw new TypeError(`Unsupported Project VFS frame: ${String(unsupported)}`);
        }
      }
    },
    publishSnapshot() {
      publishSnapshot();
      startPump();
    },
    subscribeRevisions(listener: RevisionListener) {
      assertAccepting();
      if (typeof listener !== 'function') {
        throw new TypeError('Project VFS revision listener must be a function');
      }
      revisionListeners.add(listener);
      return () => revisionListeners.delete(listener);
    },
    mutationGuard,
    recoverableMutation,
    recoverableProjectReplace,
    publicationBarrier,
    readConsistent,
    close() {
      if (closePromise !== null) return closePromise;
      accepting = false;
      revisionListeners.clear();
      const admitted = [...pending, awaitPublicationIdle()];
      closePromise = Promise.allSettled(admitted).then(async (results) => {
        cursor.close();
        const pumpResults = pump === null ? [] : await Promise.allSettled([pump]);
        const failures: Error[] = [];
        for (const result of [...results, ...pumpResults]) {
          if (result.status !== 'rejected') continue;
          const failure = errorFrom(result.reason);
          if (!failures.includes(failure)) failures.push(failure);
        }
        if (failures.length === 1) throw failures[0];
        if (failures.length > 1) {
          throw new AggregateError(failures, 'Workbench Project VFS close failed');
        }
      });
      return closePromise;
    },
  });
}
