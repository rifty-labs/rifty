import { primordials } from '@riftydev/io';

import type { createTimerScope } from './timers.ts';

export interface SameRealmCallbacks {
  readonly timers: ReturnType<typeof createTimerScope>;
  readonly invoke: (run: () => void) => void;
  readonly end: AbortSignal;
  readonly submitted: Set<() => void>;
  readonly run: <T>(fn: () => T) => T;
  readonly wake: () => void;
  readonly retired: () => boolean;
  /** Its loop goes on. */
  readonly holdsLoop: () => boolean;
}

interface NodeProcessBootstrapIdentity {
  readonly pid: number;
  readonly ppid: number;
}

export interface ActiveNodeProcessBootstrap {
  readonly process: object;
  readonly identity: NodeProcessBootstrapIdentity | null;
  readonly federated: boolean;
}

// The active-process lookup runs on guest-reachable paths (node:events' `process` binding,
// ADR-0580) after a guest may have replaced intrinsics: primordials only
// (`tools/checks/primordials-only.mjs`).
const { ObjectFreeze, SafeWeakMap } = primordials;
const identities = new SafeWeakMap<
  object,
  { identity: NodeProcessBootstrapIdentity; callbacks: SameRealmCallbacks | undefined }
>();
let activeProcess: object | null = null;
let activeProcessFederated = false;

export function attachNodeProcessBootstrapIdentity(
  process: object,
  identity: NodeProcessBootstrapIdentity,
  callbacks?: SameRealmCallbacks,
): void {
  identities.set(process, {
    identity: ObjectFreeze({ pid: identity.pid, ppid: identity.ppid }),
    callbacks,
  });
}

export function sameRealmCallbacks(
  process: object | null = activeProcess,
): SameRealmCallbacks | undefined {
  return process === null ? undefined : identities.get(process)?.callbacks;
}

/** `run` as a callback of the process that asks: what it throws is a same-realm child's own. */
export function forItsProcess(run: () => void): () => void {
  const owner = sameRealmCallbacks();
  return owner ? () => owner.invoke(run) : run;
}

export function readNodeProcessBootstrapIdentity(
  process: object,
): NodeProcessBootstrapIdentity | null {
  return identities.get(process)?.identity ?? null;
}

/** Runtime-owned realm binding; guest replacement of globalThis.process cannot replace it. */
export function setActiveNodeProcessBootstrap(process: object | null, federated = false): void {
  activeProcess = process;
  activeProcessFederated = process === null ? false : federated;
}

/** The active process alone: no intrinsic a guest can replace (`nextTick`'s `_exiting` read). */
export function readActiveNodeProcess(): object | null {
  return activeProcess;
}

export function readActiveNodeProcessBootstrap(): ActiveNodeProcessBootstrap | null {
  if (activeProcess === null) return null;
  return {
    process: activeProcess,
    identity: readNodeProcessBootstrapIdentity(activeProcess),
    federated: activeProcessFederated,
  };
}
