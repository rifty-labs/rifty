import { primordials } from '@riftydev/io';
import { type SameRealmCallbacks, sameRealmCallbacks } from './process-bootstrap-identity.ts';

const SafeSet = primordials.SafeSet as SetConstructor;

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
  const realm = globalThis as typeof globalThis & { [IN_FLIGHT]?: Set<EndStep> };
  if (realm[IN_FLIGHT] === undefined) {
    primordials.ObjectDefineProperty(realm, IN_FLIGHT, {
      value: new primordials.Set(),
      configurable: false,
    });
  }
  return realm[IN_FLIGHT] as Set<EndStep>;
}

/**
 * The process ends (`exit()`, a fatal error): Node joins its threadpool, so every
 * submitted request completes and no callback runs. An aborted child only cancels.
 * Only pending requests. An operation submits no other; its own rest (`stillInFlight`) ends in this walk.
 */
export function completeSubmittedIo(process: object): void {
  primordials.SetPrototypeForEach(inFlightIo(sameRealmCallbacks(process)), (end) => endOne(end));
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
      if (!others.has(end)) endOne(end, true);
    });
}

/** One request's failure ends neither the others nor the process end it runs in. */
function endOne(end: EndStep, drop?: true): void {
  try {
    end(drop);
  } catch {}
}
