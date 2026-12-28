/**
 * `dns.lookupService`, `dns.reverse` and `dns.resolve*` where no one can be asked: Node v24.16.0's checks
 * (`lib/dns.js`, `lib/internal/dns/{callback_resolver,promises}.js`), this machine's own name, and a
 * refusal by name for the rest.
 */
import { NotImplementedError, admitPool, nodeInternals, primordials } from '@riftydev/io';
import { bindFrame, isIP } from '@riftydev/io/internal';
import { forItsProcess } from '../process-bootstrap-identity.ts';
import { queueRequestTurn } from '../timers.ts';
import { AF_INET, AF_INET6, AddressHandle } from './block-list.ts';
import { EINVAL, ErrnoException } from './system-error.ts';

const { Promise: HostPromise } = primordials as unknown as {
  Promise: PromiseConstructor;
};
type ErrorClass = new (...args: unknown[]) => Error;
const { codes } = nodeInternals('internal/errors') as unknown as {
  codes: Record<'ERR_INVALID_ARG_VALUE' | 'ERR_MISSING_ARGS' | 'ERR_SOCKET_BAD_PORT', ErrorClass>;
};
const { validateFunction, validateString } = nodeInternals('internal/validators') as unknown as {
  validateFunction(value: unknown, name: string): void;
  validateString(value: unknown, name: string): void;
};

/** Node's own `validatePort`, which io's set does not carry. */
export function validatePort(port: unknown, name = 'Port', allowZero = true): number {
  if (
    (typeof port !== 'number' && typeof port !== 'string') ||
    (typeof port === 'string' && primordials.StringPrototypeTrim(port) === '') ||
    +port !== +port >>> 0 ||
    +port > 0xffff ||
    (port === 0 && !allowZero)
  )
    throw new codes.ERR_SOCKET_BAD_PORT(name, port, allowZero);
  return (port as number) | 0;
}

function addressOf(text: unknown): AddressHandle | undefined {
  if (typeof text !== 'string') return undefined;
  for (const family of [AF_INET, AF_INET6] as const)
    try {
      return new AddressHandle(text, 0, family, 0);
    } catch {}
  return undefined;
}

/** `kind`: as `process.getActiveResourcesInfo()` names the request; it names none of c-ares'. */
const askPool = (answer: () => void, kind?: string): unknown =>
  queueRequestTurn(
    bindFrame(() => admitPool(answer)),
    kind,
  );

type Answer = (error: Error | null, ...values: string[]) => void;

function askService(address: unknown, port: unknown, answer: Answer): void {
  const bits = (addressOf(address) as AddressHandle).bits;
  const service = `${+(port as string)}`;
  const tell = forItsProcess(() => {
    if (bits === 1n || bits === 0xffff7f000001n) answer(null, 'localhost', service);
    else answer(new NotImplementedError(`dns.lookupService('${address}')`));
  });
  askPool(tell, 'GetNameInfoReqWrap');
}
function checkService(address: unknown, port: unknown): void {
  if (isIP(address as string) === 0) throw new codes.ERR_INVALID_ARG_VALUE('address', address);
  validatePort(port);
}

export function lookupService(...args: unknown[]): void {
  if (args.length !== 3) throw new codes.ERR_MISSING_ARGS('address', 'port', 'callback');
  const [address, port, callback] = args;
  checkService(address, port);
  validateFunction(callback, 'callback');
  askService(address, port, callback as Answer);
}

/** Node's `EINVAL`, in the call; undefined: an address, which is asked of nobody here. */
function badName(name: string): Error | undefined {
  if (addressOf(name) !== undefined) return undefined;
  const error = ErrnoException(EINVAL, 'getHostByAddr', name);
  if (name) error.hostname = name;
  return error;
}
const unanswered = (name: string): Error => new NotImplementedError(`dns.reverse('${name}')`);

export function reverse(name: string, callback: Answer): void {
  validateString(name, 'name');
  validateFunction(callback, 'callback');
  const error = badName(name);
  if (error) throw error;
  askPool(forItsProcess(() => callback(unanswered(name))));
}

/** Each record type `dns.resolve` takes, by the end of its own function's name. */
const RECORDS: Record<string, string> = Object.assign(Object.create(null), { A: '4', AAAA: '6' });
for (const type of 'Any Caa Cname Mx Naptr Ns Ptr Soa Srv Tlsa Txt'.split(' '))
  RECORDS[type.toUpperCase()] = type;
function checkRecord(type: unknown): void {
  validateString(type, 'rrtype');
  if (!RECORDS[type as string]) throw new codes.ERR_INVALID_ARG_VALUE('rrtype', type);
}
const unresolved = (of: string, name: unknown): Error =>
  new NotImplementedError(`dns.resolve${of}('${name}')`, 'no DNS server can be asked');
/** A turn of its own: Node asks its servers past the thread pool. */
const answerLater = (answer: () => void): unknown => queueRequestTurn(bindFrame(answer));

/** `dns.resolve` and `dns.resolve<of>`. */
export function resolveRecords(of: string, args: readonly unknown[]): void {
  const [name, given] = args;
  let callback = args.length > 2 ? args[2] : given;
  if (of === '') {
    if (typeof given === 'function') callback = given;
    else {
      checkRecord(given);
      callback = args[2];
    }
  }
  validateString(name, 'name');
  validateFunction(callback, 'callback');
  answerLater(forItsProcess(() => (callback as Answer)(unresolved(of, name))));
}

export const promises = {
  resolveRecords(of: string, [name, given]: readonly unknown[]): Promise<never> {
    if (of === '' && given !== undefined) checkRecord(given);
    validateString(name, 'name');
    return new HostPromise((_, reject) => answerLater(() => reject(unresolved(of, name))));
  },
  lookupService(...args: unknown[]): Promise<unknown> {
    if (args.length !== 2) throw new codes.ERR_MISSING_ARGS('address', 'port');
    const [address, port] = args;
    checkService(address, port);
    return new HostPromise((resolve, reject) =>
      askService(address, port, (error, hostname, service) =>
        error ? reject(error) : resolve({ hostname, service }),
      ),
    );
  },
  reverse(name: string): Promise<never> {
    validateString(name, 'name');
    return new HostPromise((_, reject) => {
      const error = badName(name);
      if (error) reject(error);
      else askPool(() => reject(unanswered(name)));
    });
  },
};
