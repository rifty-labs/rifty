/**
 * `http.ClientRequest` of one `node:http`: `new` makes a request as `http.request` does, `instanceof`
 * knows every one. Its prototype is Node's place in the chain, not rifty's requests' own: what a
 * program puts there reaches the objects it makes over it (`util.inherits`), not them. A request is an
 * `OutgoingMessage` too: what it would take from there without the state it stands on is here.
 */
import { NotImplementedError, getDefaultHighWaterMark } from '@riftydev/io';
import { headersSent } from './client-headers.ts';
import { ClientRequest as Request } from './client-request.ts';
import { requestWithAgent } from './client.ts';
import { OutgoingMessage, nodeModule } from './node-messages.ts';

type Args = Parameters<typeof requestWithAgent>;
const { defineProperties, defineProperty, getOwnPropertyDescriptors, setPrototypeOf } = Object;
const hasInstance = Function.prototype[Symbol.hasInstance];
/** `ClientRequest.prototype`'s own that `OutgoingMessage` has no form of. */
const OWN = ['abort', 'onSocket', 'clearTimeout', 'setNoDelay', 'setSocketKeepAlive'] as const;
/** Node's steps from a head to its socket: fetch writes this one. */
const STEPS = ['_finish', '_flushOutput', '_renderHeaders', '_send', '_storeHeader', '_writeRaw'];
const MEMBERS = {
  /** No request's, as in Node: `destroy(err)` is told by `'error'`. */
  get errored(): null {
    return null;
  },
  get writableHighWaterMark(): number {
    return output(this).own?.writableHighWaterMark ?? getDefaultHighWaterMark(false);
  },
  get writableCorked(): number {
    const { own, held } = output(this);
    return own ? own.writableCorked : held.corked;
  },
  get writableLength(): number {
    const { own, held, queued } = output(this);
    return own ? own.writableLength : held.length + queued;
  },
  get writableNeedDrain(): boolean {
    const { own, held, needDrain } = output(this);
    if (own) return own.writableNeedDrain;
    return (needDrain || held.full) && !(this as unknown as Request).destroyed;
  },
  cork(): void {
    const { own, held, record } = output(this);
    if (own) own.cork();
    else {
      record('cork');
      held.corked++;
    }
  },
  uncork(): void {
    const { own, held, record, pass } = output(this);
    if (own) own.uncork();
    else {
      record('uncork');
      if (--held.corked === 0) held.release(pass);
    }
  },
};
const output = (request: unknown) => (request as Request)._output();
interface Rendered {
  _implicitHeader(): void;
  _storeHeader(first: string, headers: unknown): void;
  readonly [member: string | symbol]: unknown;
}

export function clientRequestClass(globalAgent: Args[0], readEnv: Args[1]): typeof Request {
  function ClientRequest(input: Args[3], options: Args[4], cb: Args[5]): Request {
    if (new.target?.prototype !== prototype)
      throw new NotImplementedError(
        'http.ClientRequest.subclass',
        'only `new http.ClientRequest()` makes a request',
      );
    return requestWithAgent(globalAgent, readEnv, undefined, input, options, cb);
  }
  // Here, not at the module's top: a side effect there stays in every bundle of `@riftydev/net`.
  setPrototypeOf(Request.prototype, OutgoingMessage.prototype);
  defineProperties(Request.prototype, getOwnPropertyDescriptors(MEMBERS));
  for (const name of STEPS)
    defineProperty(Request.prototype, name, {
      configurable: true,
      writable: true,
      value() {
        throw new NotImplementedError(
          `http.ClientRequest.${name}`,
          'fetch writes the request head',
        );
      },
    });
  // Bundlers rename a function whose name is taken; a program sees Node's.
  defineProperty(ClientRequest, 'name', { value: 'ClientRequest', configurable: true });
  const { prototype } = ClientRequest;
  setPrototypeOf(ClientRequest, OutgoingMessage);
  setPrototypeOf(prototype, OutgoingMessage.prototype);
  for (const name of OWN)
    (prototype as Record<string, unknown>)[name] = () => {
      throw new NotImplementedError(`http.ClientRequest.prototype.${name}`);
    };
  /** `_http_client.js:493` */
  (prototype as Rendered)._implicitHeader = function () {
    if (this._header) throw headersSent('render');
    const { kOutHeaders } = nodeModule('internal/http') as { kOutHeaders: symbol };
    this._storeHeader(`${this.method} ${this.path} HTTP/1.1\r\n`, this[kOutHeaders]);
  };
  defineProperty(ClientRequest, Symbol.hasInstance, {
    value(this: { prototype: unknown }, value: unknown) {
      return (
        (this.prototype === prototype && value instanceof Request) || hasInstance.call(this, value)
      );
    },
  });
  return ClientRequest as unknown as typeof Request;
}
