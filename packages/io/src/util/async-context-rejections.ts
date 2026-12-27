/**
 * The frame a promise was rejected in, which no event of the engine tells (ADR-0636). `then` and
 * `Promise`'s own functions know the promise. An async function's is out of reach, so its frame is kept
 * by the reason, while all of its rejections are of one frame.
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
/** The engine's, for work that keeps its own frame; a program's replacement does not reach it. */
export const enqueueMicrotask = globalThis.queueMicrotask;

/** Of the promises known by themselves. */
export const rejected = new primordials.SafeWeakMap<object, object | null>();
/** Of the promises nobody can name that were rejected with one reason. */
interface Rejections {
  /** Theirs all; `undefined`: of several, or `unsure` with none left, so none is told, ever. */
  frame: object | null | undefined;
  /** Those not taken. */
  count: number;
  /** Of them, rejected in a job that is over: who waits for one is resumed no sooner. */
  over: number;
  /** One was taken that nobody told of, or twice: whose the next is that is taken is not known. */
  unsure: boolean;
}
const reasons = new primordials.SafeWeakMap<object, Rejections>();
/** Promises whose rejection somebody took. */
const met = new primordials.SafeWeakMap<object, true>();

/** A promise nobody can name is rejected with `reason` next, in `frame`. */
export function noteRejection(reason: unknown, frame: object | null): void {
  if (!isObject(reason)) return;
  let of = reasons.get(reason);
  if (of === undefined) {
    of = { frame, count: 0, over: 0, unsure: false };
    reasons.set(reason, of);
  }
  // Two stores have it at once. One that passed it on had its own taken before, and that forgotten.
  if (of.frame !== frame) of.frame = undefined;
  of.count++;
  const noted = of;
  enqueueMicrotask(() => {
    if (noted.over < noted.count) noted.over++;
  });
}

/** Somebody took the rejection of `promise`: its event will not tell. */
export function handled(reason: unknown, promise: unknown): void {
  if (!isObject(reason) || !isPromise(promise)) return;
  const again = met.has(promise);
  met.set(promise, true);
  const of = reasons.get(reason);
  if (of === undefined || of.frame === undefined) return;
  // Its frame is its own.
  if (rejected.has(promise)) return;
  // Else the program's own `reject`: nobody told of it.
  if (!again && of.over > 0) less(of, reason);
  else of.unsure = true;
}

/** No store is kept for a reason whose every rejection was taken or told. */
function less(of: Rejections, reason: object): void {
  if (of.over > 0) of.over--;
  if (--of.count > 0) return;
  if (of.unsure) of.frame = undefined;
  else reasons.delete(reason);
}

/** The frame of a promise rejected with `reason` that nobody took, for its event. */
export function told(reason: unknown): object | null | undefined {
  const of = reasons.get(reason as object);
  if (of === undefined || of.frame === undefined) return undefined;
  const { frame } = of;
  less(of, reason as object);
  return frame;
}
