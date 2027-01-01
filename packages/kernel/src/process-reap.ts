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
 * smallest value no gated row sees earlier than Node (ADR-0749). Counted from the death.
 */
export const REAP_AFTER_MS = 3;
/**
 * The floor under it: a parent kept off its CPU past `REAP_AFTER_MS` still makes this many turns of
 * its loop first. Node's longest gated `setImmediate` chain ahead of the `'exit'`, 4, and one.
 */
export const REAP_AFTER_TURNS = 5;

const HOST_SET_TIMEOUT = /* @__PURE__ */ globalThis.setTimeout.bind(globalThis);
const HOST_CLEAR_TIMEOUT = /* @__PURE__ */ globalThis.clearTimeout.bind(globalThis);

export interface Zombie {
  /** Heard now: its parent ends, or its host ends the child. */
  reapNow(): void;
}

interface Waiting extends Zombie {
  /** The ends that come behind it. */
  readonly behind: (() => void)[];
}

const loops = /* @__PURE__ */ new WeakMap<ProcessHandle, ParentLoop>();
/** A parent's zombies, the longest dead first. */
const zombies = /* @__PURE__ */ new Map<number, Waiting[]>();

/** `child`'s parent is a program with this loop: without one, a host's glue, it hears at once. */
export function heardByLoop(child: ProcessHandle, loop: ParentLoop): void {
  loops.set(child, loop);
}

/**
 * The loop that hears `child`'s end later: a death of a signal, or an end of its own behind its
 * dead siblings. Undefined: it is heard now.
 */
export function laterLoop(child: ProcessHandle, ofSignal: boolean): ParentLoop | undefined {
  const loop = loops.get(child);
  return loop && !loop.ended() && (ofSignal || zombies.has(child.ppid)) ? loop : undefined;
}

/** `hear`: the child's `'exit'`, `'close'`, the end of its pid. */
export function awaitReap(
  ppid: number,
  loop: ParentLoop,
  ofSignal: boolean,
  hear: () => void,
): Zombie {
  const dead = zombies.get(ppid) ?? [];
  zombies.set(ppid, dead);
  let cancel = (): void => {};
  const due = (): void => {
    cancel = loop.deliver(zombie.reapNow);
  };
  const zombie: Waiting = {
    behind: [],
    reapNow() {
      const at = dead.indexOf(zombie);
      if (at < 0) return;
      cancel();
      dead.splice(at, 1);
      if (dead.length === 0) zombies.delete(ppid);
      try {
        hear();
      } finally {
        for (const next of zombie.behind) next();
      }
    },
  };
  const last = dead.at(-1);
  if (!ofSignal && last) last.behind.push(due);
  else {
    let turns = REAP_AFTER_TURNS;
    let ripe = false;
    const turned = (): void => {
      if (--turns > 0) loop.turn(turned);
      else if (ripe && dead.includes(zombie)) due();
    };
    loop.turn(turned);
    const timer = HOST_SET_TIMEOUT(() => {
      ripe = true;
      if (turns <= 0) due();
    }, REAP_AFTER_MS);
    cancel = () => HOST_CLEAR_TIMEOUT(timer);
  }
  dead.push(zombie);
  return zombie;
}

/** `ppid`, which has no record of its own to end, ends: its zombies go with it. */
export function reapChildren(ppid: number): void {
  for (const zombie of [...(zombies.get(ppid) ?? [])]) zombie.reapNow();
}
