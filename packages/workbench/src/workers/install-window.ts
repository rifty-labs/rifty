/** What passes a running install in the package queue (ADR-0309). */
import type { ShadowSubstitutionPlan } from '@riftydev/npm-client/internal';
import { inPackageScript } from '../glue/install-in-script.ts';
import { type MaybeSync, chain, later, loop } from './maybe-sync.ts';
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

/** The tree is written and gets its mark once saved: a process that starts waits to find it marked. */
export const besideSaving =
  (root: string): Passes =>
  (entry) =>
    entry.kind === 'command' &&
    entry.command.type === 'guarded-mutation' &&
    entry.command.staysOutOf?.(root) === true;

/** What the install reads and writes is its own from start to end; a process finds it as it is. */
export const besideInstall =
  (root: string): Passes =>
  (entry) =>
    entry.kind === 'child-admission' || besideSaving(root)(entry);

/** What a running install script may have asked for: waiting for its install would never end. */
export const besideScripts: Passes = (entry) =>
  entry.kind === 'child-admission' ||
  entry.command.type === 'package-json-edit' ||
  (entry.command.type === 'guarded-mutation' && entry.command.settledTree !== true) ||
  (entry.command.type === 'terminal-install' && inPackageScript(entry.command.context?.env ?? {}));

interface InstallPhase {
  /** Of the tree the processes started meanwhile find. */
  readonly plan: ShadowSubstitutionPlan;
  readonly passes: Passes;
}

interface OpenWindow {
  readonly root: string;
  phase: InstallPhase;
  closed: boolean;
  draining: boolean;
  drained: Promise<void> | undefined;
}

/** One of each running install, the innermost last: a script may start one in its own directory. */
export class InstallWindows {
  readonly #open: OpenWindow[] = [];

  constructor(
    private readonly queue: QueueEntry[],
    private readonly runNow: (entry: QueueEntry) => MaybeSync<void>,
  ) {}

  /** Now, of the install that runs in `root`. */
  of(root: string): InstallPhase | undefined {
    return this.#of(root)?.phase;
  }

  #of(root: string): OpenWindow | undefined {
    return this.#open.find((window) => window.root === root);
  }

  /** Whether a window takes what is queued now; without one it waits for the install. */
  drain(): boolean {
    const window = this.#open.at(-1);
    if (window === undefined) return false;
    // What an entry asks for in its first turn finds this drain at work.
    if (!window.draining) {
      window.draining = true;
      window.drained = later(() => this.#drainNow(window));
    }
    return true;
  }

  /** The install in `root` goes over to `phase`, until the returned function is called. Both settle
   * once nothing that passed before still runs. */
  async enter(root: string, phase: InstallPhase): Promise<() => Promise<void>> {
    const own = this.#of(root);
    if (own) {
      const before = own.phase;
      await this.#turn(own, phase);
      return () => this.#turn(own, before);
    }
    const window = { root, phase, closed: false, draining: false, drained: undefined };
    this.#open.push(window);
    this.drain();
    return async () => {
      await this.#close(window);
      this.#open.splice(this.#open.indexOf(window), 1);
      // What came in for the script that started this install.
      this.drain();
    };
  }

  async #turn(window: OpenWindow, phase: InstallPhase): Promise<void> {
    await this.#close(window);
    window.phase = phase;
    window.closed = false;
    this.drain();
  }

  async #close(window: OpenWindow): Promise<void> {
    window.closed = true;
    await window.drained;
  }

  /** In this turn while each entry answers in it (ADR-0667). It ends in the turn that finds
   * nothing: what comes in after it starts a drain of its own. */
  #drainNow(window: OpenWindow): MaybeSync<void> {
    const release = (): void => {
      window.draining = false;
    };
    const next = (): (() => MaybeSync<void>) | undefined => {
      const index = window.closed ? -1 : this.queue.findIndex(window.phase.passes);
      if (index < 0) {
        if (!window.closed)
          for (const entry of this.queue)
            if (entry.kind === 'command' && 'waits' in entry.command) entry.command.waits?.();
        release();
        return undefined;
      }
      const [entry] = this.queue.splice(index, 1);
      return () => this.runNow(entry!);
    };
    return chain(
      () => loop(next),
      () => undefined,
      (error) => {
        release();
        throw error;
      },
    );
  }
}
