/**
 * Whose a piece of work is, carried in the realm's async frame (ADR-0636) under a key no program names
 * (ADR-0748). No-COI: the page's (`runtime.eval` and what it schedules); no owner in the frame is unknown,
 * and the realm treats that work as before: the running command's.
 */
import { primordials } from '../primordials/node-primordials.ts';
import { realmRecord } from '../realm-record.ts';
import { asyncContext as cell, runInFrame } from './async-context.ts';

type Frame = Map<unknown, unknown>;
const { ReflectApply: apply, ObjectDefineProperty: defineProperty, SafeMap } = primordials;
// The engine's, as `SafeMap` holds them: a frame is a `Map` (Node's `AsyncContextFrame`) or one of these.
const { get: mapGet, forEach: mapForEach } = SafeMap.prototype as unknown as Frame;

interface Owners {
  readonly key: symbol;
  readonly page: object;
  /** The page's frame with no store in it. */
  readonly bare: object;
}
const SLOT = primordials.Symbol('rifty.async-owner.v1');
const NAME = 'rifty.async-owner.v1';
// One key and one page per realm, whichever bundle's copy of io asks.
if (realmRecord[NAME] === undefined) {
  const page = { __proto__: null };
  const bare = new SafeMap<unknown, unknown>();
  bare.set(SLOT, page);
  defineProperty(realmRecord, NAME, {
    __proto__: null,
    value: { __proto__: null, key: SLOT, page, bare },
  } as PropertyDescriptor);
}
const owners = realmRecord[NAME] as Owners;

/** The embedder's page: `runtime.eval`'s code and what it schedules. */
export const pageOwner: object = owners.page;

/** The owner the current frame names; `undefined`: none (unknown). */
export function currentOwner(frame = cell.c as Frame | null): object | undefined {
  return frame === null ? undefined : (apply(mapGet, frame, [owners.key]) as object | undefined);
}

/** The work under way, or `frame`'s, is the page's: no process ends it, and it holds none (ADR-0748). */
export const pageWork = (frame = cell.c): boolean =>
  currentOwner(frame as Frame | null) === pageOwner;

/**
 * The frame of what Node runs in no async context: no store of a program's. Its owner it keeps, `null`: none.
 */
export const bareFrame = (): object | null => (pageWork() ? owners.bare : null);

/** `fn`, and what it schedules as far as frames reach, is `owner`'s; the frame's stores stay. */
export function runOwnedBy<T>(owner: object, fn: () => T): T {
  const frame = new SafeMap<unknown, unknown>();
  const current = cell.c as Frame | null;
  if (current !== null)
    apply(mapForEach, current, [(value: unknown, key: unknown) => frame.set(key, value)]);
  frame.set(owners.key, owner);
  return runInFrame(frame, fn, undefined, []) as T;
}
