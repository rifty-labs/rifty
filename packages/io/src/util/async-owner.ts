/**
 * Whose a piece of work is, carried in the realm's async frame (ADR-0636) under a key no program names
 * (ADR-0748). No-COI, once the page has evaluated: the page's (`runtime.eval` and what it schedules), a
 * command's, or nobody's that is known: an engine callback no frame reaches.
 */
import { primordials } from '../primordials/node-primordials.ts';
import { realmRecord } from '../realm-record.ts';
import { asyncContext as cell } from './async-context.ts';

type Frame = Map<unknown, unknown>;
const { ReflectApply: apply, ObjectDefineProperty: defineProperty, SafeMap } = primordials;
// The engine's, as `SafeMap` holds it: a frame is a `Map` (Node's `AsyncContextFrame`) or an owner.
const { get: mapGet } = SafeMap.prototype as unknown as Frame;

interface Owners {
  readonly key: symbol;
  readonly page: object;
  /** The page, while it is a process apart; `null`: a resident bin's process has taken it in. */
  apart: object | null;
  /** The command's that runs beside the page. */
  program: object | null;
  /** Work of no known owner was cut by the end of the program that runs (`cutUnknown`). */
  cut: boolean;
}
const SLOT = primordials.Symbol('rifty.async-owner.v1');
const NAME = 'rifty.async-owner.v1';
/** An owner is its own frame: the one with no store of a program's. */
function owner(key: symbol): object {
  const frame = new SafeMap<unknown, unknown>();
  frame.set(key, frame);
  return frame;
}
// One key and one page per realm, whichever bundle's copy of io asks.
if (realmRecord[NAME] === undefined) {
  const page = owner(SLOT);
  defineProperty(realmRecord, NAME, {
    __proto__: null,
    value: { __proto__: null, key: SLOT, page, apart: page, program: null, cut: false },
  } as PropertyDescriptor);
}
const owners = realmRecord[NAME] as Owners;

/** The embedder's page: `runtime.eval`'s code and what it schedules. A frame: `runInFrame` runs as it. */
export const pageOwner: object = owners.page;
/**
 * A program starts. `beside`: a page that has evaluated, so its work carries an owner of its own: its frame,
 * else `null`.
 */
export function startOwner(beside: boolean): object | null {
  owners.cut = false;
  owners.program = beside ? owner(owners.key) : null;
  return owners.program;
}
/** The frame of what the runtime tells that program in none (`'exit'`, a signal); set back to `previous` after. */
export function enterProgram(): object | null {
  const previous = cell.c;
  if (previous === null && owners.program !== null) cell.c = owners.program;
  return previous;
}

/** The owner the frame names; `undefined`: none (unknown). */
export function currentOwner(frame = cell.c as Frame | null): object | undefined {
  return frame === null ? undefined : (apply(mapGet, frame, [owners.key]) as object | undefined);
}

/** The work under way, or `frame`'s, is the page's: no process ends it, and it holds none (ADR-0748). */
export const pageWork = (frame = cell.c): boolean =>
  currentOwner(frame as Frame | null) === owners.apart;

/**
 * A resident bin starts: what the page does beside it is part of its process, and the Worker ends with that
 * process (`packages/rifty/README.md`). Its work from before too: `adoptPageTimers`, `adoptPageHolds`.
 */
export function adoptPage(): void {
  owners.apart = null;
}
/** The page is a process apart: no resident bin runs in the realm. */
export const pageApart = (): boolean => owners.apart !== null;

/** The frame of what Node runs in no async context: no store of a program's. Its owner it keeps, `null`: none. */
export const bareFrame = (): object | null => currentOwner() ?? null;

/** The end of a program refused or dropped this work, or `frame`'s: if nobody knows whose, it may have been the page's. */
export function cutWork(frame = cell.c): void {
  if (cell.active && currentOwner(frame as Frame | null) === undefined) owners.cut = true;
}
/** Whether any was since the program started. */
export const wasCut = (): boolean => owners.cut;
