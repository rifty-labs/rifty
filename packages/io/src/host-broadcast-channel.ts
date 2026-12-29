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
  // Not a bare `URL`: esbuild would rename the isolate's class, whose name programs read.
  const u = new globalThis.URL(url);
  return `rifty:ws:${u.host}${u.pathname}`;
}

const OWN = Symbol.for('rifty.io.own-target.v1');

/**
 * `target` is rifty's own port or channel, which no program sees. Its listener stands for Node's C++:
 * what program code throws there is answered at once, not from a tick as an `EventTarget` listener's.
 */
export const ownTarget = <T extends object>(target: T): T =>
  Object.defineProperty(target, OWN, { value: true });
export const isOwnTarget = (target: unknown): boolean =>
  (target as { [OWN]?: true } | null | undefined)?.[OWN] === true;
