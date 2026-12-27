/**
 * A request over a socket the program gave: Node's own client writes and reads it (ADR-0705). The
 * file comes from runtime-js at first use.
 */
import { type HttpParserFile, NotImplementedError, loadHttpParser } from '@riftydev/io';
import { emitRequestTimeout, kError, listenSocketTimeout } from './client-connection.ts';
import { ClientSocket } from './client-socket.ts';
import { maxHeaderSize } from './methods.ts';
import { nodeModule } from './node-messages.ts';
import { Socket } from './socket.ts';

let file: HttpParserFile | undefined;
export function httpParser(): HttpParserFile {
  file ??= loadHttpParser?.({
    require: nodeModule,
    client: { emitRequestTimeout, kError, listenSocketTimeout },
    maxHeaderSize,
  });
  if (!file) throw new NotImplementedError('http.HTTPParser', 'this host has no http-parser.wasm');
  return file;
}

/** Not the platform's exchange of one request: bytes go in and come out. */
export const carriesBytes = (socket: unknown): boolean =>
  socket instanceof ClientSocket
    ? socket instanceof Socket && !socket.used
    : typeof (socket as { write?: unknown } | null | undefined)?.write === 'function';
