/**
 * The guest's CPU count (ADR-0629): min(host logical cores, the realm's cap), 1 in the no-COI
 * toolchain realms (their own decision). `os.cpus().length`, `os.availableParallelism()` and,
 * in a realm the guest owns, `navigator.hardwareConcurrency` all read it, as in Node.
 */
import { guestMaxCpus, realmRecord } from '@riftydev/io';
import { isSandboxToolchainRealm } from '../internal/sandbox-toolchain-realm.ts';

// Shared by every copy of runtime-js in the realm: the engine's getter on the engine's `navigator`
// (a program may replace the global one: vitest's jsdom does).
const HOST_GETTER = Symbol.for('rifty.runtime-js.host-hardware-concurrency.v1');
const { apply } = Reflect;
const { min } = Math;

/** The host reading (the OS boundary): the engine's `hardwareConcurrency`, else 1. */
function hostCpus(): number {
  const read = (realmRecord as { [HOST_GETTER]?: () => unknown })[HOST_GETTER];
  const value = read === undefined ? globalThis.navigator?.hardwareConcurrency : read();
  return typeof value === 'number' ? value : 1;
}

export function guestCpuCount(): number {
  return isSandboxToolchainRealm() ? 1 : min(hostCpus(), guestMaxCpus());
}

/**
 * Once, in a realm whose global belongs to the guest (never the embedder's page or the toolchain
 * realm): the accessor stays where the engine put it, keeps its receiver check, answers the count.
 */
export function installGuestHardwareConcurrency(): void {
  const { navigator } = globalThis;
  if (navigator === undefined || Object.hasOwn(realmRecord, HOST_GETTER)) return;
  for (let p: object | null = Object.getPrototypeOf(navigator); p; p = Object.getPrototypeOf(p)) {
    const descriptor = Object.getOwnPropertyDescriptor(p, 'hardwareConcurrency');
    if (descriptor === undefined) continue;
    const host = descriptor.get;
    if (host === undefined || !descriptor.configurable) return;
    Object.defineProperty(realmRecord, HOST_GETTER, { value: () => apply(host, navigator, []) });
    const { get } = Object.getOwnPropertyDescriptor(
      {
        get hardwareConcurrency() {
          apply(host, this, []);
          return guestCpuCount();
        },
      },
      'hardwareConcurrency',
    ) as PropertyDescriptor;
    Object.defineProperty(p, 'hardwareConcurrency', { ...descriptor, get });
    return;
  }
}
