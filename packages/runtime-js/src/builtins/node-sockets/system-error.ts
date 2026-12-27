/** Node's `ErrnoException` for the errnos of these files; io's asks `util.getSystemErrorName`, which rifty lacks. */
import { NotImplementedError, primordials } from '@riftydev/io';

const HostError = primordials.Error as ErrorConstructor;

export const EBADF = -9;
export const EACCES = -13;
export const EINVAL = -22;
export const EMSGSIZE = -90;
export const EADDRINUSE = -98;
export const ENETUNREACH = -101;
export const ECONNREFUSED = -111;
/** No errno: an error made of it is the refusal by name. */
export const REFUSED = -0x10000;

export const refusal = (method: string): Error =>
  new NotImplementedError(`dgram.Socket.${method}`, 'rifty has no UDP');

const NAMES: Readonly<Record<number, string>> = {
  [EBADF]: 'EBADF',
  [EACCES]: 'EACCES',
  [EINVAL]: 'EINVAL',
  [EMSGSIZE]: 'EMSGSIZE',
  [EADDRINUSE]: 'EADDRINUSE',
  [ENETUNREACH]: 'ENETUNREACH',
  [ECONNREFUSED]: 'ECONNREFUSED',
};

export interface SystemError extends Error {
  errno: number;
  code: string;
  syscall: string;
  address?: string;
  port?: number;
  hostname?: string;
}

/** Called with `new` by Node's files. */
export function ErrnoException(errno: number, syscall: string, original?: string): SystemError {
  // `bind({ fd })`, which Node calls `open`.
  if (errno === REFUSED) return refusal('bind') as SystemError;
  const code = NAMES[errno] as string;
  const error = new HostError(`${syscall} ${code}${original ? ` ${original}` : ''}`) as SystemError;
  error.errno = errno;
  error.code = code;
  error.syscall = syscall;
  return error;
}
