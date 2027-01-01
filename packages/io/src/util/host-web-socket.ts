import { realmRecord } from '../realm-record.ts';

const KEY = Symbol.for('rifty.host.WebSocket');
type Slot = { [KEY]?: HostWebSocket };

/** What a socket holds of its process, as Node's: from its start, until `unref()` or its end. */
export interface SocketHold {
  ref(): void;
  unref(): void;
  /** Once; what comes after is nothing. */
  end(): void;
}

/** rifty's own sockets' class; `hold`: absent where nothing drains a loop (no keepalive in the realm). */
export interface HostWebSocket {
  new (url: string, protocols: string[]): WebSocket & { readonly hold?: SocketHold };
  readonly CONNECTING: 0;
  readonly OPEN: 1;
}

/** The realm's keepalive parks the class of rifty's own sockets, each held by its `hold`, before the program. */
export function captureHostWebSocket(Host: HostWebSocket): void {
  (realmRecord as Slot)[KEY] ??= Host;
}

/** For rifty's own sockets: a program may replace the global one (vitest's jsdom does). */
export function hostWebSocket(): HostWebSocket | undefined {
  return (realmRecord as Slot)[KEY] ?? globalThis.WebSocket;
}
