/** What `worker_threads` runs only in a realm that starts its threads in Workers (`group-hooks.ts`). */
import { groupHooks } from '../internal/group-hooks.ts';
import { KernelThread, type StartThreadRealm, kernelThreadPort } from './worker_threads-realm.ts';
import type {
  adoptThreadPorts,
  portMessageCodec,
  receiveMessageOnPort,
} from './worker_threads-receive.ts';

export interface ThreadRealms {
  readonly Thread: typeof KernelThread;
  readonly threadPort: typeof kernelThreadPort;
  readonly start: StartThreadRealm;
  /** Throws the named refusal of a realm that cannot start one. */
  assertAvailable?(): void;
  /** A port that moves between threads, and one read without the event loop: they need shared memory. */
  readonly ports?: {
    readonly portMessageCodec: typeof portMessageCodec;
    readonly adoptThreadPorts: typeof adoptThreadPorts;
    readonly receiveMessageOnPort: typeof receiveMessageOnPort;
  };
}

export function installThreadRealms(
  realms: Pick<ThreadRealms, 'start' | 'assertAvailable' | 'ports'>,
): void {
  groupHooks.threadRealms ??= { Thread: KernelThread, threadPort: kernelThreadPort, ...realms };
}
