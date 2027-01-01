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
  /** Work of no known owner was taken by the end of the program that runs (`endTakes`). */
  cut: boolean;
  /** Net's: an answer of the page begun beside the program that runs is open. */
  answering: () => boolean;
  /** That program is ending of itself. */
  ending: boolean;
}
const SLOT = primordials.Symbol('rifty.async-owner.v1');
const NAME = 'rifty.async-owner.v1';
/** What `AsyncLocalStorage.disable()` asks of the current frame (Node's `AsyncContextFrame`). */
class OwnerFrame extends SafeMap<unknown, unknown> {
  disable(store: unknown): void {
    this.delete(store);
  }
}
/** An owner is its own frame: the one with no store of a program's. */
function owner(key: symbol): object {
  const frame = new OwnerFrame();
  frame.set(key, frame);
  return frame;
}
// One key and one page per realm, whichever bundle's copy of io asks. Pure, as `cpu-time.ts`: a page's bundle drops it.
const owners = /* @__PURE__ */ ((): Owners => {
  if (realmRecord[NAME] === undefined) {
    const page = owner(SLOT);
    defineProperty(realmRecord, NAME, {
      __proto__: null,
      value: {
        __proto__: null,
        key: SLOT,
        page,
        apart: page,
        program: null,
        cut: false,
        answering: () => false,
        ending: false,
      },
    } as PropertyDescriptor);
  }
  return realmRecord[NAME] as Owners;
})();

/** The embedder's page: `runtime.eval`'s code and what it schedules. A frame: `runInFrame` runs as it. */
export const pageOwner: object = /* @__PURE__ */ (() => owners.page)();
/**
 * A program starts. `beside`: a page that has evaluated, so its work carries an owner of its own: its frame,
 * else `null`.
 */
export function startOwner(beside: boolean): object | null {
  owners.cut = false;
  owners.ending = false;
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

/**
 * The one question of a program's end (`check:end-cuts`): does it take this work, or `frame`'s? Whoever refuses,
 * drops or closes something because the realm's program ends asks it, and does as told. A command's: yes. The
 * page's: no. Nobody's that is known: yes, and noted, for it may have been the page's (`wasCut`).
 *
 * A program that ends of itself beside an open answer of the page (on main that answer held it, so it had no such
 * end) leaves nobody's `step`: what runs at once and holds nothing open (a tick, a turn of io), for it may be what
 * the answer goes on by. Whatever could run later than that end goes with it.
 * A same-realm child's own end is no program's of the realm: not asked there.
 */
export function endTakes(frame: object | null | undefined = cell.c, step = false): boolean {
  const owner = currentOwner((frame ?? null) as Frame | null);
  if (owner !== undefined) return owner !== owners.apart;
  if (!cell.active) return true;
  if (step && owners.ending && owners.answering()) return false;
  owners.cut = true;
  return true;
}
/** Net: `answering`, whether an answer of the page begun beside the program that starts is open. */
export function besideProgram(answering: () => boolean): void {
  owners.answering = answering;
}
/** The program is ending of itself, not by `exit()`, an error or a signal. */
export function endsOfItself(): void {
  owners.ending = true;
}
/** Whether any was since the program started. */
export const wasCut = (): boolean => owners.cut;
