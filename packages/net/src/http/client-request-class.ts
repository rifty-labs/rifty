/**
 * `http.ClientRequest` of one `node:http`: `new` makes a request as `http.request` does, `instanceof`
 * knows every one. Its prototype is Node's place in the chain, not rifty's requests' own: what a
 * program puts there reaches the objects it makes over it (`util.inherits`), not them.
 */
import { NotImplementedError } from '@riftydev/io';
import { headersSent } from './client-headers.ts';
import { ClientRequest as Request } from './client-request.ts';
import { requestWithAgent } from './client.ts';
import { OutgoingMessage, nodeModule } from './node-messages.ts';

type Args = Parameters<typeof requestWithAgent>;
const { defineProperty, setPrototypeOf } = Object;
const hasInstance = Function.prototype[Symbol.hasInstance];
/** `ClientRequest.prototype`'s own that `OutgoingMessage` has no form of. */
const OWN = ['abort', 'onSocket', 'clearTimeout', 'setNoDelay', 'setSocketKeepAlive'] as const;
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
