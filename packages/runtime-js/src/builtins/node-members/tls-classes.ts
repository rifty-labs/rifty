import {
  NO_OWN_TLS,
  NotImplementedError,
  checkSecureContext,
  deferTick,
  loadBuiltin,
} from '@riftydev/io';
import type { Duplex as DuplexClass } from '@riftydev/io';
import { ERR_INVALID_ARG_TYPE } from '../../internal/node-validators.ts';

/** Node's internal class of a stream under TLS; http2-wrapper (got) takes it off a socket's handle as it loads. */
class JSStreamSocket {
  constructor(readonly stream: unknown) {}
}

class TLSWrap {
  readonly _parentWrap: JSStreamSocket;
  constructor(stream: unknown) {
    this._parentWrap = new JSStreamSocket(stream);
  }
}

const HANDSHAKE = ['secure', 'secureConnect', 'session', 'keylog', 'OCSPResponse'];
const ceiling = (member: string) =>
  new NotImplementedError(`tls.TLSSocket.${member}`, 'the browser gives no raw socket to encrypt');

const REFUSED = [
  '_wrapHandle',
  '_start',
  'disableRenegotiation',
  'renegotiate',
  'exportKeyingMaterial',
  'setMaxSendFragment',
  'setServername',
  'setSession',
  'getPeerCertificate',
  'getCertificate',
  'getPeerX509Certificate',
  'getX509Certificate',
  'setKeyCert',
  'getCipher',
  'getSharedSigalgs',
  'getEphemeralKeyInfo',
  'getFinished',
  'getPeerFinished',
  'getProtocol',
  'getSession',
  'getTLSTicket',
  'isSessionReused',
  'enableTrace',
];

/** The handle, for programs that add to what the platform trusts: the page's own trust stays. */
const nativeContext = () =>
  Object.fromEntries(
    ['addCACert', 'addRootCerts', 'addCRL', 'setCert', 'setKey', 'loadPKCS12'].map((name) => [
      name,
      () => {
        throw new NotImplementedError(
          `tls.SecureContext.context.${name}`,
          'the browser verifies TLS by its own trust',
        );
      },
    ]),
  );

/**
 * `tls.TLSSocket` constructs over a stream, as code reading its handle at load needs. A browser
 * realm has no TLS of its own: reading, writing or waiting for the handshake refuses by name.
 */
export function createTlsClasses(): Record<string, unknown> {
  const { Duplex } = loadBuiltin('stream') as unknown as { Duplex: typeof DuplexClass };
  class TLSSocket extends Duplex {
    readonly encrypted = true;
    readonly authorized = false;
    readonly authorizationError = null;
    readonly connecting = false;
    _handle: TLSWrap | null;

    constructor(socket?: unknown, options?: { isServer?: unknown } | null) {
      super({ allowHalfOpen: false });
      this._handle = new TLSWrap(socket);
      // The server of a STARTTLS: it waits for a handshake, and hears that there is none.
      if (options?.isServer) {
        const refused = new NotImplementedError('tls.TLSSocket.isServer', NO_OWN_TLS);
        deferTick(() => {
          this.destroy(refused);
          (socket as { destroy?: () => void } | undefined)?.destroy?.();
        });
        return;
      }
      this.on('newListener', (event: unknown) => {
        if (HANDSHAKE.includes(String(event))) throw ceiling(String(event));
      });
    }

    // What `tls.connect` returns is the platform's socket.
    static override [Symbol.hasInstance](value: unknown): boolean {
      // biome-ignore lint/complexity/noThisInStatic: `this` is a class of the program's that extends it.
      const ours = this === TLSSocket && value instanceof Duplex && 'secureConnecting' in value;
      // biome-ignore lint/complexity/noThisInStatic: asked of that class, not of Duplex.
      return ours || super[Symbol.hasInstance](value);
    }

    override _read(): void {
      throw ceiling('read');
    }

    override _write(_chunk: unknown, _encoding: string, callback: (error: Error) => void): void {
      callback(ceiling('write'));
    }

    _destroy(error: Error | null, callback: (error: Error | null) => void): void {
      this._handle = null;
      callback(error);
    }
  }

  for (const name of REFUSED) {
    Object.defineProperty(TLSSocket.prototype, name, {
      value(this: TLSSocket) {
        // Node's proxies of a closed handle; `smtp-server` asks one for its error's text.
        if (this._handle === null && /^(get(?!.*X509)|is|enable)/.test(name)) return null;
        throw ceiling(name);
      },
      writable: true,
      configurable: true,
    });
  }

  /** Holds nothing of its options: a connection it is given to refuses by name. */
  function SecureContext(
    this: unknown,
    secureProtocol?: unknown,
    secureOptions?: unknown,
    minVersion?: unknown,
    maxVersion?: unknown,
  ): unknown {
    checkSecureContext({ secureProtocol, secureOptions, minVersion, maxVersion });
    const self = this instanceof SecureContext ? this : Object.create(SecureContext.prototype);
    return Object.assign(self, { context: nativeContext() });
  }
  function createSecureContext(options?: unknown): unknown {
    if (options && (typeof options !== 'object' || Array.isArray(options)))
      throw new ERR_INVALID_ARG_TYPE('options', 'object', options);
    checkSecureContext((options || {}) as Record<string, unknown>);
    return Object.assign(Object.create(SecureContext.prototype), { context: nativeContext() });
  }

  class Server {
    constructor() {
      throw new NotImplementedError('tls.Server');
    }
  }
  for (const [constructor, name] of [
    [TLSSocket, 'TLSSocket'],
    [Server, 'Server'],
    [TLSWrap, 'TLSWrap'],
    [JSStreamSocket, 'JSStreamSocket'],
    [SecureContext, 'SecureContext'],
    [createSecureContext, 'createSecureContext'],
  ] as const) {
    Object.defineProperty(constructor, 'name', { value: name, configurable: true });
  }
  return { TLSSocket, Server, SecureContext, createSecureContext };
}
