/** What passes a running install in the package queue (ADR-0309). */
import type { ShadowSubstitutionPlan } from '@riftydev/npm-client/internal';
import { inPackageScript } from '../glue/install-in-script.ts';
import type {
  PackageAcquisitionCommand,
  PackageAcquisitionResult,
  PackageFifoReservation,
  PackageTreeAdmission,
} from './package-acquisition-types.ts';

export interface CommandQueueEntry {
  readonly kind: 'command';
  readonly admission: number;
  readonly command: PackageAcquisitionCommand;
  readonly resolve: (value: PackageAcquisitionResult) => void;
  readonly reject: (reason: unknown) => void;
  state: 'queued' | 'active' | 'cancelled';
  queuedAbortCleanup: (() => void) | null;
}

export interface ChildAdmissionQueueEntry {
  readonly kind: 'child-admission';
  readonly admission: number;
  readonly root: string;
  readonly resolve: (value: PackageFifoReservation<PackageTreeAdmission>) => void;
  readonly reject: (reason: unknown) => void;
}

export type QueueEntry = CommandQueueEntry | ChildAdmissionQueueEntry;
type Passes = (entry: QueueEntry) => boolean;

/** The tree is as it was: only what needs a finished one, or replaces the project, waits. */
export const besideDownload: Passes = (entry) =>
  entry.kind === 'child-admission' ||
  entry.command.type === 'package-json-edit' ||
  (entry.command.type === 'guarded-mutation' && entry.command.settledTree !== true);

/** The tree is written and gets its mark once saved: a process that starts waits to find it marked. */
export const besideSaving =
  (root: string): Passes =>
  (entry) =>
    entry.kind === 'command' &&
    entry.command.type === 'guarded-mutation' &&
    entry.command.staysOutOf?.(root) === true;

/** The tree is being written. */
export const besidePlacing =
  (root: string): Passes =>
  (entry) =>
    entry.kind === 'child-admission' || besideSaving(root)(entry);

/** What a running install script may have asked for: waiting for its install would never end. */
export const besideScripts: Passes = (entry) =>
  besideDownload(entry) ||
  (entry.kind === 'command' &&
    entry.command.type === 'terminal-install' &&
    inPackageScript(entry.command.context?.env ?? {}));

export interface InstallWindow {
  readonly root: string;
  /** Of the tree the processes started meanwhile find. */
  readonly plan: ShadowSubstitutionPlan;
  readonly passes: Passes;
}

interface OpenWindow extends InstallWindow {
  closed: boolean;
  draining: boolean;
  drained: Promise<void> | undefined;
}

/** The windows open now, the innermost last: a script may start an install in a directory of its own. */
export class InstallWindows {
  readonly #open: OpenWindow[] = [];

  constructor(
    private readonly queue: QueueEntry[],
    private readonly run: (entry: QueueEntry) => Promise<void>,
  ) {}

  of(root: string): InstallWindow | undefined {
    return this.#open.find((window) => window.root === root);
  }

  /** Whether a window takes what is queued now; without one it waits for the install. */
  drain(): boolean {
    const window = this.#open.at(-1);
    if (window === undefined) return false;
    // What an entry asks for in its first turn finds this drain at work.
    if (!window.draining) {
      window.draining = true;
      window.drained = this.#drain(window);
    }
    return true;
  }

  /** Until the returned function is called; it settles once nothing that passed still runs. */
  open(options: InstallWindow): () => Promise<void> {
    const window: OpenWindow = { ...options, closed: false, draining: false, drained: undefined };
    this.#open.push(window);
    this.drain();
    return async () => {
      if (window.closed) return;
      window.closed = true;
      await window.drained;
      this.#open.splice(this.#open.indexOf(window), 1);
      // What came in for the script that started this install.
      this.drain();
    };
  }

  async #drain(window: OpenWindow): Promise<void> {
    while (!window.closed) {
      const next = this.queue.findIndex(window.passes);
      if (next < 0) break;
      const [entry] = this.queue.splice(next, 1);
      await this.run(entry!);
    }
    // In the turn that found nothing: what comes in after it starts a drain of its own.
    window.draining = false;
  }
}
