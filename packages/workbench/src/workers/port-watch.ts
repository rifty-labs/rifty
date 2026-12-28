/**
 * Continuous listening-port lifecycle for a served child realm (backlog:
 * playground/generic-dev-server-lifecycle): the FULL current set goes to the owner at start and
 * when a turn of the program changed it (`[]` included — that is how `server.close()` reads as
 * stopped without a process exit). Event-sourced — no polling.
 */
import { atGuestDeath } from '@riftydev/kernel/internal';
import { listPorts, releasePort } from '@riftydev/net';
import { hostSetTimeout } from '@riftydev/runtime-js/internal';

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

/**
 * Looks as the turn ends: a port closed in the turn it opened (the search for a free one) is not
 * told. Nothing waits longer for it: until then the program's thread answers no request.
 */
export function watchPorts({ listPorts, subscribe, post }: PortWatchDeps): () => void {
  let told: string | undefined;
  let looking = false;
  let stopped = false;
  const changed = (): void => {
    if (looking) return;
    looking = true;
    hostSetTimeout(() => {
      looking = false;
      const ports = listPorts();
      if (stopped || ports.join() === told) return;
      told = ports.join();
      post(ports);
    }, 0);
  };
  const unsubscribe = subscribe(changed);
  // Ports opened before the watch began.
  changed();
  return () => {
    stopped = true;
    unsubscribe();
  };
}
