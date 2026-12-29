/**
 * Node's HTTP parser and the socket half of its client, `http-parser.wasm`: a file read by the first
 * request over a socket of the program's own, or the first `require('_http_common')` (ADR-0640,
 * ADR-0705). Built by `tools/publishing/generate-node-http-parser.mjs`.
 */
import {
  Buffer,
  type HttpParserFile,
  type HttpParserHost,
  NotImplementedError,
  isLoopbackHost,
  primordials,
  rootStreamTick,
} from '@riftydev/io';
import { asyncContext, runInFrame } from '@riftydev/io/internal';
import { type AssetFile, atLoad, loadAsset, wasmLibrary } from '../internal/asset-file.ts';
import { HostFunction } from '../internal/host-function.ts';
import { httpParserAssetUrl } from './generated/asset-url.ts';

const FILE: AssetFile = {
  name: 'http-parser.wasm',
  neededBy: 'node:http',
  sibling: atLoad(httpParserAssetUrl),
};
const { Instance } = WebAssembly;
interface Shared {
  readonly Buffer: typeof Buffer;
  readonly Instance: typeof Instance;
  readonly NotImplementedError: typeof NotImplementedError;
  readonly asyncContext: typeof asyncContext;
  readonly isLoopbackHost: typeof isLoopbackHost;
  readonly nextTick: typeof rootStreamTick;
  readonly primordials: typeof primordials;
  readonly runInFrame: typeof runInFrame;
}
/** What the file takes from the bundle. The built-ins as they were: a program may replace its own before the first use. */
const shared: Shared = {
  Buffer,
  Instance,
  NotImplementedError,
  asyncContext,
  isLoopbackHost,
  nextTick: rootStreamTick,
  primordials,
  runInFrame,
};
export type HttpParserDeps = Shared & HttpParserHost;

export const loadHttpParser = (host: HttpParserHost): HttpParserFile =>
  loadAsset(FILE, (bytes) => {
    const [module, js] = wasmLibrary(bytes);
    return new HostFunction('module', 'deps', js)(module, { ...shared, ...host });
  });
