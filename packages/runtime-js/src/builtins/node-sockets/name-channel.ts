/**
 * Node's `internalBinding('cares_wrap')` for its `Resolver` (`src/cares_wrap.cc` v24.16.0) where no name
 * server can be asked: it keeps what a program sets, answers `localhost` for the machine's own server, as
 * systemd-resolved does (RFC 6761), and refuses the rest by name.
 */
import { NotImplementedError, primordials } from '@riftydev/io';
import { askPool } from '../pool-request.ts';
import { sameRealmCallbacks } from '../process-bootstrap-identity.ts';
import { AF_INET, AF_INET6, AddressHandle } from './block-list.ts';
import { EINVAL, type SystemError } from './system-error.ts';

const {
  ArrayPrototypeMap: map,
  ArrayPrototypeSome: some,
  TypeError: HostTypeError,
  SafeSet,
} = primordials as unknown as {
  ArrayPrototypeMap<T, R>(list: readonly T[], as: (value: T) => R): R[];
  ArrayPrototypeSome<T>(list: readonly T[], is: (value: T) => boolean): boolean;
  TypeError: ErrorConstructor;
  SafeSet: SetConstructor;
};

const ESETSRVPENDING = -1000;
export const strerror = (code: number): string =>
  code === ESETSRVPENDING ? 'There are pending queries.' : `Unknown error ${code}`;

export function addressOf(text: unknown): AddressHandle | undefined {
  if (typeof text !== 'string') return undefined;
  for (const family of [AF_INET, AF_INET6] as const)
    try {
      return new AddressHandle(text, 0, family, 0);
    } catch {}
  return undefined;
}

/** As Node's files fill it; one has `callback`, a promise's has `reject`. */
export class QueryReqWrap {
  declare hostname: string;
  declare callback?: (error: Error) => void;
  declare reject?: (error: Error) => void;
  declare oncomplete: (error: string | null, found?: string[], ttls?: number[]) => void;
}

type Server = [address: string, port: number];
/** c-ares's where the machine names none. */
const MACHINE: readonly Server[] = [['127.0.0.1', 53]];
const LOCALHOST: Readonly<Record<string, string>> = { 4: '127.0.0.1', 6: '::1' };

function wrongLocal(message: string): Error {
  const error = new HostTypeError(message) as SystemError;
  error.code = 'ERR_INVALID_ARG_VALUE';
  return error;
}

export class ChannelWrap {
  #servers = MACHINE;
  readonly #asked = new SafeSet<QueryReqWrap>();
  readonly #cancelled = new SafeSet<QueryReqWrap>();
  /** The process that made it: a child in its parent's realm asks from there, whoever calls. */
  readonly #owner = sameRealmCallbacks();

  getServers(): Server[] {
    return map(this.#servers, ([address, port]): Server => [address, port]);
  }

  setServers(servers: readonly [family: number, address: string, port: number][]): number {
    if (this.#asked.size > 0) return ESETSRVPENDING;
    const kept: Server[] = [];
    for (const [, address, port] of servers) {
      const { text } = addressOf(address) as AddressHandle;
      // A C `unsigned short`.
      const at = port & 0xffff;
      if (!some(kept, ([known, its]) => known === text && its === at))
        kept[kept.length] = [text, at];
    }
    this.#servers = kept;
    return 0;
  }

  /** Checked alone: nothing goes out from an address. */
  setLocalAddress(first: string, second?: string): void {
    const [one, two] = [addressOf(first), second === undefined ? null : addressOf(second)];
    if (one === undefined || two === undefined) throw wrongLocal('Invalid IP address.');
    if (one.family === two?.family)
      throw wrongLocal(`Cannot specify two IPv${one.family === AF_INET ? 4 : 6} addresses.`);
  }

  cancel(): void {
    for (const req of this.#asked) this.#cancelled.add(req);
    this.#asked.clear();
  }

  getHostByAddr(req: QueryReqWrap, address: string): number {
    if (addressOf(address) === undefined) return EINVAL;
    return this.#ask(req, `dns.reverse('${address}')`);
  }

  query(req: QueryReqWrap, name: string, type: string): number {
    const known = name !== 'localhost' || this.#servers !== MACHINE ? undefined : LOCALHOST[type];
    return this.#ask(req, `dns.resolve${type}('${name}')`, known);
  }

  #ask(req: QueryReqWrap, asked: string, known?: string): number {
    // With no servers it fails at once, and waits for none.
    if (this.#servers.length > 0) this.#asked.add(req);
    this.#tell(() => {
      this.#asked.delete(req);
      if (this.#cancelled.delete(req)) req.oncomplete('ECANCELLED');
      else if (known) req.oncomplete(null, [known], [0]);
      else {
        const refused = new NotImplementedError(asked, 'no DNS server can be asked');
        if (req.callback) req.callback(refused);
        else req.reject?.(refused);
      }
    });
    return 0;
  }

  #tell(answer: () => void): void {
    const ask = () => askPool(answer, 'QueryReqWrap');
    if (this.#owner) this.#owner.invoke(ask);
    else ask();
  }
}

/** Record types as `resolve<type>` has them; Node's binding: `queryAaaa` of `6`. */
export const TYPES = '4 6 Any Caa Cname Mx Naptr Ns Ptr Soa Srv Tlsa Txt'.split(' ');
for (const type of TYPES) {
  const query = `query${type === '4' ? 'A' : type === '6' ? 'Aaaa' : type}`;
  (ChannelWrap.prototype as unknown as Record<string, unknown>)[query] = function (
    this: ChannelWrap,
    req: QueryReqWrap,
    name: string,
  ) {
    return this.query(req, name, type);
  };
}
