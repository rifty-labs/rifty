/**
 * When a parent hears that its child died of a signal (ADR-0749): Node's SIGCHLD, read by a poll of
 * the parent's loop some time after the death. Until then the child is a zombie: in the table,
 * `kill` answers for it, nothing of it runs.
 */
import type { ProcessHandle } from './process-handle.ts';

/** The loop of a child's parent, a Node program. */
export interface ParentLoop {
  /** It takes no more events. */
  ended(): boolean;
  /** Runs `hear` as an event of its own; returns its cancel. */
  deliver(hear: () => void): () => void;
  /** Runs `then` one turn of the loop (a `setImmediate`) later; it does not hold the loop. */
  turn(then: () => void): void;
}

/**
 * Stands for the time a process takes to die, an OS reading in Node (~1 ms on a quiet machine): the
 * smallest value no gated row saw earlier than Node before the floor below (ADR-0749). From the death.
 */
export const REAP_AFTER_MS = 3;
/**
 * The floor under it: a parent kept off its CPU past `REAP_AFTER_MS` still makes this many turns of
 * its loop first. The gate's longest `setImmediate` chain, which Node's majority keeps ahead of the
 * `'exit'`, 4, and one.
 */
export const REAP_AFTER_TURNS = 5;

const HOST_SET_TIMEOUT = /* @__PURE__ */ globalThis.setTimeout.bind(globalThis);
const HOST_CLEAR_TIMEOUT = /* @__PURE__ */ globalThis.clearTimeout.bind(globalThis);

export interface Zombie {
  /** Heard now: its parent ends, or its host ends the child. */
  reapNow(): void;
}

interface Waiting extends Zombie {
  readonly child: ProcessHandle;
  readonly loop: ParentLoop;
  /** Its time has come: heard once those ahead are. */
  ripe: boolean;
  cancel(): void;
}

const loops = /* @__PURE__ */ new WeakMap<ProcessHandle, ParentLoop>();
/** A parent's zombies in the order of their deaths, in which it hears them. */
const zombies = /* @__PURE__ */ new Map<number, Waiting[]>();

/** `child`'s parent is a program with this loop: without one, a host's glue, it hears at once. */
export function heardByLoop(child: ProcessHandle, loop: ParentLoop): void {
  loops.set(child, loop);
}

function hearFirst(dead: readonly Waiting[]): void {
  const first = dead[0];
  if (!first?.ripe) return;
  first.ripe = false; // On its way.
  first.cancel = first.loop.deliver(first.reapNow);
}

/**
 * `hear`: the child's `'exit'`, `'close'`, the end of its pid. Later for a death of a signal, or an
 * end of its own behind its dead siblings, of a program's own child: the zombie it is until then.
 */
export function hearInTurn(
  child: ProcessHandle,
  ofSignal: boolean,
  hear: () => void,
): Zombie | undefined {
  const loop = loops.get(child);
  const { ppid } = child;
  if (!loop || loop.ended() || !(ofSignal || zombies.has(ppid))) {
    hear();
    return undefined;
  }
  const dead = zombies.get(ppid) ?? [];
  zombies.set(ppid, dead);
  const zombie: Waiting = {
    child,
    loop,
    ripe: !ofSignal,
    cancel() {},
    reapNow() {
      const at = dead.indexOf(zombie);
      if (at < 0) return;
      zombie.cancel();
      dead.splice(at, 1);
      if (dead.length === 0) zombies.delete(ppid);
      try {
        hear();
      } finally {
        hearFirst(dead);
      }
    },
  };
  dead.push(zombie);
  if (ofSignal) {
    let waits = 2;
    const ripen = (): void => {
      if (--waits > 0 || !dead.includes(zombie)) return;
      zombie.ripe = true;
      hearFirst(dead);
    };
    const turn = (left: number): void => (left === 0 ? ripen() : loop.turn(() => turn(left - 1)));
    turn(REAP_AFTER_TURNS);
    const timer = HOST_SET_TIMEOUT(ripen, REAP_AFTER_MS);
    zombie.cancel = () => HOST_CLEAR_TIMEOUT(timer);
  }
  return zombie;
}

/** Dead, its parent not told: its codes are not out yet. */
export function isZombie(child: ProcessHandle): boolean {
  return zombies.get(child.ppid)?.some((zombie) => zombie.child === child) === true;
}

/** `ppid`, which has no record of its own to end, ends: its zombies go with it. A realm that outlives its process owes this call. */
export function reapChildren(ppid: number): void {
  for (const zombie of [...(zombies.get(ppid) ?? [])]) zombie.reapNow();
}
