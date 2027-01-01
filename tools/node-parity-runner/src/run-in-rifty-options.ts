import type { NodeCliEvalVfsMutation } from './node-cli-eval-vfs-observer.ts';
import type { ParityCase } from './types.ts';

export type NodeCliEvalVfsFault =
  | 'child-local-transient-decoder-file'
  | 'child-local-transient-source-file'
  | 'sab-remote-transient-source-file'
  | 'workbench-owner-transient-source-file';

export interface NodeCliEvalVfsProbe {
  readonly expectedGuestMutations: readonly NodeCliEvalVfsMutation[];
  readonly fault?: NodeCliEvalVfsFault;
}

export type NodeCliEvalBootstrapFault =
  | 'wrong-protocol'
  | 'missing-source'
  | 'missing-print'
  | 'missing-exec-argv'
  | 'missing-remote-fs'
  | 'source-not-string'
  | 'print-not-boolean'
  | 'exec-argv-not-array'
  | 'remote-fs-not-boolean'
  | 'extra-launch-field'
  | 'exec-argv-first-not-string'
  | 'exec-argv-middle-not-string'
  | 'exec-argv-last-not-string'
  | 'program-bin'
  | 'program-node-serve'
  | 'invalid-ipc';

export interface NodeCliEvalPreviewExpectation {
  readonly port: number;
  readonly status: number;
  readonly body: string;
}

export type NodeCliEvalPreviewProbe = Readonly<Record<string, NodeCliEvalPreviewExpectation>>;
export type PhysicalStdioDeliveryFault = 'stderr-before-two-stdout';
export type NodeCliEvalPreEntryFault = 'quickjs-readiness-rejection';

export interface RunInRiftyOptions {
  /** Same-realm fault-injection seam for the browser MessageChannel boundary. */
  readonly createMessageChannel?: () => MessageChannel;
  /** Receiver-side deadline for processing the stdin EOF transport frame. */
  readonly stdinTimeoutMs?: number;
  /**
   * The case's whole run. A Worker's is its parent's deadline (30 s), and settlement still awaits
   * termination; an in-realm case's (its drain cap and 20 s) is read between its tasks, from the first.
   */
  readonly caseTimeoutMs?: number;
  /** Physical eval-only source-carrier audit; serializable across the disposable Worker. */
  readonly nodeCliEvalVfsProbe?: NodeCliEvalVfsProbe;
  /** Physical eval-only scoped-preview audit; serializable across the disposable Worker. */
  readonly nodeCliEvalPreviewProbe?: NodeCliEvalPreviewProbe;
  /** Physical eval-only raw corrupt-input injection, downstream of the host builder. */
  readonly nodeCliEvalBootstrapFault?: NodeCliEvalBootstrapFault;
  /** Physical eval-only async pre-entry rejection at the QuickJS readiness boundary. */
  readonly nodeCliEvalPreEntryFault?: NodeCliEvalPreEntryFault;
  /** Physical cross-port delivery inversion; leaves control IPC FIFO intact. */
  readonly physicalStdioDeliveryFault?: PhysicalStdioDeliveryFault;
  /** The case's fs on rifty's OPFS-backed store (`run-in-rifty-store.ts`), not the memory one. */
  readonly opfsStore?: true;
  /** The case's fs in the Workbench guest namespace (`run-in-rifty-store.ts`): several mounts; cjs/esm only. */
  readonly guestMounts?: true;
  /** That store is another realm's, reached by the real RPC client and handlers; this realm's cases only. */
  readonly remoteStore?: true;
}

/** Options refused unless the case is `kind: 'node-cli-eval'`. */
export const NODE_CLI_EVAL_ONLY_OPTIONS = [
  'nodeCliEvalVfsProbe',
  'nodeCliEvalPreviewProbe',
  'nodeCliEvalBootstrapFault',
  'nodeCliEvalPreEntryFault',
] as const satisfies readonly (keyof RunInRiftyOptions)[];

/** The case leaves its realm changed for the next one: it runs in a disposable Worker. */
export function changesItsRealm(testCase: ParityCase): boolean {
  return Boolean(testCase.patchesSharedRealm || testCase.composedWithoutNet || testCase.nodeFetch);
}

/** Why the case cannot have the store its options ask for, or `null`. */
export function refusedStore(testCase: ParityCase, options: RunInRiftyOptions): string | null {
  const plain = testCase.kind === undefined || testCase.kind === 'cjs' || testCase.kind === 'esm';
  // The namespace is the case realm's store: a physical child has its own, an OPFS case another;
  // setup is rooted at `/`, above every mount.
  if (options.guestMounts && (options.opfsStore || !plain || testCase.setup))
    return 'RunInRiftyOptions.guestMounts requires kind cjs or esm, no opfsStore, no setup';
  if (options.remoteStore && (options.opfsStore || !plain || changesItsRealm(testCase)))
    return 'RunInRiftyOptions.remoteStore requires kind cjs or esm in this realm, no opfsStore';
  return null;
}
