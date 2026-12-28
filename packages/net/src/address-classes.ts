import { type NetAddresses, NotImplementedError, fileGetters, netAddresses } from '@riftydev/io';

/** `net.BlockList` and `net.SocketAddress`: runtime-js reads their file now. */
export function addressClasses(): NetAddresses {
  if (!netAddresses) throw new NotImplementedError('net.BlockList');
  return netAddresses();
}

/** `options.blockList` as Node checks it. The package alone has no list a value could be. */
export function checkBlockList(value: unknown): void {
  netAddresses?.().checkBlockList(value);
}

/** Node's getters of the two on a `net` module object. */
export function defineAddressClasses<T extends object>(net: T): T {
  for (const name of ['BlockList', 'SocketAddress'] as const) {
    const get = () => addressClasses()[name];
    fileGetters.add(get);
    Object.defineProperty(net, name, { get, enumerable: true, configurable: true });
  }
  return net;
}
