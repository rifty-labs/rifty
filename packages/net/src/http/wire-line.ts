/** What a `net.Socket` has that is no state of it, most of it for `wire.ts`, which loads at the first bytes. */
import {
  Buffer,
  deferTask,
  hasPortTable,
  unpooledConcat,
  unpooledCopy,
  unpooledFromString,
} from '@riftydev/io';
import { clearInterval, setInterval } from '@riftydev/io/internal';
import { AbortController } from '@riftydev/io/internal/web-classes';
import { portHolder } from '../cross-realm/realm-life.ts';
import { systemError } from '../pipe-tools.ts';
import { headerIn } from '../port-exchange.ts';
import { type PortRegistration, keptConnections } from '../port-registrations.ts';
import { isHttpToken } from './client-headers.ts';
import { loopTask, peerEOF } from './client-socket.ts';
import { bodyless, transportDecodedHeaders } from './decoded-headers.ts';
import { CROSS_REALM_PROBE_MS } from './exchange.ts';
import { KNOWN_METHODS, maxHeaderSize } from './methods.ts';
import type { WireTools } from './wire.ts';

/** Of a write: a string where the program's interceptor may read it (ADR-0709). */
export interface Part {
  readonly chunk: Buffer | string;
  readonly encoding: string;
}
export const bytesOf = ({ chunk, encoding }: Part): Buffer =>
  typeof chunk === 'string' ? Buffer.from(chunk, encoding as BufferEncoding) : chunk;

export const wireTools = (): WireTools => ({
  AbortController,
  bytes: (text) => unpooledFromString(text, 'latin1'),
  concat: unpooledConcat,
  copy: unpooledCopy,
  isToken: isHttpToken,
  methods: KNOWN_METHODS,
  maxHeaderSize,
  systemError,
  bodyless,
  shownHeaders: (method, response) => transportDecodedHeaders(method, response as Response),
  headerIn,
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
  if (server) {
    const kept = { server, end: closed };
    keptConnections.add(kept);
    return () => void keptConnections.delete(kept);
  }
  // Nothing tells of the end of another process's server, so a connection that waits asks.
  const timer = setInterval(async () => {
    if ((await portHolder(port, hasPortTable())) !== holder) closed(true);
  }, CROSS_REALM_PROBE_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}
