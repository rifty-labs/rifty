import {
  NODE_NETWORK_FETCH,
  type NodeNetworkFetch,
  NotImplementedError,
  loadBuiltin,
  ownRequest,
  realmRecord,
  registerBuiltins,
  registerLoopbackWebSocket,
  webStreams,
} from '@riftydev/io';
import { bindFrame } from '@riftydev/io/internal';
import { captureRealmWebClasses } from '@riftydev/io/internal/web-classes';
import { atLoad, loadScript } from '../../internal/asset-file.ts';
import { markAsUncloneable } from '../../internal/clone-marks.ts';
import { Buffer } from '../buffer.ts';
import { type FetchTarget, installFetchGlobals } from '../fetch-globals.ts';
import { baseBuiltins } from '../groups/base.ts';
import { webStreamsBuiltins } from '../groups/web-streams.ts';
import { holdHostIo } from '../host-async-hold.ts';
import { publicNodeProcess } from '../process-public.ts';
import { setStreamingResponse } from '../wasm-streaming.ts';
import { nodeWebSocketUrl } from './generated/asset-url.ts';
import createFetchClasses, { type FetchClasses, type UndiciBindings } from './generated/classes.js';
import {
  createGuestFetch,
  createNodeNetworkFetch,
  fetchCaller,
  programDispatcher,
} from './network.ts';
import { installFetchPlatformBindings } from './platform.ts';
import type { WebSocketHost } from './web-socket.ts';

// A program may replace the global ones, and Node's stay as they were. Not `URL` and `Event`: Node's are the global's too.
const GLOBALS = { CloseEvent, DOMException, MessageEvent };

// Undici probes createZstdDecompress at boot. Only a codec call should load
// the process's zlib, which captures the then-current Buffer and kMaxLength.
const codec =
  (name: string) =>
  (...args: unknown[]) => {
    const z = loadBuiltin('node:zlib') as Record<string, (...values: unknown[]) => unknown>;
    return z[name]!(...args);
  };

/** All undici calls of `node:assert`: the module is a file (ADR-0640), read only for its `AssertionError`. */
const assert = (...args: readonly unknown[]): void => {
  if (!args[0]) (loadBuiltin('node:assert') as unknown as typeof assert)(...args);
};

function nodeFetchClasses(): { classes: FetchClasses; bindings: UndiciBindings } {
  registerBuiltins([baseBuiltins]);
  const bindings: UndiciBindings = [
    (id) => {
      if (id.startsWith('undici/')) return classes.shared[id.slice('undici/'.length)];
      if (id === 'node:zlib')
        return {
          createGunzip: codec('createGunzip'),
          createInflate: codec('createInflate'),
          createInflateRaw: codec('createInflateRaw'),
          createBrotliDecompress: codec('createBrotliDecompress'),
          createZstdDecompress: codec('createZstdDecompress'),
          get constants() {
            return loadBuiltin('node:zlib')?.constants;
          },
        };
      if (id === 'node:assert') return assert as unknown as Record<string, unknown>;
      // Its one use of threads, the same function; a realm may carry no `worker_threads`.
      if (id === 'node:worker_threads') return { markAsUncloneable };
      const builtin = loadBuiltin(id);
      if (builtin == null) throw new Error(`Fetch requires builtin ${id}`);
      return builtin;
    },
    // Bootstrap may precede the seeded child process; never pin the fallback in the registry.
    publicNodeProcess(),
    Buffer,
    installFetchPlatformBindings(),
  ];
  const classes = createFetchClasses(...bindings);
  return { classes, bindings };
}

/** Node's `WebSocket` to a server of the project: a file its first loopback address reads. */
function openWebSockets(bindings: UndiciBindings): void {
  const sibling = atLoad(nodeWebSocketUrl);
  let made: typeof WebSocket | undefined;
  registerLoopbackWebSocket((native, args, newTarget) => {
    // No net and no absence group in this realm.
    if (!ownRequest) throw new NotImplementedError('WebSocket.loopback');
    made ??= loadScript<typeof WebSocket>(
      { name: 'node-websocket.js', neededBy: 'WebSocket', sibling },
      {
        ...GLOBALS,
        native,
        bindings,
        request: ownRequest,
        caller: fetchCaller,
        hold: holdHostIo,
        bindFrame,
        dispatcher: programDispatcher,
      } satisfies WebSocketHost & { native: unknown },
    );
    return [Reflect.construct(made, args, newTarget), made.prototype];
  });
}

/** The `node:http` egress `installNodeFetch` puts at `NODE_NETWORK_FETCH`, for a realm that mirrors it (the parity runner's in-realm cases). */
export function createNodeNetworkTransport(nativeFetch: typeof fetch): NodeNetworkFetch {
  return createNodeNetworkFetch(nodeFetchClasses().classes, nativeFetch);
}

/** Node's fetch globals, `NODE_NETWORK_FETCH` with them: the `fetch` part a composition hands in (ADR-0622). */
export function nodeFetch(target: FetchTarget, nativeFetch: typeof fetch): void {
  // Its bodies are Node's web streams: a realm with their stand-ins cannot have it.
  if (webStreams?.absent)
    throw new TypeError(
      "Node's fetch needs Node's web streams: list webStreamsBuiltins (@riftydev/runtime-js/internal/builtins/web-streams) with nodeFetch, or fetchAbsent (@riftydev/io) for no fetch: capabilities 'web-streams', 'fetch'",
    );
  const { classes, bindings } = nodeFetchClasses();
  Object.assign(target, {
    Request: classes.Request,
    Response: classes.Response,
    Headers: classes.Headers,
    FormData: classes.FormData,
    fetch: createGuestFetch(classes, bindings, nativeFetch),
  });
  setStreamingResponse(classes.Response as unknown as typeof Response);
  if (target !== globalThis) return;
  captureRealmWebClasses();
  openWebSockets(bindings);
  Object.defineProperty(realmRecord, NODE_NETWORK_FETCH, {
    value: createNodeNetworkFetch(classes, nativeFetch),
  });
}

nodeFetch.webStreams = webStreamsBuiltins;

/** Install before guest entry; no network builtin registration is needed. */
export function installNodeFetch(target: FetchTarget = globalThis): void {
  installFetchGlobals(nodeFetch, target);
}
