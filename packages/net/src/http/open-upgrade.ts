import { nodeNetwork } from '@riftydev/io';
import { channelHeld } from '../cross-realm/realm-life.ts';
import { isPortBound } from '../registry.ts';
import { portChannelNameForPort } from '../ws/channel.ts';
import { socketRefusal } from './client-socket.ts';
import {
  type UpgradeOptions,
  connRefusedError,
  openNativeWebSocketClientUpgrade,
  openWebSocketClientUpgrade,
} from './client-upgrade.ts';
import { CROSS_REALM_PROBE_MS, loopbackAddress } from './exchange.ts';

/** The no-COI tier's mark on its realms (`runtime-js` `sandbox-toolchain-realm.ts`). */
const NO_COI_REALM = Symbol.for('rifty.runtime-js.sandbox-toolchain.v1');

export interface Handshake extends UpgradeOptions {
  readonly method: string;
  /** As the program gave them. */
  readonly sent: readonly (readonly [string, string])[];
  readonly signal: AbortSignal;
}

/**
 * A WebSocket handshake to a `port` of the project, or outside. The server refused with the answer, or
 * without one serves the request as any other; an opened or failed one never resolves.
 */
export async function openUpgrade(
  port: number | undefined,
  opts: Handshake,
): Promise<Response | undefined> {
  const { signal } = opts;
  if (port !== undefined && !isPortBound(port) && Reflect.get(globalThis, NO_COI_REALM) === true) {
    // Commands share a realm there, and their drains count no connection: a timer holds the process.
    const waiting = setTimeout(() => {}, 60_000);
    const server = await channelHeld(portChannelNameForPort(port)).finally(() =>
      clearTimeout(waiting),
    );
    throw server
      ? socketRefusal('upgrade', 'the no-COI tier reaches no WebSocket server of another process')
      : connRefusedError(loopbackAddress(new URL(opts.url).hostname), port);
  }
  signal.throwIfAborted();
  if (port === undefined) nodeNetwork()?.upgradeHeaders?.(opts.url, opts.headers);
  return new Promise((onResponse) => {
    const opened =
      port === undefined
        ? openNativeWebSocketClientUpgrade(opts)
        : openWebSocketClientUpgrade({
            ...opts,
            address: '127.0.0.1',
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
