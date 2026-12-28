/** What a `net.Socket` gives `wire.ts` that is no state of the socket: that file loads at the first bytes. */
import {
  deferTask,
  hasPortTable,
  unpooledConcat,
  unpooledCopy,
  unpooledFromString,
} from '@riftydev/io';
import { AbortController } from '@riftydev/io/internal/web-classes';
import { portHolder } from '../cross-realm/realm-life.ts';
import { systemError } from '../pipe-tools.ts';
import { type PortRegistration, keptConnections } from '../port-registrations.ts';
import { isHttpToken } from './client-headers.ts';
import { loopTask, peerEOF } from './client-socket.ts';
import { bodyless, transportDecodedHeaders } from './decoded-headers.ts';
import { CROSS_REALM_PROBE_MS } from './exchange.ts';
import { METHODS, maxHeaderSize } from './methods.ts';
import type { WireTools } from './wire.ts';

export const wireTools = (): WireTools => ({
  AbortController,
  bytes: (text) => unpooledFromString(text, 'latin1'),
  concat: unpooledConcat,
  copy: unpooledCopy,
  isToken: isHttpToken,
  methods: METHODS,
  maxHeaderSize,
  systemError,
  bodyless,
  shownHeaders: transportDecodedHeaders,
  peerEOF,
  turn: deferTask,
  later: loopTask,
});

/** Calls `closed` when the server ends its kept connections; returns what stops that. */
export function onServerClose(
  server: PortRegistration | undefined,
  port: number,
  holder: number,
  closed: (all: boolean) => void,
): () => void {
  return server ? onKeptEnd(server, closed) : onHolderGone(port, holder, closed);
}

function onKeptEnd(server: PortRegistration, end: (all: boolean) => void): () => void {
  const kept = { server, end };
  keptConnections.add(kept);
  return () => void keptConnections.delete(kept);
}

/** A server of another process: nothing tells of its end, so a connection that waits asks. */
function onHolderGone(port: number, holder: number, closed: (gone: boolean) => void): () => void {
  const timer = setInterval(async () => {
    if ((await portHolder(port, hasPortTable())) !== holder) closed(true);
  }, CROSS_REALM_PROBE_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}
