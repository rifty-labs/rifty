import { primordials } from '@riftydev/io';
import { type SameRealmCallbacks, sameRealmCallbacks } from './process-bootstrap-identity.ts';

/**
 * fs requests in flight (`fs-io-turn.ts`), each as its process-end step. A leaf with a
 * realm slot: the process end (`process-lifecycle-events.ts`, maybe another bundle's
 * copy) reaches them.
 */
const IN_FLIGHT = Symbol.for('rifty.runtime-js.fs-io-turn.in-flight.v1');

export function inFlightIo(owner?: SameRealmCallbacks): Set<() => void> {
  // A logical child has its own pool. The realm process still shares its slot across bundles.
  if (owner) return owner.submitted;
  const realm = globalThis as typeof globalThis & { [IN_FLIGHT]?: Set<() => void> };
  if (realm[IN_FLIGHT] === undefined) {
    primordials.ObjectDefineProperty(realm, IN_FLIGHT, {
      value: new primordials.Set(),
      configurable: false,
    });
  }
  return realm[IN_FLIGHT] as Set<() => void>;
}

/**
 * The process ends (`exit()`, a fatal error): Node joins its threadpool, so every
 * submitted request completes and no callback runs. An aborted child only cancels.
 * Only pending requests. An operation submits no other; its own rest (`stillInFlight`) ends in this walk.
 */
export function completeSubmittedIo(process: object): void {
  primordials.SetPrototypeForEach(inFlightIo(sameRealmCallbacks(process)), endOne);
}

/** One request's failure ends neither the others nor the process end it runs in. */
function endOne(end: () => void): void {
  try {
    end();
  } catch {}
}
