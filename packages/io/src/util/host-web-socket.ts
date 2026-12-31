import { realmRecord } from '../realm-record.ts';

const KEY = Symbol.for('rifty.host.WebSocket');
type Slot = { [KEY]?: typeof WebSocket };

/** The realm's keepalive parks the class of rifty's own sockets (their `LoopHandle` holds), before the program. */
export function captureHostWebSocket(Host: typeof WebSocket): void {
  (realmRecord as Slot)[KEY] ??= Host;
}

/** For rifty's own sockets: a program may replace the global one (vitest's jsdom does). */
export function hostWebSocket(): typeof WebSocket | undefined {
  return (realmRecord as Slot)[KEY] ?? globalThis.WebSocket;
}
