/**
 * `node:net`, `node:http`, `node:https` as one builtin group. They plug into the registry in
 * `@riftydev/io` from above (ADR-0035): runtime-* must not depend on net.
 */
import {
  type BuiltinGroup,
  endSockets,
  registerHttpBuiltinFactory,
  registerHttpExchange,
  registerHttpTls,
  registerNetHandles,
} from '@riftydev/io';
import { asyncContext, besideProgram, endTakes, pageWork, wasCut } from '@riftydev/io/internal';
import { claimedHandlers, dropClaims, releasePort } from './cross-realm/port-claim.ts';
import { holdRealm, leaveRealm } from './cross-realm/realm-life.ts';
import { connectHttp, hasIntent } from './http/agent-connect.ts';
import { clientRequestClass } from './http/client-request-class.ts';
import { request, requestWithAgent } from './http/client.ts';
import { checkSecureContext } from './http/connect-options.ts';
import { exchangeHttp } from './http/exchange.ts';
import http from './http/index.ts';
import { httpParser } from './http/own-socket.ts';
import { connectOptions, ownTls } from './http/socket-peer.ts';
import { Socket, replaced } from './http/socket.ts';
import { theirSocket } from './http/their-socket.ts';
import https, { exchangeHttps } from './https.ts';
import net, { type Server, inheritServer } from './net.ts';
import {
  handleNames,
  pageConnections,
  registrations,
  serverFrames,
  startProgram,
  tellPageWork,
} from './port-registrations.ts';
import {
  type PortRegistrationOwner,
  bindPortRegistrationOwner,
  openHandles,
  portsHoldLoop,
  refusePorts,
  unregisterPort,
} from './registry.ts';

/**
 * Peers can tell that this realm lives. A host waits for it before every program, not `listen` for
 * itself: Chromium sends a worker's first request for a lock once its thread is free, and a client
 * that finds the entry of a busy server meanwhile gets the lock and takes the server for dead. So does
 * one told of a port (`portHolder`): the port's lock must not be its realm's first (ADR-0180).
 */
export const realmHeld = (): Promise<void> => holdRealm().catch(() => {}); // No locks here: no path sockets.

export const netBuiltins: BuiltinGroup = {
  capability: 'net',
  builtins: {
    net: () => net,
    http: () => http,
    https: () => https,
    _http_common: () => httpParser().common,
  },
  install() {
    void realmHeld();
    registerHttpBuiltinFactory(guestHttpBuiltins);
    registerHttpExchange(
      (request) => (request.url.startsWith('https:') ? exchangeHttps : exchangeHttp)(request),
      (url) => (replaced() ? httpParser().over(url, theirSocket) : undefined),
      request,
    );
    registerNetHandles(handleNames);
    tellPageWork(
      () => pageWork(),
      (frame = asyncContext.c) =>
        () =>
          endTakes(frame),
    );
    registerHttpTls((...args) => {
      const options = connectOptions(args, true);
      if (ownTls(options)) return;
      if (hasIntent(options))
        return theirSocket(options, true, args.at(-1)) ?? connectHttp(options, true);
      return Socket.open(options, true, args.at(-1));
    }, checkSecureContext);
  },
};

type Namespace = Record<string, unknown>;

/** Node pre_execution: the flag is startup-only. Any initial proxy loads http;
 * otherwise the agent parses proxyEnv on first require. https loads separately. */
function guestHttpBuiltins(readEnv: () => Record<string, string | undefined>) {
  const env = readEnv();
  const useProxy = env.NODE_USE_ENV_PROXY === '1';
  let httpAgent: unknown;
  const defaultHttp = () => httpAgent;
  function makeAgent(secure: boolean) {
    const Agent = secure ? https.Agent : http.Agent;
    return new Agent({
      keepAlive: true,
      scheduling: 'lifo',
      timeout: 5000,
      proxyEnv: useProxy ? readEnv() : undefined,
    });
  }
  if (useProxy && (env.http_proxy || env.HTTP_PROXY || env.https_proxy || env.HTTPS_PROXY))
    httpAgent = makeAgent(false);
  function create(secure: boolean, source: Namespace): Namespace {
    if (!plain) httpAgent ??= makeAgent(false);
    const ns: Namespace = Object.defineProperties({}, Object.getOwnPropertyDescriptors(source));
    Object.defineProperty(
      ns,
      'globalAgent',
      secure
        ? { configurable: true, enumerable: true, writable: true, value: makeAgent(true) }
        : {
            configurable: true,
            enumerable: true,
            get: defaultHttp,
            set: (value: unknown) => {
              httpAgent = value;
            },
          },
    );
    const httpsAgent = secure ? () => ns.globalAgent : undefined;
    type Args = Parameters<typeof http.request>;
    function request(input: Args[0], options?: Args[1], cb?: Args[2]) {
      return requestWithAgent(defaultHttp, readEnv, httpsAgent, input, options, cb);
    }
    function get(input: Args[0], options?: Args[1], cb?: Args[2]) {
      const req = request(input, options, cb);
      req.end();
      return req;
    }
    // https.js accepts a variadic request, HTTP and both get functions take three arguments.
    const methods = secure
      ? { request: (...args: Args) => request(...args), get }
      : { request, get, ClientRequest: clientRequestClass(defaultHttp, readEnv) };
    return Object.assign(ns, methods);
  }
  let plain: Namespace | undefined;
  let secure: Namespace | undefined;
  return (id: string, source: Namespace): Namespace => {
    if (id === 'node:https') {
      if (source !== https) return source;
      secure ??= create(true, source);
      return secure;
    }
    if (source !== http && !ResidentHttp.is(source)) return source;
    plain ??= create(false, source);
    return plain;
  };
}

// Only our server-owner facade needs guest-local clients. Other overrides are complete.
class ResidentHttp {
  [key: string]: unknown;
  #resident = true;
  static is(source: Namespace): boolean {
    return #resident in source;
  }
}

type ServerClass = (new (...args: never[]) => Server) & ((...args: never[]) => Server);

/** `createServer` and `Server` whose instances bind their port for `owner`. */
function ownedServer(Base: ServerClass, owner: PortRegistrationOwner): Namespace {
  function Server(this: Server, ...args: never[]): Server | undefined {
    if (!(this instanceof Server)) return new (Server as unknown as ServerClass)(...args);
    Base.apply(this, args);
    bindPortRegistrationOwner(this, owner);
    return undefined;
  }
  inheritServer(Server, Base);
  return {
    createServer: (...args: never[]) => new (Server as unknown as ServerClass)(...args),
    Server,
  };
}

/** `module` with its own `Server`. Descriptors, not values: `http.globalAgent` stays an accessor, `net.BlockList` loads a file. */
const ownedModule = (
  local: object,
  module: { Server: unknown },
  owner: PortRegistrationOwner,
): Record<string, unknown> =>
  Object.assign(
    Object.defineProperties(local, Object.getOwnPropertyDescriptors(module)),
    ownedServer(module.Server as never, owner),
  );

/** Loader-local node:http/node:net modules carrying one causal bind owner. */
export function createNetBuiltinOverrides(
  owner: PortRegistrationOwner,
): ReadonlyMap<string, Record<string, unknown>> {
  return new Map([
    ['node:http', ownedModule(new ResidentHttp(), http, owner)],
    ['node:net', ownedModule({}, net, owner)],
  ]);
}

export { adoptPageHolds } from './port-registrations.ts';

/**
 * The servers and connections one program opens in a realm that runs several, one after another.
 * What the realm had open or was binding before it is not the program's.
 */
export function openProgramNet(): { holdLoop(): boolean; end(): boolean; die(): void } {
  const before = new Set([...openHandles(), ...claimedHandlers()]);
  const pages = pageConnections();
  /** An answer of the page begun beside this program. */
  const answering = (): boolean => {
    for (const connection of pageConnections()) if (!pages.has(connection)) return true;
    return false;
  };
  besideProgram(answering);
  startProgram(before);
  return {
    holdLoop: () => portsHoldLoop(before),
    /** Closes its ports, those being bound too, and paths. `true`: a request is still open, only the realm's end stops it. */
    end: () =>
      endNet(before) ||
      openHandles().some((handle) => !before.has(handle)) ||
      // The page began an answer meanwhile, and work nobody knows the owner of ended with the program: it
      // may have been that answer's, which would never end (ADR-0748 §3). As before owners: the realm goes.
      (wasCut() && answering()),
    die: refusePorts,
  };
}

/** `takes`: whether the end takes a server; the whole realm's takes all. */
function endNet(
  before: ReadonlySet<unknown>,
  takes = (handler: unknown): boolean => endTakes(serverFrames.get(handler as object)),
): boolean {
  endSockets();
  const asked = dropClaims(before, takes);
  for (const [port, { handler }] of registrations) {
    if (before.has(handler) || !takes(handler)) continue;
    releasePort(port);
    unregisterPort(port);
  }
  return asked;
}

/**
 * The realm's program is dead for good (no-COI owner before its final flush): every port, claim, path
 * and connection goes now; its peers' connections end with the realm's lock, as a killed process's.
 */
export function stopServing(): void {
  endNet(new Set(), () => true);
  leaveRealm();
}
