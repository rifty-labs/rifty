/**
 * HTTP over a socket the program gave: Node's own client and server write and read it (ADR-0705). The
 * file comes from runtime-js at first use.
 */
import {
  type HttpParserFile,
  NotImplementedError,
  delegatesDns,
  loadBuiltin,
  loadHttpParser,
} from '@riftydev/io';
import { isIP } from '@riftydev/io/internal';
import { emitRequestTimeout, kError, listenSocketTimeout } from './client-connection.ts';
import { maxHeaderSize } from './methods.ts';
import { nodeModule } from './node-messages.ts';

let file: HttpParserFile | undefined;
export function httpParser(): HttpParserFile {
  file ??= loadHttpParser?.({
    require: nodeModule,
    client: { emitRequestTimeout, kError, listenSocketTimeout },
    maxHeaderSize,
    delegatesDns,
    isIP,
    loadBuiltin,
  });
  if (!file) throw new NotImplementedError('http.HTTPParser', 'this host has no http-parser.wasm');
  return file;
}
