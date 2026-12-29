import { hasPortTable, nodeNetwork } from '@riftydev/io';
import { clearTimeout, setTimeout } from '@riftydev/io/internal';
import { portHolder } from '../cross-realm/realm-life.ts';
import { type PortAnswer, checkTarget } from '../port-exchange.ts';
import { localServer } from '../port-registrations.ts';
import { isPortBound } from '../registry.ts';
import { connResetException } from './client-connection.ts';
import { socketRefusal } from './client-socket.ts';
import {
  type ClientUpgrades,
  type UpgradeOptions,
  connRefusedError,
  loadUpgrades,
  upgradesHere,
} from './client-upgrade.ts';
import { CROSS_REALM_PROBE_MS } from './exchange.ts';

/** The no-COI tier's mark on its realms (`runtime-js` `sandbox-toolchain-realm.ts`). */
const NO_COI_REALM = Symbol.for('rifty.runtime-js.sandbox-toolchain.v1');

export interface Handshake extends UpgradeOptions {
  /** Its path as the program wrote it. */
  readonly target: string;
  /** Of a port of the project. */
  readonly address: string;
  readonly method: string;
  /** As the program gave them. */
  readonly sent: readonly (readonly [string, string])[];
  readonly signal: AbortSignal;
}

/** A server that began to listen on `port` while the file came is not the one asked for. */
async function loadFor(port: number | undefined, address: string): Promise<ClientUpgrades> {
  // Nothing else holds the process: neither a file on its way does, nor a question about a lock.
  const waiting = setTimeout(() => {}, 60_000);
  try {
    if (port === undefined) return await loadUpgrades();
    const holder = async () => localServer(port) ?? (await portHolder(port, hasPortTable()));
    const [asked, upgrades] = await Promise.all([holder(), loadUpgrades()]);
    if ((await holder()) !== asked)
      throw asked === 0 ? connRefusedError(address, port) : connResetException('socket hang up');
    return upgrades;
  } finally {
    clearTimeout(waiting);
  }
}

/**
 * A WebSocket handshake to a `port` of the project, or outside. The server refused with the answer, or
 * without one serves the request as any other; an opened or failed one never resolves.
 */
export async function openUpgrade(
  port: number | undefined,
  opts: Handshake,
): Promise<PortAnswer | undefined> {
  const { address, signal } = opts;
  if (port !== undefined && !isPortBound(port) && Reflect.get(globalThis, NO_COI_REALM) === true) {
    // Commands share a realm there, and their drains count no connection: a timer holds the process.
    const waiting = setTimeout(() => {}, 60_000);
    const holder = await portHolder(port, false).finally(() => clearTimeout(waiting));
    throw holder
      ? socketRefusal('upgrade', 'no-COI reaches no WebSocket server of another process')
      : connRefusedError(address, port);
  }
  signal.throwIfAborted();
  if (port === undefined) {
    checkTarget(opts.target);
    nodeNetwork()?.upgradeHeaders?.(opts.url, opts.headers);
  }
  const upgrades = upgradesHere() ?? (await loadFor(port, address));
  signal.throwIfAborted();
  return new Promise((onResponse) => {
    const opened =
      port === undefined
        ? upgrades.openNativeWebSocketClientUpgrade(opts)
        : upgrades.openWebSocketClientUpgrade({
            ...opts,
            port,
            probeTimeoutMs: CROSS_REALM_PROBE_MS,
            onResponse,
          });
    // The request's socket was destroyed.
    signal.addEventListener('abort', () => {
      opened.socket.destroy();
      opened.cleanup();
    });
  });
}
