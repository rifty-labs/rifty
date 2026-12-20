import { channelNameFor } from '@riftydev/io';

/** The cross-realm WebSocket bridge's channel for a WS url (io: workbench keys by it too). */
export { channelNameFor };

/**
 * Channel used by the default WebSocket surface for cross-realm connection
 * discovery. The concrete request URL still travels in the `open` frame; the
 * server validates host/path before accepting.
 */
export function portChannelNameFor(url: string): string {
  const u = new URL(url);
  const port = u.port || (u.protocol === 'wss:' ? '443' : '80');
  return portChannelNameForPort(Number(port));
}

/**
 * Same discovery channel as {@link portChannelNameFor}, keyed directly by a
 * numeric port. The listening server knows its port and should not round-trip a
 * synthetic URL through a parse — single source for the synthetic host/path.
 */
export function portChannelNameForPort(port: number): string {
  return channelNameFor(`ws://websocket-port.local:${port}/__rifty_ws`);
}

/** rifty's own channels never hold a guest event loop (ADR-0529). */
export { openHostBroadcastChannel } from '@riftydev/io';
