/**
 * The `rifty:lib` section of `http-parser.wasm`: Node's `_http_common` and the statements of its
 * `_http_client` and `_http_server` over the module's binding. Evaluated by `load.ts`.
 */
import type { HttpParserFile } from '@riftydev/io';
import { createParserBinding } from './binding.ts';
import { createCarry } from './carry.ts';
import { createConnect } from './connect.ts';
import createNodeHttpClient from './generated/node-http-client.js';
import type { HttpParserDeps } from './load.ts';
import { keep, take } from './pool.ts';
import { createServe } from './serve.ts';

export default function createHttpParser(
  module: WebAssembly.Module,
  deps: HttpParserDeps,
): HttpParserFile {
  const { NotImplementedError, nextTick, primordials } = deps;
  const parser = createParserBinding(module, deps);
  const async = deps.require('internal/async_hooks') as object;
  const bindings: Record<string, unknown> = {
    'internal/options': { getOptionValue: () => false },
    timers: { setImmediate: (run: (arg: unknown) => void, arg: unknown) => nextTick(run, arg) },
    'rifty/client-connection': deps.client,
    'rifty/parser': parser,
    net: deps.loadBuiltin('net'),
    // No async ids: `node-messages.ts`.
    'internal/async_hooks': { ...async, getOrSetAsyncId: () => 0 },
  };
  const load = createNodeHttpClient(
    primordials,
    (id) => {
      if (id === 'http_parser') return parser;
      throw new NotImplementedError(`internalBinding.${id}`);
    },
    // The rest is what `node:http`'s messages stand on.
    (id) => bindings[id] ?? deps.require(id),
    { nextTick },
  );
  return {
    common: load('_http_common'),
    carry: createCarry(load, deps),
    ...createConnect(deps),
    keep,
    take,
    ...createServe(load, deps),
  };
}
