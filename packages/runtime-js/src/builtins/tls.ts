/**
 * `node:tls`: Node's own, in `node-crypto.wasm` (ADR-0739), read by the first call that needs it. A
 * connection to a host outside is the page fetch's (ADR-0181).
 */
import {
  Duplex,
  NotImplementedError,
  checkSecureContext,
  connectHttpTls,
  loadBuiltin,
  tlsDefaults,
} from '@riftydev/io';
import { runtimeProxy } from '../internal/proxy-identity.ts';
import { nodeCryptoAvailable } from '../node-crypto/load.ts';
import { constants } from './crypto-constants.ts';
import { asset } from './crypto-keys.ts';
import { lateFrom, lateMembers } from './node-members/index.ts';

// `https` compares with it, whether `node:tls` is loaded or not: `crypto.constants` has it too.
tlsDefaults.ciphers = constants.defaultCipherList;

type Tls = Record<string, unknown>;
type Fn = (...args: unknown[]) => unknown;

/** The names whose place in `require('tls')` Node's own code reads: a program may put its own there. */
const READ =
  'CLIENT_RENEG_LIMIT CLIENT_RENEG_WINDOW DEFAULT_CIPHERS DEFAULT_ECDH_CURVE DEFAULT_MIN_VERSION DEFAULT_MAX_VERSION checkServerIdentity createSecureContext convertALPNProtocols'.split(
    ' ',
  );

const NAMES =
  'getCACertificates setDefaultCACertificates getCiphers convertALPNProtocols createSecureContext SecureContext Server createServer TLSSocket';
function refuse(error: unknown): never {
  throw error;
}

/** `make()`, once something but `key` is asked of it; until then `key` is `light`. */
function awaited(make: () => object, key: string, light: unknown): object {
  let made: object | undefined;
  const steps = Reflect as unknown as Record<string, Fn>;
  const traps = new Proxy(
    {},
    {
      get:
        (_, step: string) =>
        (_stand: unknown, ...args: unknown[]) => {
          if (!made && step === 'get' && args[0] === key) return light;
          made ??= make();
          // Its own `this`, not this proxy.
          return steps[step]?.(
            made,
            ...(step === 'get' || step === 'set' ? args.slice(0, -1) : args),
          );
        },
    },
  );
  return runtimeProxy({}, traps);
}

/**
 * http2-wrapper (got) makes a socket as it loads, for the class under it:
 * `new tls.TLSSocket(new PassThrough())._handle._parentWrap.constructor`. The file waits for more.
 */
function early(args: unknown[], make: () => object): object | undefined {
  type Under = { _handle: { _parentWrap: { constructor: Fn } } };
  const under = (socket: object) => (socket as Under)._handle;
  if (args.length !== 1 || typeof (args[0] as { pipe?: unknown } | null)?.pipe !== 'function')
    return;
  const net = loadBuiltin('net') as { Socket: new () => object } | null;
  if (net && args[0] instanceof net.Socket) return;
  let socket: object | undefined;
  const real = () => {
    socket ??= make();
    return socket;
  };
  const { JSStreamSocket } = lateFrom(
    () => ({ JSStreamSocket: under(real())._parentWrap.constructor }),
    'JSStreamSocket',
  );
  const wrap = awaited(() => under(real())._parentWrap, 'constructor', JSStreamSocket);
  return awaited(
    real,
    '_handle',
    awaited(() => under(real()), '_parentWrap', wrap),
  );
}

/** The page's own TLS to a host outside is a stream of rifty's `net` with `secureConnecting`: a `TLSSocket` too. */
function meetOutside(TLSSocket: { prototype: object }): void {
  Object.defineProperty(TLSSocket, Symbol.hasInstance, {
    configurable: true, // a program may put its own there
    value(this: { prototype: object }, value: unknown) {
      return (
        // Not a program's class made of it.
        (this.prototype === TLSSocket.prototype &&
          value instanceof Duplex &&
          'secureConnecting' in value) ||
        Function.prototype[Symbol.hasInstance].call(this, value)
      );
    },
  });
}

let originals: Tls | undefined;
export function createTls(): Tls {
  let own: Tls | undefined;
  const node = (): Tls => {
    if (own) return own;
    try {
      checkSecureContext({}); // net's
    } catch (error) {
      // A sandbox without it: functions still, and each call names it.
      const refused = NAMES.split(' ').map((name) => [name, () => refuse(error)]);
      return Object.fromEntries(refused);
    }
    const tls = asset().tls();
    // Node's, before the places its code reads are a module's of ours: this one's now, an earlier program's before.
    if (!originals) meetOutside(tls.TLSSocket as { prototype: object });
    originals ??= Object.defineProperties({}, Object.getOwnPropertyDescriptors(tls)) as Tls;
    own = originals;
    for (const name of READ)
      Object.defineProperty(tls, name, {
        get: () => module[name],
        configurable: true,
        enumerable: true,
      });
    return own;
  };
  const { checkServerIdentity } = lateMembers((all) => all.tls, 'checkServerIdentity');
  tlsDefaults.checkServerIdentity = checkServerIdentity;
  const module: Tls = {
    CLIENT_RENEG_LIMIT: 3,
    CLIENT_RENEG_WINDOW: 600,
    DEFAULT_CIPHERS: tlsDefaults.ciphers,
    DEFAULT_ECDH_CURVE: 'auto',
    DEFAULT_MIN_VERSION: 'TLSv1.2',
    DEFAULT_MAX_VERSION: 'TLSv1.3',
    checkServerIdentity,
    connect(...args: unknown[]) {
      const outside = connectHttpTls?.(...args);
      if (outside) return outside;
      if (!nodeCryptoAvailable) throw new NotImplementedError('tls.connect');
      return (node().connect as Fn)(...args);
    },
    // A host without `node-crypto.wasm` (the isolate) has the classes' shape alone.
    ...(nodeCryptoAvailable ? ownTls(node) : refusing()),
  };
  if (nodeCryptoAvailable) module.rootCertificates = rootCertificates;
  return module;
}

/** Links and reads as Node's list; what is asked of it refuses: no certificates of the world's authorities here. */
const rootCertificates = runtimeProxy(
  Object.freeze([]),
  Object.fromEntries(
    ['get', 'has', 'ownKeys', 'getOwnPropertyDescriptor'].map((step) => [
      step,
      () => {
        throw new NotImplementedError('tls.rootCertificates');
      },
    ]),
  ),
);

const ownTls = (node: () => Tls): Tls => ({
  ...lateFrom(node, NAMES.replace(' TLSSocket', '')),
  ...lateFrom(node, 'TLSSocket', { early }),
});
const refusing = (): Tls => ({
  createServer() {
    throw new NotImplementedError('tls.createServer');
  },
  ...lateMembers((all) => all.tls, 'TLSSocket Server SecureContext createSecureContext'),
});
