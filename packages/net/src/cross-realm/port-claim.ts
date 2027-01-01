/**
 * `listen(port)` where the processes share no memory (ADR-0731, no-COI): the port is the Web Lock
 * `rifty:port:<n>`, which answers for its owner while that one computes. The lock of a killed owner is
 * held on for a time without a bound (2 s of its killer's own thread, more for a nested one), so a living
 * one says itself that it is there, once it is free to.
 */
import { deferTick, leavePort } from '@riftydev/io';
import { bindFrame } from '@riftydev/io/internal';

import { type PortHandler, holdLoop } from '../port-registrations.ts';
import { dropBacklog, openBacklog } from './loopback.ts';
import { leavePortLock, takePortLock } from './realm-life.ts';

// Now: a program may put a clock of its own in their place (a test's fake timers).
const { setTimeout, setInterval, clearInterval } = globalThis;

/** Of two that listen at one time the one that waits asks the other before it serves. */
const ASK_MS = 50;
/** An owner silent for so long is taken for a living one: it may wait, its thread blocked, for the claimant. */
export const SILENT_OWNER_MS = 30_000;

const claiming = new Map<
  number,
  {
    readonly won: Promise<boolean>;
    readonly abandon: () => void;
    readonly drop: () => void;
    readonly onDrop: Set<() => void>;
    asked: boolean;
    readonly handler: unknown;
  }
>();

/** This realm has an open claim on `port`: another `listen` of it here is refused, as in Node. */
export function isPortClaimed(port: number): boolean {
  return claiming.has(port);
}

/** Handlers of the ports being bound, those they get when the claim is won. */
export function claimedHandlers(): readonly unknown[] {
  return [...claiming.values()].map(({ handler }) => handler);
}

/**
 * The program ended: its claims (none of `before`'s) go, and nothing of it hears of them. `true`: a
 * request waited for one, and still does. `takes`: whether that end takes the server it is for.
 */
export function dropClaims(
  before: ReadonlySet<unknown>,
  takes: (handler: unknown) => boolean = () => true,
): boolean {
  let asked = false;
  for (const claim of claiming.values()) {
    if (before.has(claim.handler) || !takes(claim.handler)) continue;
    asked ||= claim.asked;
    claim.drop();
  }
  return asked;
}

/** The server was closed before its claim settled: the port is free at once. */
export function abandonClaim(port: number): void {
  claiming.get(port)?.abandon();
}

/**
 * Node binds inside `listen()`: a request made right after it finds the server. Here it waits
 * for this realm's open claim. `false`: none is open, or it was lost. A dropped one never settles:
 * `onDrop` is called instead. A request gives none: it is one left open (`dropClaims`).
 */
export async function claimWon(port: number, onDrop?: () => void): Promise<boolean> {
  const claim = claiming.get(port);
  if (claim) {
    if (onDrop) claim.onDrop.add(onDrop);
    else claim.asked = true;
  }
  return (await claim?.won) ?? false;
}

/**
 * Takes `port` for this realm: `false` when another one has it (the caller emits `EADDRINUSE`). Only
 * for an explicit port. Holds its own program until the outcome, not one that runs beside it.
 * `claimed` is told in a tick of the caller's, the one that ends the claim: until its server has the
 * port no other `listen` of this realm finds it free.
 */
export function claimPort(
  port: number,
  handler?: PortHandler,
  claimed?: (won: boolean) => void,
): Promise<boolean> {
  const over = new AbortController();
  const onDrop = new Set<() => void>();
  let settle!: (won: boolean) => void;
  const won = new Promise<boolean>((resolve) => {
    settle = resolve;
  });
  const outcome = bindFrame((won: boolean) => deferTick(() => finish(won)));
  const backlog = openBacklog(port, () => outcome(false));
  let open = true;
  const stop = (): void => {
    open = false;
    claiming.delete(port);
    clearInterval(clock);
    unhold();
    backlog.settled();
  };
  const giveUp = (): void => {
    over.abort();
    leavePortLock(port); // Granted, and refused before it was won.
    dropBacklog(port);
  };
  const finish = (won: boolean): void => {
    if (!open) return;
    stop();
    if (!won) giveUp();
    settle(won);
    claimed?.(won);
  };
  const unhold = holdLoop();
  let asked = 0;
  const clock = setInterval(() => {
    backlog.ask();
    // Counted, not timed: a thread that computed hears of its grant before the next one.
    if (++asked === SILENT_OWNER_MS / ASK_MS) outcome(false);
  }, ASK_MS);
  (clock as { unref?(): void }).unref?.();
  claiming.set(port, {
    won,
    abandon: () => finish(false),
    drop: () => {
      stop();
      giveUp();
      for (const dropped of onDrop) dropped();
    },
    onDrop,
    asked: false,
    handler,
  });
  // An owner that let go may have refused before: its answer is here already.
  takePortLock(port, over.signal, () => setTimeout(outcome, 0, true));
  backlog.ask();
  return won;
}

/** Gives up a port of this realm: on `close()`, or as its program ends. */
export function releasePort(port: number): void {
  leavePort(port);
  dropBacklog(port);
  leavePortLock(port);
}
