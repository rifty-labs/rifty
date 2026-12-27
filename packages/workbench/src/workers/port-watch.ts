/**
 * Continuous listening-port lifecycle for a served child realm (backlog:
 * playground/generic-dev-server-lifecycle): the FULL current set goes to the owner at start and
 * with every change of the net registry (`[]` included — that is how `server.close()` reads as
 * stopped without a process exit). Event-sourced — no polling.
 */
import { atGuestDeath } from '@riftydev/kernel/internal';
import { listPorts, releasePort } from '@riftydev/net';

/**
 * A program dead of a signal gives its ports up, as Linux closes its sockets, though its realm stays
 * for its children: they are refused.
 */
export function givePortsUpAtDeath(): void {
  atGuestDeath(() => {
    // Its run lives on, and with it the port in the table (ADR-0671).
    for (const port of listPorts()) releasePort(port);
  });
}

export interface PortWatchDeps {
  readonly listPorts: () => number[];
  /** Subscribe to net-registry changes (onRegistryChange); returns unsubscribe. */
  readonly subscribe: (cb: () => void) => () => void;
  /** Post the FULL current port set to the owner. */
  readonly post: (ports: number[]) => void;
}

export function watchPorts({ listPorts, subscribe, post }: PortWatchDeps): () => void {
  const report = (): void => post(listPorts());
  const unsubscribe = subscribe(report);
  // Ports opened before the watch began.
  report();
  return unsubscribe;
}

// Node's globals replace the realm's timers, and those stop with the process.
const hostSetTimeout = globalThis.setTimeout.bind(globalThis);

/**
 * As {@link watchPorts}, once per turn and only a set that changed: a port the program closes as it
 * listens (the search for a free one) is not told.
 */
export function watchOpenPorts({ listPorts, subscribe, post }: PortWatchDeps): () => void {
  let told = '';
  let waiting = false;
  return subscribe(() => {
    if (waiting) return;
    waiting = true;
    hostSetTimeout(() => {
      waiting = false;
      const ports = listPorts();
      if (ports.join() === told) return;
      told = ports.join();
      post(ports);
    }, 0);
  });
}
