/**
 * When a parent hears that its child died of a signal (ADR-0749): Node's SIGCHLD, read by a poll of
 * the parent's loop some time after the death. Until then the child is a zombie: in the table,
 * `kill` answers for it, nothing of it runs.
 */

/** How a realm's programs hear their children's deaths. */
interface ReapDelivery {
  /** `pid` is a Node program of this realm with a loop, not ending: a host's glue hears at once. */
  hears(pid: number): boolean;
  /** Runs a due reap; returns its cancel. */
  deliver(reap: () => void): () => void;
}

/**
 * Stands for the time a process takes to die, an OS reading in Node (~1 ms on a quiet machine): the
 * smallest value no gated row sees earlier than Node (ADR-0749). Counted from the death.
 */
export const REAP_AFTER_MS = 3;

const HOST_SET_TIMEOUT = /* @__PURE__ */ globalThis.setTimeout.bind(globalThis);
const HOST_CLEAR_TIMEOUT = /* @__PURE__ */ globalThis.clearTimeout.bind(globalThis);
let delivery: ReapDelivery = {
  hears: () => false,
  deliver(reap) {
    reap();
    return () => {};
  },
};

/** runtime-js: its Node processes, an I/O completion of the parent's loop. */
export function setReapDelivery(next: ReapDelivery): void {
  delivery = next;
}

export interface Zombie {
  /** Its parent hears it now: it ends, or its host ends the child. */
  reapNow(): void;
}

interface Sibling {
  readonly ppid: number;
  zombie?: Zombie;
}

/** The zombie being reaped, whose siblings are heard in spawn order around it. */
let reaping: Sibling | undefined;
/** A sibling reaped inside a pass is heard in it, not with its own siblings. */
let passing = false;

/** A program of this realm with a loop hears `pid`'s death later; a host's glue at once. */
export function hearsLater(pid: number): boolean {
  return delivery.hears(pid);
}

/** A zombie's end is being heard: an event of its parent's loop, not inside a sender's call. */
export function isReapingZombie(): boolean {
  return reaping !== undefined;
}

/** `reap`: the child's `'exit'`, `'close'`, the end of its pid. */
export function awaitReap(child: Sibling, reap: () => void): Zombie {
  let reaped = false;
  let drop = (): void => {};
  const once = (): void => {
    if (reaped) return;
    reaped = true;
    const outer = reaping;
    reaping = child;
    try {
      reap();
    } finally {
      reaping = outer;
    }
  };
  const timer = HOST_SET_TIMEOUT(() => {
    drop = delivery.deliver(once);
  }, REAP_AFTER_MS);
  return {
    reapNow() {
      if (reaped) return;
      HOST_CLEAR_TIMEOUT(timer);
      drop();
      once();
    },
  };
}

/**
 * Its parent hears `heard`'s end with its dead siblings: before its `'exit'` (`older`), after it.
 * A zombie's: Node's SIGCHLD pass (libuv `uv__wait_children`), every dead child in spawn order. An
 * end of its own: each zombie first, dead earlier. `spawned`: the table, in spawn order.
 */
export function reapSiblings(
  spawned: Iterable<Sibling>,
  heard: Sibling,
  older: boolean,
  errors: unknown[],
): void {
  if (passing) return;
  const ownEnd = heard !== reaping;
  if (ownEnd && !older) return;
  passing = true;
  let before = true;
  try {
    for (const sibling of [...spawned]) {
      if (sibling === heard) before = false;
      else if (sibling.ppid === heard.ppid && (ownEnd || before === older)) {
        try {
          sibling.zombie?.reapNow();
        } catch (error) {
          errors.push(error);
        }
      }
    }
  } finally {
    passing = false;
  }
}
