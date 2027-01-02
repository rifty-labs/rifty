const mathCeilPrimordial = Math.ceil;
const reflectApplyPrimordial = Reflect.apply;
const definePropertyPrimordial = Object.defineProperty;
const SetPrimordial = Set;
const setAddPrimordial = Set.prototype.add;
const setDeletePrimordial = Set.prototype.delete;
const setForEachPrimordial = Set.prototype.forEach;
const setSizeGetter = Object.getOwnPropertyDescriptor(Set.prototype, 'size')!.get!;
const MAX_TIMER_MS = 0x7fffffff;
const WAIT_PUMP_MIN_MS = 1;
const WAIT_PUMP_MAX_MS = 16;
const FAST_PUMP_MAX_MS = 4;

/** Append an own indexed element without invoking `Array.prototype[i]` setters or `Array.prototype.push`. */
function appendOwn<T>(list: T[], value: T): void {
  definePropertyPrimordial(list, list.length, {
    __proto__: null,
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  } as PropertyDescriptor);
}

/** Load-time captured host timer primitives (unaffected by `installTimerGlobals` or guest patches). */
export interface HostTimers {
  readonly setTimeout: typeof globalThis.setTimeout;
  readonly clearTimeout: typeof globalThis.clearTimeout;
  readonly setImmediate?: (cb: () => void) => unknown;
  readonly clearImmediate?: (id: unknown) => void;
}

export function captureHostTimers(): HostTimers {
  const g = globalThis as typeof globalThis & {
    setImmediate?: (cb: () => void) => unknown;
    clearImmediate?: (id: unknown) => void;
  };
  return {
    setTimeout: g.setTimeout.bind(g),
    clearTimeout: g.clearTimeout.bind(g),
    setImmediate: typeof g.setImmediate === 'function' ? g.setImmediate.bind(g) : undefined,
    clearImmediate: typeof g.clearImmediate === 'function' ? g.clearImmediate.bind(g) : undefined,
  };
}

export function resolveHostTimers(
  state: {
    readonly hostSetTimeout: typeof globalThis.setTimeout;
    readonly hostTimers?: HostTimers;
  },
  fallback: HostTimers,
  immediateTick = false,
): HostTimers {
  const base = state.hostTimers ?? fallback;
  return {
    setTimeout: state.hostSetTimeout,
    clearTimeout: base.clearTimeout,
    setImmediate: immediateTick ? base.setImmediate : undefined,
    clearImmediate: immediateTick ? base.clearImmediate : undefined,
  };
}

/**
 * `'beforeExit'` on a drained loop; false = nothing heard it, so the process ends. `alive` is called
 * if the loop is `held` once the listeners and their microtasks ran, as Node's `uv_loop_alive`: the
 * event is due again when that is done.
 */
export function runBeforeExitTurn(
  state: { readonly tickHops: number; readonly onHopsDone: (() => void)[] },
  runTurn: <T>(fn: () => T) => T,
  emitBeforeExit: () => boolean,
  enqueueMicrotask: (cb: () => void) => void,
  held: () => boolean,
  alive: () => void,
): boolean {
  const heard = runTurn(() => {
    try {
      return emitBeforeExit();
    } catch (error) {
      enqueueMicrotask(() => {
        throw error;
      });
      alive(); // Node's handled uncaught error holds the loop for one turn
      return undefined;
    }
  });
  if (heard !== true) return heard === undefined;
  let turns = 64;
  const sample = (): void => {
    if (turns-- > 0) enqueueMicrotask(sample);
    else if (state.tickHops > 0) {
      appendOwn(state.onHopsDone, () => {
        turns = 64;
        sample();
      });
    } else if (held()) alive();
  };
  sample();
  return true;
}

/** Options controlling `awaitDrain` and `drainProgramEntry`. */
export interface DrainOptions {
  /**
   * Rejects a loop held this long without a moment it was held by nothing: a hang or a leaked
   * handle, not a program whose awaits follow each other. Absent: none, as in Node.
   */
  capMs?: number;
  /** Additional caller-owned handles (e.g. listening ports) that keep this realm alive. */
  hasRef?: () => boolean;
  /** Schedule a check on the MACROTASK queue (seam for tests; defaults to setImmediate / setTimeout 0). */
  scheduleMacrotask?: (cb: () => void) => void;
  /** Monotonic clock (seam for tests; defaults to the machine's). */
  now?: () => number;
  /** The program's entry still evaluates: the cap counts from its end (`drainProgramEntry`). */
  entryPending?: () => boolean;
  /** The caller stopped waiting (a resident listens): resolve, whatever the loop still holds. */
  released?: () => boolean;
  /** The launcher drains the same loop after this: that one emits `'beforeExit'`. */
  followed?: true;
  /** Use load-time `setImmediate` for 0-delay drain turns when available (isolate guest). */
  immediateTick?: true;
}

/** A parked drain waiting for loop-state transitions instead of 1ms polling. */
export interface DrainWake {
  readonly wakeImmediate: () => void;
  readonly wakeMaybe: () => void;
  readonly wakePlatform: () => void;
}

export interface DrainWakeState {
  drains?: Set<DrainWake>;
  wakeCheckQueued?: boolean;
  platformWaits?: number;
  platformFast?: number;
}

const callWakeImmediate = (wake: DrainWake): void => wake.wakeImmediate();
const callWakePlatform = (wake: DrainWake): void => wake.wakePlatform();
const callWakeMaybe = (wake: DrainWake): void => wake.wakeMaybe();

function hasDrains(state: DrainWakeState): state is DrainWakeState & { drains: Set<DrainWake> } {
  return (
    state.drains !== undefined &&
    (reflectApplyPrimordial(setSizeGetter, state.drains, []) as number) > 0
  );
}

function addDrainWake(state: DrainWakeState, wake: DrainWake): void {
  if (state.drains === undefined) state.drains = new SetPrimordial<DrainWake>();
  reflectApplyPrimordial(setAddPrimordial, state.drains, [wake]);
}

function removeDrainWake(state: DrainWakeState, wake: DrainWake): void {
  if (state.drains !== undefined) reflectApplyPrimordial(setDeletePrimordial, state.drains, [wake]);
}

export function wakeDrainsImmediate(state: DrainWakeState): void {
  if (!hasDrains(state)) return;
  reflectApplyPrimordial(setForEachPrimordial, state.drains, [callWakeImmediate]);
}

function wakeDrainsPlatform(state: DrainWakeState): void {
  if (!hasDrains(state)) return;
  reflectApplyPrimordial(setForEachPrimordial, state.drains, [callWakePlatform]);
}

export function hasPlatformTasks(state: DrainWakeState): boolean {
  return (state.platformWaits ?? 0) > 0 || (state.platformFast ?? 0) > 0;
}

/** Track a pending V8 platform task (Atomics.waitAsync / async Wasm) so parked isolates wake to drain it. */
export function trackPlatformTaskIn(
  state: DrainWakeState,
  fast: boolean,
  enqueueMicrotask: (cb: () => void) => void,
): () => void {
  if (fast) state.platformFast = (state.platformFast ?? 0) + 1;
  else state.platformWaits = (state.platformWaits ?? 0) + 1;
  wakeDrainsPlatform(state);
  let live = true;
  return () => {
    if (!live) return;
    live = false;
    if (fast) {
      const n = (state.platformFast ?? 0) - 1;
      state.platformFast = n > 0 ? n : 0;
    } else {
      const n = (state.platformWaits ?? 0) - 1;
      state.platformWaits = n > 0 ? n : 0;
    }
    scheduleWakeCheck(state, enqueueMicrotask);
  };
}

export function scheduleWakeCheck(
  state: DrainWakeState,
  enqueueMicrotask: (cb: () => void) => void,
): void {
  if (!hasDrains(state) || state.wakeCheckQueued) return;
  state.wakeCheckQueued = true;
  enqueueMicrotask(() => {
    state.wakeCheckQueued = false;
    if (!hasDrains(state)) return;
    reflectApplyPrimordial(setForEachPrimordial, state.drains, [callWakeMaybe]);
  });
}

export interface DrainController {
  readonly isScheduled: () => boolean;
  readonly isCapArmed: () => boolean;
  readonly wokenInTick: () => boolean;
  readonly wake: () => void;
  readonly scheduleTick: () => void;
  readonly armCap: (remainingMs: number) => void;
  readonly park: (capRemainingMs?: number) => void;
  readonly settlePump: (capRemainingMs?: number) => void;
  readonly cleanup: () => void;
}

type ArmedKind = 'none' | 'tick' | 'cap' | 'pump';

/** Single-slot timer + wakeup + adaptive V8 platform-task pump controller for one drain. */
export function createDrainController(
  state: DrainWakeState,
  canPark: boolean,
  timers: HostTimers,
  customSchedule: ((cb: () => void) => void) | undefined,
  onTick: () => void,
  onWakeMaybe: () => void,
  enqueueMicrotask?: (cb: () => void) => void,
): DrainController {
  const {
    setTimeout: hostSetTimeout,
    clearTimeout: hostClearTimeout,
    setImmediate: hostSetImmediate,
    clearImmediate: hostClearImmediate,
  } = timers;
  let active = true;
  let armedKind: ArmedKind = 'none';
  let armedDelay = 0;
  let armedImmediate = false;
  let pumpDelay = WAIT_PUMP_MIN_MS;
  let pumpCommitQueued = false;
  let pendingCapMs: number | undefined;
  let inTick = false;
  let woken = false;
  let timerId: unknown;
  const clearTimer = (): void => {
    if (timerId !== undefined) {
      const id = timerId;
      timerId = undefined;
      if (armedImmediate && hostClearImmediate !== undefined) hostClearImmediate(id);
      else hostClearTimeout(id as ReturnType<typeof globalThis.setTimeout>);
    }
    armedKind = 'none';
    armedDelay = 0;
    armedImmediate = false;
  };
  const armDelayed = (kind: 'cap' | 'pump', ms: number): void => {
    if (!active || armedKind === 'tick') return;
    clearTimer();
    const ceiled = mathCeilPrimordial(ms);
    const delay = ceiled > MAX_TIMER_MS ? MAX_TIMER_MS : ceiled > 1 ? ceiled : 1;
    armedKind = kind;
    armedDelay = delay;
    armedImmediate = false;
    timerId = hostSetTimeout(runTick, delay);
  };
  const commitPark = (capRemainingMs?: number): void => {
    if (!active || armedKind === 'tick') return;
    const fast = (state.platformFast ?? 0) > 0;
    const wait = (state.platformWaits ?? 0) > 0;
    if (!fast && !wait) {
      pumpDelay = WAIT_PUMP_MIN_MS;
      if (capRemainingMs !== undefined) armDelayed('cap', capRemainingMs);
      return;
    }
    const maxMs = fast ? FAST_PUMP_MAX_MS : WAIT_PUMP_MAX_MS;
    const delay = pumpDelay > maxMs ? maxMs : pumpDelay;
    const next = delay * 2;
    pumpDelay = next > maxMs ? maxMs : next;
    if (capRemainingMs !== undefined && capRemainingMs < delay) {
      armDelayed('cap', capRemainingMs);
    } else {
      armDelayed('pump', delay);
    }
  };
  const runTick = (): void => {
    timerId = undefined;
    armedKind = 'none';
    armedDelay = 0;
    armedImmediate = false;
    if (!active) return;
    inTick = true;
    woken = false;
    try {
      onTick();
    } finally {
      inTick = false;
    }
  };
  const scheduleTick = (): void => {
    if (!active) return;
    if (customSchedule !== undefined) {
      customSchedule(onTick);
      return;
    }
    if (armedKind === 'tick') return;
    clearTimer();
    armedKind = 'tick';
    if (hostSetImmediate !== undefined) {
      armedImmediate = true;
      timerId = hostSetImmediate(runTick);
    } else {
      armedImmediate = false;
      timerId = hostSetTimeout(runTick, 0);
    }
  };
  const wake = (): void => {
    if (!active) return;
    pumpDelay = WAIT_PUMP_MIN_MS;
    if (inTick) woken = true;
    else scheduleTick();
  };
  const wakePlatform = (): void => {
    if (!active) return;
    pumpDelay = WAIT_PUMP_MIN_MS;
    if (inTick || pumpCommitQueued || armedKind === 'tick') return;
    if (armedKind === 'none' || armedDelay > WAIT_PUMP_MIN_MS) {
      armDelayed('pump', WAIT_PUMP_MIN_MS);
    }
  };
  const watcher: DrainWake = {
    wakeImmediate: wake,
    wakeMaybe() {
      if (active) onWakeMaybe();
    },
    wakePlatform,
  };
  if (canPark) addDrainWake(state, watcher);
  return {
    isScheduled: () => armedKind === 'tick',
    isCapArmed: () => armedKind === 'cap',
    wokenInTick: () => woken,
    wake,
    scheduleTick,
    armCap(remainingMs: number): void {
      armDelayed('cap', remainingMs);
    },
    park(capRemainingMs?: number): void {
      if (!active || armedKind === 'tick') return;
      if (!hasPlatformTasks(state)) {
        pumpDelay = WAIT_PUMP_MIN_MS;
        if (capRemainingMs !== undefined) armDelayed('cap', capRemainingMs);
        return;
      }
      // Defer pump arming past PerformMicrotaskCheckpoint() so a V8 platform task
      // flushed by this very isolate entry settles (and any follow-up waitAsync resets
      // pumpDelay to 1ms or drops waiters to 0) before crossing host timers.
      if (enqueueMicrotask !== undefined) {
        pendingCapMs = capRemainingMs;
        if (!pumpCommitQueued) {
          pumpCommitQueued = true;
          enqueueMicrotask(() => {
            pumpCommitQueued = false;
            const cap = pendingCapMs;
            pendingCapMs = undefined;
            commitPark(cap);
          });
        }
        return;
      }
      commitPark(capRemainingMs);
    },
    settlePump(capRemainingMs?: number): void {
      if (!active || armedKind === 'tick') return;
      pumpDelay = WAIT_PUMP_MIN_MS;
      if (pumpCommitQueued) {
        pendingCapMs = capRemainingMs;
        return;
      }
      if (!hasPlatformTasks(state)) {
        if (armedKind === 'pump') {
          clearTimer();
          if (capRemainingMs !== undefined) armDelayed('cap', capRemainingMs);
        }
        return;
      }
      if (armedKind === 'pump' && armedDelay > WAIT_PUMP_MIN_MS) {
        if (capRemainingMs === undefined || capRemainingMs >= WAIT_PUMP_MIN_MS) {
          armDelayed('pump', WAIT_PUMP_MIN_MS);
        }
      }
    },
    cleanup(): void {
      active = false;
      pumpCommitQueued = false;
      pendingCapMs = undefined;
      clearTimer();
      if (canPark) removeDrainWake(state, watcher);
    },
  };
}

/** The loop a drain judges, and what came to its process from outside while nothing held it. */
export class DrainedLoop {
  readonly #owner: { loop: DrainedLoop | null };
  readonly #held: () => boolean;
  readonly #schedule: (task: () => void) => void;
  #unread: (() => void)[] = [];

  constructor(
    owner: { loop: DrainedLoop | null },
    held: () => boolean,
    schedule: (task: () => void) => void,
  ) {
    this.#owner = owner;
    this.#held = held;
    this.#schedule = schedule;
    owner.loop = this;
  }

  /** Whether anything arrived while nothing held the loop and still waits for `goOn()`. */
  get hasUnread(): boolean {
    return this.#unread.length > 0;
  }

  /** As Node's loop: one nothing holds reads it only if it goes on (`kept`), one that ends never does. */
  read(run: () => void, kept: () => void): void {
    if (this.#held()) run();
    else appendOwn(this.#unread, kept);
  }

  /** It goes on. Each a task of its own: a listener's throw is not the drain's. */
  goOn(schedule = this.#schedule): void {
    const pending = this.#unread;
    if (pending.length === 0) return;
    this.#unread = [];
    for (let i = 0; i < pending.length; i++) schedule(pending[i]!);
  }

  /** The drain stops judging it, and it lives on: a server listens. */
  release(): void {
    this.end();
    this.goOn();
  }

  /** What came for it unread is dropped with it. */
  end(): void {
    if (this.#owner.loop === this) this.#owner.loop = null;
  }
}
