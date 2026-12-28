/**
 * Where an uncaught error was thrown (ADR-0445 2026-12-26): V8's own message location, which a page
 * reads from one place alone, a realm's `error` event. So a program's code runs as a listener wherever
 * rifty has to catch its throw: the event comes as that listener ends, inside `dispatchEvent`.
 */
import { browserGlobals, primordials, realmRecord } from '@riftydev/io';
import { isNativeError, turnEvents, turnThrew } from '@riftydev/io/internal';
import { type ScriptPlace, thrownPlace } from './error-stack-hook.ts';

/** As V8 names it: the script's `sourceURL`; line and column from 1. */
export interface ThrowPlace extends ScriptPlace {
  /** Where the error was made, not thrown: Node tells no other of one it catches and gives out itself. */
  readonly made: boolean;
}

interface ErrorEventLike {
  readonly message?: unknown;
  readonly error?: unknown;
  readonly filename?: unknown;
  readonly lineno?: unknown;
  readonly colno?: unknown;
  preventDefault?(): void;
  stopImmediatePropagation?(): void;
}

interface Throws {
  /** The realm's `error` trap is on (`realm-error-traps.ts`), and answers no error now. */
  heard: boolean;
  /** The listener of `callNoting` just threw: the event of now is its. */
  ours: boolean;
  /** What let the error out into the realm (`letsOut`), but for a turn (`turnThrew`) or a microtask. */
  by: 'listener' | null;
  /** `callNoting`s running. */
  depth: number;
  /** An event listener let out the error the trap answers now: who dispatched goes on after. */
  dispatched: boolean;
  last: { readonly error: unknown; readonly place: ThrowPlace; readonly message: string } | null;
  /** See `ownErrors`. */
  ask?: (error: unknown) => boolean;
}

const KEY = Symbol.for('rifty.runtime-js.throw-place.v1');
const realm = realmRecord as { [KEY]?: Throws };
// Realm-wide: the loader and the trap can come from different bundle copies.
const throws: Throws = realm[KEY] ?? {
  heard: false,
  ours: false,
  by: null,
  depth: 0,
  dispatched: false,
  last: null,
};
realm[KEY] = throws;

/** The script of rifty's own rethrow: by its name the event tells it from any other throw of rifty's. */
const RETHROW = 'rifty:rethrow';
// Made at load, before a program's globals. The isolate has none of the browser's three.
const { Event: HostEvent, EventTarget: HostEventTarget } = globalThis as {
  Event: typeof Event;
  EventTarget?: typeof EventTarget;
};
const { reportError } = browserGlobals() as { reportError?: (error: unknown) => void };
const { ReflectApply } = primordials;
/** `throw error` of an error rifty caught from program code: its place stays. */
export const rethrow: (error: unknown) => never = new Function(
  'e',
  `throw e\n//# sourceURL=${RETHROW}`,
) as (error: unknown) => never;

type Run = (...args: never[]) => unknown;
/** Of `callNoting`, for its listener: the browser tells of a listener's throw by the realm's `error` event. */
let call: readonly [run: Run, self: unknown, args: readonly unknown[]] | null = null;
let result: unknown;
let returned = false;
const listener = HostEventTarget && new HostEventTarget();
const dispatchEvent = listener?.dispatchEvent as EventTarget['dispatchEvent'];
const onCall = () => {
  const [run, self, args] = call as NonNullable<typeof call>;
  call = null; // Held here, they would outlive the call.
  returned = false;
  throws.depth++;
  let done = false;
  try {
    result = ReflectApply(run, self, args);
    done = true;
  } finally {
    throws.depth--;
    returned = done;
    throws.ours = !done;
  }
};
turnEvents.opensOwnTurn.add(onCall);
listener?.addEventListener('call', onCall);

/**
 * The realm's uncaught errors are its process's to report and end by; without this they are the
 * embedder's, who gets them thrown. `ask`: has the realm another listener that takes `error`?
 */
export function ownErrors(ask: (error: unknown) => boolean): void {
  throws.ask = ask;
}
export const errorOwner = (): Throws['ask'] => throws.ask;
/** The realm tells where an error was thrown: what `placeOf` does not know, nothing does. */
export const tellsPlaces = (): boolean => throws.ask !== undefined && reportError !== undefined;

/** While the trap answers an error the browser dispatches no other one. */
export function hearThrows(heard: boolean): void {
  // Node, a test's host, tells a listener's throw another way.
  throws.heard = heard && reportError !== undefined;
  if (heard) throws.dispatched = false;
}

/**
 * Chromium refuses a call 44 event dispatches deep, and a `require` inside a `require` is one each.
 * Past this many the place is not told: the program's own dispatches need the rest.
 */
const NESTED = 24;
const events: Event[] = [];

/**
 * No `callNoting` this deep: it would tell no place, and its frame a `require` takes from the program's
 * stack. The last place is forgotten: it may be of the error thrown next.
 */
export function callPlainly(): boolean {
  if (throws.depth < NESTED) return false;
  throws.last = null;
  return true;
}

/**
 * `run.apply(self, args)`; what it throws is thrown on, its place kept (`placeOf`). Two frames, one
 * where no place is told: the program's own share `Error.stackTraceLimit` with them.
 */
export function callNoting<A extends unknown[], T>(
  run: (...args: A) => T,
  self?: unknown,
  ...args: A
): T {
  if (!throws.heard || listener === undefined || throws.depth >= NESTED) {
    let done = false;
    try {
      const value = ReflectApply(run, self, args) as T;
      done = true;
      return value;
    } finally {
      if (!done) throws.last = null;
    }
  }
  call = [run as unknown as Run, self, args];
  // One a depth: a new one costs more than its dispatch.
  const { depth } = throws;
  events[depth] ??= new HostEvent('call');
  ReflectApply(dispatchEvent, listener as EventTarget, [events[depth] as Event]);
  const value = result as T;
  result = undefined;
  if (returned) return value;
  return rethrow((throws.last as NonNullable<Throws['last']>).error);
}

/** Its callback threw, and nothing of rifty's catches it. */
export function letsOut(by: 'listener'): void {
  throws.by = by;
}

/** The realm's `error` event: true, it was `callNoting`'s own. */
export function noteThrow(event: ErrorEventLike): boolean {
  const { ours, by, last } = throws;
  const ofTurn = turnThrew();
  throws.ours = false;
  throws.by = null;
  if (event.filename !== RETHROW || last === null || !primordials.ObjectIs(last.error, event.error))
    throws.last = {
      error: event.error,
      place: {
        url: `${event.filename}`,
        line: Number(event.lineno),
        column: Number(event.colno),
        made: !ours && by === null && !ofTurn,
      },
      message: `${event.message}`,
    };
  if (!ours) {
    // An event listener's: Node throws it on from its own source.
    throws.dispatched = throws.depth > 0 || by === 'listener';
    if (throws.dispatched) throws.last = null;
    return false;
  }
  event.preventDefault?.();
  event.stopImmediatePropagation?.();
  return true;
}

/** Program code may be under the error reported now, and in Node runs on: a `dispatchEvent` of its. */
export const underDispatch = (): boolean => throws.dispatched;

/** Where the realm tells no place (the isolate): the top frame, unless the program read the stack before. */
function noteFirstFrame(error: unknown): void {
  if (!isNativeError(error)) return;
  try {
    const place = thrownPlace(error);
    if (place !== undefined) throws.last = { error, place: { ...place, made: true }, message: '' };
  } catch {
    // A program's `stack` or CallSite threw.
  }
}

/** Of an error a promise was rejected with: where it was made, as V8 tells it (Node's `CreateMessage`). */
export function noteRejection(error: unknown): void {
  throws.last = null;
  if (reportError === undefined) noteFirstFrame(error);
  if (reportError === undefined || !throws.heard) return;
  throws.ours = true;
  try {
    reportError(error);
  } finally {
    throws.ours = false;
  }
  // Read by nothing in between.
  const last = throws.last as Throws['last'];
  if (last !== null) throws.last = { ...last, place: { ...last.place, made: true } };
}

/** Program code runs before the report is written: call the result behind it. */
export function keepThrow(): () => void {
  const { last } = throws;
  return () => {
    throws.last = last;
  };
}

/** For the realm's `error` listeners. */
export function thrownAt(error: unknown): ErrorEventInit {
  const { last } = throws;
  if (last === null || !primordials.ObjectIs(last.error, error)) return {};
  const { url, line, column } = last.place;
  return { message: last.message, filename: url, lineno: line, colno: column };
}

export function placeOf(error: unknown): ThrowPlace | null {
  const { last } = throws;
  return last !== null && primordials.ObjectIs(last.error, error) ? last.place : null;
}
