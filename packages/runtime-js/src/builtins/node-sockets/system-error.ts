/** Node's `ErrnoException` for the errnos of these files; io's asks `util.getSystemErrorName`, which rifty lacks. */
import { NotImplementedError, primordials } from '@riftydev/io';

const HostError = primordials.Error as ErrorConstructor;

export const EBADF = -9;
export const EACCES = -13;
export const EINVAL = -22;
export const EMSGSIZE = -90;
export const EISCONN = -106;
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
  [EISCONN]: 'EISCONN',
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

/** What libuv's `ctx` of a failed call has; the two errors a buffer's size meets. */
export interface UvContext {
  errno?: number;
  code?: string;
  message?: string;
  syscall?: string;
}
export function uvContext(context: UvContext, errno: number, syscall: string): void {
  context.errno = errno;
  context.code = NAMES[errno] as string;
  context.message = errno === EBADF ? 'bad file descriptor' : 'invalid argument';
  context.syscall = syscall;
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
