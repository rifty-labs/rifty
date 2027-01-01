import { primordials, realmRecord } from '@riftydev/io';
import { currentOwner, cutWork, pageOwner } from '@riftydev/io/internal';
import { type SameRealmCallbacks, sameRealmCallbacks } from './process-bootstrap-identity.ts';

// A load-time intrinsic: a program's replacement reaches no call.
const { add: setAdd } = Set.prototype;
const SafeSet = primordials.SafeSet as SetConstructor;
// Not the guest's, which stop with it.
const hostSetTimeout = globalThis.setTimeout.bind(globalThis);

/** `drop`: cancel a request not begun; without it the request runs, unheard. */
type EndStep = (drop?: true) => void;

/**
 * fs requests in flight (`fs-io-turn.ts`), each as its process-end step. A leaf with a
 * realm slot: the process end (`process-lifecycle-events.ts`, maybe another bundle's
 * copy) reaches them.
 */
const IN_FLIGHT = Symbol.for('rifty.runtime-js.fs-io-turn.in-flight.v1');

export function inFlightIo(owner?: SameRealmCallbacks): Set<EndStep> {
  // A logical child has its own pool. The realm process still shares its slot across bundles.
  if (owner) return owner.submitted;
  const realm = realmRecord as { [IN_FLIGHT]?: Set<EndStep> };
  if (realm[IN_FLIGHT] === undefined) {
    primordials.ObjectDefineProperty(realm, IN_FLIGHT, {
      value: new primordials.Set(),
      configurable: false,
    });
  }
  return realm[IN_FLIGHT] as Set<EndStep>;
}

/** The no-COI page's: no process's end is theirs (ADR-0748). */
const pages = new WeakSet<EndStep>();
/** Of no known owner. */
const unknown = new WeakSet<EndStep>();
export function submitIo(inFlight: Set<EndStep>, step: EndStep): void {
  primordials.ReflectApply(setAdd, inFlight, [step]);
  const owner = currentOwner();
  if (owner === pageOwner) pages.add(step);
  else if (owner === undefined) unknown.add(step);
}

/**
 * The process ends (`exit()`, a fatal error): Node joins its threadpool, so every
 * submitted request completes and no callback runs. An aborted child only cancels.
 * Only pending requests. An operation submits no other; its own rest (`stillInFlight`) ends in this walk.
 */
export function completeSubmittedIo(process: object): void {
  primordials.SetPrototypeForEach(inFlightIo(sameRealmCallbacks(process)), (end) => {
    if (!pages.has(end)) endOne(end);
  });
}

/**
 * Opened before a program of a realm that outlives it; the returned step ends its requests: what it
 * asked after the join (a job of an `'exit'` listener or of `exit()`) is dropped, as Node ends
 * without waiting for it. Left here it ran at the next program's end, in that program's directory.
 * A request in flight before the opening is another's (`runtime.eval`) and stays.
 */
export function captureSubmittedIo(): () => void {
  const others = new SafeSet<EndStep>();
  primordials.SetPrototypeForEach(inFlightIo(), (end) => others.add(end));
  return () =>
    primordials.SetPrototypeForEach(inFlightIo(), (end) => {
      if (!others.has(end) && !pages.has(end)) endOne(end, true);
    });
}

/** One request's failure ends neither the others nor the process end it runs in. */
function endOne(end: EndStep, drop?: true): void {
  if (unknown.has(end)) cutWork(null);
  try {
    end(drop);
  } catch {}
}

/** Held, not asked: a transferred stream's port, open until it closes. */
const waits = new WeakSet<EndStep>();
export function markIoWait(step: EndStep): void {
  waits.add(step);
}

/** A call of this realm's process is in flight in its pool, a held one aside. */
export function hasIoRequest(): boolean {
  let any = false;
  primordials.SetPrototypeForEach(inFlightIo(), (end) => {
    if (!waits.has(end)) any = true;
  });
  return any;
}

/**
 * Settles at the end of the first turn of this realm's process (its microtasks and ticks done) with no
 * call in flight in its pool: a stop's death comes then (ADR-0697), behind the writes the program began.
 */
export function untilNoIoRequest(): Promise<void> {
  return new primordials.Promise<void>((resolve) => {
    const check = (): void => {
      if (hasIoRequest()) hostSetTimeout(check, 0);
      else resolve();
    };
    hostSetTimeout(check, 0);
  });
}
