/**
 * What the two ends of a split `MessagePort` pair know of each other (ADR-0447): shared words that
 * travel beside the port whenever `worker_threads` moves it, for a browser tells a port neither that its
 * other end closed nor that the thread it lived in ended. Each end counts what it posts, so the other
 * hears its `'close'` after all of it. Needs `Atomics.waitAsync`, as a thread itself does.
 */

/** Messages each side posted. */
const POSTED = 0;
const OVER = 2;
/** 1: the program of the thread it was sent to has it. */
const GIVEN = 4;
const WORDS = 6;

/** It closed, or its thread ended. */
const ENDED = 1;
/** It went where nobody can tell: through a port, a `BroadcastChannel`. */
const LOST = 2;

type WaitAsync = (
  cells: Int32Array,
  index: number,
  value: number,
) => { readonly async: boolean; readonly value: Promise<string> | string };
const { add, load, store, compareExchange, notify } = Atomics;
const waitAsync =
  typeof (Atomics as { waitAsync?: unknown }).waitAsync === 'function'
    ? (Atomics as unknown as { waitAsync: WaitAsync }).waitAsync
    : undefined;
const apply = Reflect.apply;
const then = Promise.prototype.then;
/** Before a guest may replace `crypto`. */
const randomUUID = globalThis.crypto?.randomUUID?.bind(globalThis.crypto);

/** An end of a pair, as messages carry it. */
export interface PortEnd {
  readonly id: string;
  readonly side: 0 | 1;
  readonly cells: Int32Array;
}

/** A moved port with its end. */
export interface MovedPort extends PortEnd {
  readonly port: MessagePort;
  /** Messages it had received where it was. */
  readonly arrived: number;
  /** What it posts and what it hears as bytes (ADR-0653); absent where messages were before the split. */
  readonly writes?: SharedArrayBuffer | null;
  readonly reads?: SharedArrayBuffer | null;
}

/** Posts kept by ports read before they came: a wait for their answer would never end, an exit lose them. */
export const latePosts = { unsent: 0 };

const SWEEP_FROM = 64;
/** Ends of ports. A thread may be handed one with each call, so it drops those that are `gone` each time it has doubled. */
export class PortEnds extends Map<string, PortEnd> {
  #sweepAt = SWEEP_FROM;

  add(key: string, end: PortEnd, gone: (end: PortEnd) => boolean): void {
    if (this.size >= this.#sweepAt) {
      for (const [old, one] of this) if (gone(one)) this.delete(old);
      this.#sweepAt = Math.max(SWEEP_FROM, this.size * 2);
    }
    this.set(key, end);
  }
}

export const otherOf = ({ id, side, cells }: PortEnd): PortEnd => ({
  id,
  cells,
  side: side === 0 ? 1 : 0,
});
export const keyOf = ({ id, side }: PortEnd): string => `${side}${id}`;

/** The first end of a pair that is about to split; `posted` by each until now. */
export function linkPair(posted: number, postedByOther: number): PortEnd {
  const cells = new Int32Array(new SharedArrayBuffer(WORDS * 4));
  cells[POSTED] = posted;
  cells[POSTED + 1] = postedByOther;
  return { id: `${randomUUID?.()}`, side: 0, cells };
}

export const postedBy = ({ cells, side }: PortEnd): number => load(cells, POSTED + side);
/** After the post itself: one its thread's end cut off is not waited for. */
export const countPost = ({ cells, side }: PortEnd): number => add(cells, POSTED + side, 1);
export const isOver = ({ cells, side }: PortEnd): boolean => load(cells, OVER + side) === ENDED;
/** Over or lost: its words change no more. */
export const isSettled = ({ cells, side }: PortEnd): boolean => load(cells, OVER + side) !== 0;
export const isLost = ({ cells, side }: PortEnd): boolean => load(cells, OVER + side) === LOST;

export const isGiven = ({ cells, side }: PortEnd): boolean => load(cells, GIVEN + side) === 1;
export const setGiven = ({ cells, side }: PortEnd, given: boolean): number =>
  store(cells, GIVEN + side, given ? 1 : 0);

const settle = ({ cells, side }: PortEnd, how: number): void => {
  if (compareExchange(cells, OVER + side, 0, how) === 0) notify(cells, OVER + side);
};
export const endOver = (end: PortEnd): void => settle(end, ENDED);
export const loseEnd = (end: PortEnd): void => settle(end, LOST);

/** Runs `settled` once `end` is over or lost: at once, or on a later turn. */
export function onSettled({ cells, side }: PortEnd, settled: () => void): void {
  const wait = waitAsync?.(cells, OVER + side, 0);
  if (wait?.async) apply(then, wait.value, [settled]);
  else settled();
}

/** Ends the waits of `onSettled` for `end`, which keep its words: the pair's other end, which made them, is over. */
export const stopWaiting = ({ cells, side }: PortEnd): number => notify(cells, OVER + side);
