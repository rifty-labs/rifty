/**
 * `dns.lookupService` where no one can be asked: Node v24.16.0's checks (`lib/dns.js`,
 * `lib/internal/dns/promises.js`), this machine's own name, and a refusal by name for the rest.
 */
import { NotImplementedError, nodeInternals, primordials } from '@riftydev/io';
import { isIP } from '@riftydev/io/internal';
import { askPool } from '../pool-request.ts';
import type { AddressHandle } from './block-list.ts';
import { addressOf } from './name-channel.ts';

const { Promise: HostPromise } = primordials as unknown as {
  Promise: PromiseConstructor;
};
type ErrorClass = new (...args: unknown[]) => Error;
const { codes } = nodeInternals('internal/errors') as unknown as {
  codes: Record<'ERR_INVALID_ARG_VALUE' | 'ERR_MISSING_ARGS' | 'ERR_SOCKET_BAD_PORT', ErrorClass>;
};
const { validateFunction } = nodeInternals('internal/validators') as unknown as {
  validateFunction(value: unknown, name: string): void;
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

type Answer = (error: Error | null, ...values: string[]) => void;

function askService(address: unknown, port: unknown, answer: Answer): void {
  const bits = (addressOf(address) as AddressHandle).bits;
  const service = `${+(port as string)}`;
  const tell = () => {
    if (bits === 1n || bits === 0xffff7f000001n) answer(null, 'localhost', service);
    else answer(new NotImplementedError(`dns.lookupService('${address}')`));
  };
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

export const promises = {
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
};
