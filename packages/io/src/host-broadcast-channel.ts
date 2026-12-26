/**
 * The realm's native `BroadcastChannel` for rifty's own channels. The guest
 * global holds the event loop until `close()` (ADR-0529); its wrapper parks the
 * native constructor under this symbol, so infrastructure channels never hold
 * a guest loop.
 */
import { realmRecord } from './realm-record.ts';

export const HOST_BROADCAST_CHANNEL: unique symbol = Symbol.for('rifty.host.BroadcastChannel');

export function openHostBroadcastChannel(name: string): BroadcastChannel {
  const Host =
    (realmRecord as { [HOST_BROADCAST_CHANNEL]?: typeof BroadcastChannel })[
      HOST_BROADCAST_CHANNEL
    ] ?? globalThis.BroadcastChannel;
  return new Host(name);
}

/**
 * The channel name for a cross-realm endpoint URL: host and path; query and fragment ignored, so
 * cache-buster params do not split one endpoint. Here, below net and workbench, which both key
 * channels by it.
 */
export function channelNameFor(url: string): string {
  const u = new URL(url);
  return `rifty:ws:${u.host}${u.pathname}`;
}
