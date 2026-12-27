/**
 * The frame a promise was rejected in, which no event of the engine tells (ADR-0636). `then` and
 * `Promise`'s own functions know the promise. An async function's is out of reach, so its frame is kept
 * by the reason, in the order of the rejections, which is that of their events.
 */
import { primordials } from '../primordials/node-primordials.ts';

const { Promise: NativePromise } = primordials;
const hasInstance = primordials.FunctionPrototypeSymbolHasInstance as (
  target: unknown,
  value: unknown,
) => boolean;
export const isPromise = (value: unknown): value is object => hasInstance(NativePromise, value);
export const isObject = (value: unknown): value is object =>
  value !== null && (typeof value === 'object' || typeof value === 'function');
const shift = primordials.ArrayPrototypeShift as (
  frames: (object | null)[],
) => object | null | undefined;
/** The engine's, for work that keeps its own frame; a program's replacement does not reach it. */
export const enqueueMicrotask = globalThis.queueMicrotask;

/** Of the promises known by themselves. */
export const rejected = new primordials.SafeWeakMap<object, object | null>();
interface Rejections {
  /** Of the promises rejected with this reason and not handled. */
  readonly frames: (object | null)[];
  /** The first ones, rejected in a job that is over: who waits for one is resumed no sooner. */
  over: number;
  /** One of several frames was handled, not known which: no more are told. */
  closed: boolean;
}
const reasons = new primordials.SafeWeakMap<object, Rejections>();
/** Promises whose rejection somebody took. */
const met = new primordials.SafeWeakMap<object, true>();

/** A promise nobody can name is rejected with `reason` next, in `frame`. */
export function noteRejection(reason: unknown, frame: object | null): void {
  if (!isObject(reason)) return;
  let of = reasons.get(reason);
  if (of === undefined) {
    of = { frames: [], over: 0, closed: false };
    reasons.set(reason, of);
  }
  if (of.closed) return;
  const { frames } = of;
  frames[frames.length] = frame;
  enqueueMicrotask(() => {
    if (of.over < frames.length) of.over++;
  });
}

/** Somebody took the rejection of `promise`, which its event will not tell. */
export function handled(reason: unknown, promise: unknown): void {
  if (!isObject(reason) || !isPromise(promise) || met.has(promise)) return;
  met.set(promise, true);
  const of = reasons.get(reason);
  // Its frame is its own, or nobody told of it: the program's own `reject`.
  if (of === undefined || of.over === 0 || rejected.has(promise)) return;
  const { frames } = of;
  for (let i = 1; i < of.over; i++) of.closed ||= frames[i] !== frames[0];
  if (of.closed) frames.length = of.over = 0;
  else told(reason);
}

/** The first of the frames noted for `reason`, taken off. */
export function told(reason: unknown): object | null | undefined {
  const of = reasons.get(reason as object);
  if (of === undefined) return undefined;
  if (of.over > 0) of.over--;
  return shift(of.frames);
}

interface Frame {
  readonly f: object | null;
  next: Frame | undefined;
}
function itself(value: object): object {
  return value;
}
/**
 * A promise that async functions which suspended returned, with their frames until the engine calls
 * its `then` in a job for each. As it is: the engine tells a function's own. A private field of the
 * promise, a fifth of a `WeakMap`'s price.
 */
export class Returned extends (itself as unknown as new (value: object) => object) {
  #first: Frame | undefined = undefined;
  #last: Frame | undefined = undefined;
  static has(value: unknown): value is Returned {
    return isObject(value) && #first in value && value.#first !== undefined;
  }
  static in(promise: object, f: object | null): object {
    if (!(#first in promise)) new Returned(promise);
    const to = promise as Returned;
    const frame = { f, next: undefined };
    if (to.#first === undefined) to.#first = frame;
    else (to.#last as Frame).next = frame;
    to.#last = frame;
    return promise;
  }
  static out(promise: Returned): object | null {
    const { f, next } = promise.#first as Frame;
    promise.#first = next;
    return f;
  }
}
