import { realmRecord } from '../realm-record.ts';

const KEY = Symbol.for('rifty.host.WebSocket');
type Slot = { [KEY]?: typeof WebSocket };

/** With the realm's keepalive in (its `WebSocket` holds the loop), before the program. */
export function captureHostWebSocket(): void {
  (realmRecord as Slot)[KEY] ??= globalThis.WebSocket;
}

/** For rifty's own sockets: a program may replace the global one (vitest's jsdom does). */
export function hostWebSocket(): typeof WebSocket | undefined {
  return (realmRecord as Slot)[KEY] ?? globalThis.WebSocket;
}
