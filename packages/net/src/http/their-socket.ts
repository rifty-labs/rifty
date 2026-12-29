/** The sockets a program gives a request, or opens for one by its own `connect`. */
import { ClientSocket, kFamily } from './client-socket.ts';
import { Socket, replaced } from './socket.ts';

/** For a request or `fetch`, while the program's own `connect` is in place. */
export function theirSocket(options: Record<string, unknown>, tls: boolean, listener?: unknown) {
  if (!replaced()) return;
  const socket = Socket.open(options, tls, listener);
  socket.minted = true;
  socket[kFamily] = options.family;
  return socket;
}

/** Not the platform's exchange of one request: bytes go in and come out. */
export const carriesBytes = (socket: unknown): boolean =>
  socket instanceof ClientSocket
    ? socket instanceof Socket && !socket.used
    : typeof (socket as { write?: unknown } | null | undefined)?.write === 'function';
