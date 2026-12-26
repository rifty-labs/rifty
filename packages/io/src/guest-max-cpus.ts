import { realmRecord } from './realm-record.ts';

// A guest sees min(host logical cores, this cap) (ADR-0629). A Worker bootstrap and its entry
// can contain separate copies of io: the realm's cap lives in its record.
const MAX_CPUS = Symbol.for('rifty.host.guest-max-cpus.v1');

/** The cap when the embedder sets none. */
export const DEFAULT_GUEST_MAX_CPUS = 4;

/** Config-time check of an embedder's `maxCpus`: a positive integer, never clamped. */
export function validateGuestMaxCpus(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    throw new TypeError(`${path} must be a positive integer`);
  return value;
}

/** Once per realm, before guest code: the embedder's cap or the spawning realm's. */
export function inheritGuestMaxCpus(value: unknown): void {
  if (value === undefined || Object.hasOwn(realmRecord, MAX_CPUS)) return;
  Object.defineProperty(realmRecord, MAX_CPUS, { value: validateGuestMaxCpus(value, 'maxCpus') });
}

/** What a spawned Worker inherits; `undefined` leaves it the default. */
export function inheritedGuestMaxCpus(): number | undefined {
  return (realmRecord as { [MAX_CPUS]?: number })[MAX_CPUS];
}

export function guestMaxCpus(): number {
  return inheritedGuestMaxCpus() ?? DEFAULT_GUEST_MAX_CPUS;
}
