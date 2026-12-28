/**
 * Twin preparation's absence, the owner's part (capability `native-twins`, ADR-0622 row 7): the
 * `twins` loader's target in a composition without it, in place of `no-coi-twin-preparation.ts`.
 * Every launch gets the absence's hook (`no-coi-twin-absence.ts`); a child's `twin.prepare` is
 * refused alike.
 */
import type { NoCoiTwins } from './no-coi-owner-composition.ts';
import { refuseTwin, twinsAbsent } from './no-coi-twin-absence.ts';

export function createTwinPreparation(): NoCoiTwins {
  return {
    launch: async () => twinsAbsent,
    cancel: async () => {},
    async child(request) {
      const { name, version } = (request ?? {}) as Record<string, unknown>;
      if (typeof name !== 'string' || typeof version !== 'string')
        throw Error('invalid twin preparation request');
      return refuseTwin(name, version);
    },
  };
}
