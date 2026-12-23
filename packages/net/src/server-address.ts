import { NotImplementedError } from '@riftydev/io';

export interface AddressInfo {
  readonly address: string;
  readonly family: 'IPv4' | 'IPv6';
  readonly port: number;
}

/**
 * The port registry is host-agnostic and exposes one effective loopback
 * endpoint. Requested listen hosts are deliberately ignored (ADR-0054).
 */
export function createVirtualAddressInfo(port: number): AddressInfo {
  return {
    address: '127.0.0.1',
    family: 'IPv4',
    port,
  };
}

/** Node binds a string that is no port number, or `path` without `port`, to a Unix socket. */
export function refusePipe(target: unknown): void {
  const path =
    typeof target === 'object' && target !== null && !('port' in target)
      ? (target as { path?: unknown }).path
      : target;
  if (typeof path === 'string' && !(Number(path) >= 0))
    throw new NotImplementedError(
      'net.Server.listen.path',
      'the browser has no Unix sockets or named pipes; listen on a port',
    );
}
