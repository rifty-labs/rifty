/**
 * Continuous listening-port lifecycle for a served child realm (backlog:
 * playground/generic-dev-server-lifecycle). After the initial listen, the net
 * registry's register/unregister events drive: wire `/preview/<port>/` for a
 * newly-listened port, tear a closed one, and repost the FULL current set to
 * the owner (`[]` included — that is how `server.close()` reads as stopped
 * without a process exit). Event-sourced — no polling.
 */
import { atGuestDeath } from '@riftydev/kernel/internal';
import { dispatchToPort, leaveRealm, releasePort, serveCrossRealmPreview } from '@riftydev/net';

/**
 * The preview of the program's `port`, until the returned call. A program dead of a signal gives the
 * port up, as Linux closes its socket, though its realm stays for its children: they are refused, and
 * the requests it had taken are reset.
 */
export function serveProgramPort(port: number, scope: string | undefined): () => void {
  const stop = serveCrossRealmPreview(
    port,
    async (request) => dispatchToPort(port, request),
    scope === undefined ? {} : { scope },
  );
  const forget = atGuestDeath(() => {
    stop();
    releasePort(port); // Its run lives on, and with it the port in the table (ADR-0671).
    leaveRealm();
  });
  return () => {
    forget();
    stop();
  };
}

export interface PortWatchDeps {
  readonly listPorts: () => number[];
  /** Subscribe to net-registry changes (onRegistryChange); returns unsubscribe. */
  readonly subscribe: (cb: () => void) => () => void;
  /** Wire `/preview/<port>/` for a newly-listened port; returns a teardown. */
  readonly servePreview: (port: number) => () => void;
  /** Post the FULL current port set to the owner. */
  readonly post: (ports: number[]) => void;
  /** Bridges already wired before the watch began (initial listen). */
  readonly served?: Map<number, () => void>;
}

export function watchServedPorts(deps: PortWatchDeps): () => void {
  const served = deps.served ?? new Map<number, () => void>();
  const reconcile = (): void => deps.post(serveCurrentPorts({ ...deps, served }));
  const unsubscribe = deps.subscribe(reconcile);
  // Initial reconcile: ports opened BEFORE the watch began (a multi-port entry
  // listening beyond the seeded boot port) must be served now, not on the next
  // unrelated registry change.
  reconcile();
  return unsubscribe;
}

/** Wires the ports open now, tears the closed ones; the open set. */
export function serveCurrentPorts(
  deps: Pick<PortWatchDeps, 'listPorts' | 'servePreview'> & {
    readonly served: Map<number, () => void>;
  },
): number[] {
  const { served } = deps;
  const current = deps.listPorts();
  const live = new Set(current);
  for (const [port, tear] of served) {
    if (live.has(port)) continue;
    tear();
    served.delete(port);
  }
  for (const port of current) {
    if (!served.has(port)) served.set(port, deps.servePreview(port));
  }
  return [...current];
}
