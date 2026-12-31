/**
 * `internalBinding('udp_wrap')` of a host with no UDP: Linux's loopback with nobody on it. A socket
 * gets a port of its own, a datagram to this machine leaves and nobody has it, a connected socket hears
 * so (`ECONNREFUSED`). What another party would see is refused by name: a port of the program's choice,
 * another machine, one of these sockets as the receiver.
 */
import { primordials } from '@riftydev/io';
import { bindFrame } from '@riftydev/io/internal';
import { readByLoop } from '../../internal/event-loop-keepalive.ts';
import { holdHostIo } from '../host-async-hold.ts';
import { type SameRealmCallbacks, sameRealmCallbacks } from '../process-bootstrap-identity.ts';
import { publicNodeProcess } from '../process-public.ts';
import { pollCallbackQueue } from '../timers-poll.ts';
import { setImmediate } from '../timers.ts';
import { AF_INET, AF_INET6, AddressHandle } from './block-list.ts';
import {
  EACCES,
  EADDRINUSE,
  EBADF,
  ECONNREFUSED,
  EINVAL,
  EISCONN,
  EMSGSIZE,
  ENETUNREACH,
  REFUSED,
  type UvContext,
  refusal,
  uvContext,
} from './system-error.ts';

const { MathFloor, MathMax, MathMin, MathRandom, SafeSet, SafeWeakSet } =
  primordials as unknown as {
    MathFloor(value: number): number;
    MathMax(...values: number[]): number;
    MathMin(...values: number[]): number;
    MathRandom(): number;
    SafeSet: SetConstructor;
    SafeWeakSet: WeakSetConstructor;
  };
export const owner_symbol: unique symbol = (primordials.Symbol as SymbolConstructor)(
  'owner_symbol',
) as never;

export function nextTick(run: (...args: unknown[]) => void, ...args: unknown[]): void {
  (publicNodeProcess() as { nextTick: typeof nextTick }).nextTick(run, ...args);
}

type Family = typeof AF_INET | typeof AF_INET6;
interface Name {
  address?: string;
  family?: string;
  port?: number;
}

/** The ports this realm's sockets have: Linux's range. */
const ports = new SafeSet<number>();
const FIRST_PORT = 32768;
const PORTS = 28232;
/** 0: none is left. */
function takePort(): number {
  if (ports.size === PORTS) return 0;
  let port = MathFloor(MathRandom() * PORTS);
  while (ports.has(FIRST_PORT + port)) port = (port + 1) % PORTS;
  ports.add(FIRST_PORT + port);
  return FIRST_PORT + port;
}

/** The bound sockets, for a realm that goes on to another program. */
const open = new SafeSet<UDP>();
export const openSockets = (): ReadonlySet<UDP> => new SafeSet(open);
export function closeSockets(before?: ReadonlySet<UDP>): void {
  for (const socket of open) if (!before?.has(socket)) socket.close();
}

/** The sockets a `bind` of the program's own is under way for: not `send`'s or `connect`'s. */
export const programsOwn = new SafeWeakSet<object>();

/** Callbacks of the loop's poll phase, whatever clock the program faked before this file was read. */
const poll = pollCallbackQueue(setImmediate);

const LOOPBACK6 = 1n;
const BROADCAST = 0xffff7fffffffn;
/** `IOV_MAX`: the parts of one datagram. */
const MOST_PARTS = 1024;
/** Of a socket's buffers, in bytes: Linux keeps twice what is asked for. */
const DEFAULT_BUFFER = 212992;
const mapped = (bits: bigint): boolean => bits >> 32n === 0xffffn;

function read(text: string, port: number, family: Family): AddressHandle | undefined {
  try {
    return new AddressHandle(text, port, family, 0);
  } catch {
    return undefined;
  }
}

/** This machine's address as Linux takes it (`0.0.0.0` and `::` are its loopback); undefined: another's. */
function onLoopback(to: AddressHandle, family: Family): string | undefined {
  if (to.bits === 0n || to.bits === LOOPBACK6) return '::1';
  if (!mapped(to.bits)) return undefined;
  const ipv4 = to.bits & 0xffffffffn;
  if (ipv4 !== 0n && ipv4 >> 24n !== 127n) return undefined;
  if (ipv4 === 0n) return family === AF_INET ? '127.0.0.1' : '::ffff:127.0.0.1';
  return to.text;
}

/** Node's request object: `dgram.js` keeps the list and the callback on it. */
export class SendWrap {}

export class UDP {
  #family: Family | undefined;
  #only = false;
  #port = 0;
  #peer: string | undefined;
  #peerPort = 0;
  /** The last datagram of a connected socket found nobody. */
  #failed = false;
  #refed = true;
  #broadcast = false;
  #receiveBuffer = DEFAULT_BUFFER;
  #sendBuffer = DEFAULT_BUFFER;
  #receiving = false;
  #release: (() => void) | undefined;
  /** The program that made it. */
  readonly #owner: SameRealmCallbacks | undefined;
  readonly #closed = (): void => this.close();
  declare [owner_symbol]: object;
  declare onmessage: (nread: number, handle: UDP) => void;
  declare onerror: (nread: number, handle: UDP, error: Error) => void;
  /** In the async context the socket was made in, as a handle's callbacks. */
  readonly #receive = bindFrame(() => {
    if (!this.#failed || !this.#receiving) return;
    this.#failed = false;
    this.onmessage(ECONNREFUSED, this);
  });

  constructor(owner = sameRealmCallbacks()) {
    this.#owner = owner;
  }

  /** rifty's `async_hooks` numbers no resources. */
  getAsyncId(): number {
    return 0;
  }

  #bind(port: number, flags: number, family: Family): number {
    if (port !== 0 || programsOwn.has(this[owner_symbol])) return REFUSED;
    this.#only = (flags & 1) !== 0;
    if (this.#only && family === AF_INET) return EINVAL;
    this.#port = takePort();
    if (this.#port === 0) return EADDRINUSE;
    this.#family = family;
    open.add(this);
    this.#owner?.end.addEventListener('abort', this.#closed, { once: true });
    return 0;
  }
  bind(_ip: string, port: number, flags: number): number {
    return this.#bind(port, flags, AF_INET);
  }
  bind6(_ip: string, port: number, flags: number): number {
    return this.#bind(port, flags, AF_INET6);
  }

  #reach(ip: string, port: number, family: Family): string | number {
    const to = read(ip, port, family);
    if (to === undefined) return EINVAL;
    const loopback = onLoopback(to, family);
    if (loopback === undefined || ports.has(port)) return REFUSED;
    if (this.#only && mapped(to.bits)) return ENETUNREACH;
    if (to.bits === BROADCAST && !this.#broadcast) return EACCES;
    if (this.#port === 0) this.#port = takePort();
    return loopback;
  }

  #connect(ip: string, port: number, family: Family): number {
    const peer = this.#reach(ip, port, family);
    if (typeof peer === 'number') return peer;
    this.#peer = peer;
    this.#peerPort = port;
    return 0;
  }
  connect(ip: string, port: number): number {
    return this.#connect(ip, port, AF_INET);
  }
  connect6(ip: string, port: number): number {
    return this.#connect(ip, port, AF_INET6);
  }
  /** Linux takes back the port it chose; the next datagram gets another. */
  disconnect(): number {
    this.#peer = undefined;
    ports.delete(this.#port);
    this.#port = 0;
    return 0;
  }

  /** `(req, list, count, port, ip, hasCallback)`; connected: without the address. The size sent, plus one. */
  #send(args: unknown[], family: Family): number {
    const [, list, count, port, ip] = args as [unknown, ArrayBufferView[], number, number, string];
    const connected = this.#peer;
    // An address beside a peer: sent before `connect` was done.
    if (connected !== undefined && args.length === 6) return EISCONN;
    const to = connected ?? this.#reach(ip, port, family);
    if (typeof to === 'number') {
      // Node drops an error nobody asked for. This is none: it is said as a failed lookup is.
      if (to === REFUSED && args[5] !== true)
        nextTick(() => this.onerror(REFUSED, this, refusal('send')));
      return to;
    }
    let size = 0;
    for (let i = 0; i < count; i++) size += (list[i] as ArrayBufferView).byteLength;
    const { bits } = read(to, 0, family) as AddressHandle;
    const ipv4 = family === AF_INET || mapped(bits);
    if (count > MOST_PARTS || size > (ipv4 ? 65507 : 65527)) return EMSGSIZE;
    if (this.#failed) {
      this.#failed = false;
      return ECONNREFUSED;
    }
    // To a broadcast no one answers.
    if (connected !== undefined && bits !== BROADCAST) {
      this.#failed = true;
      // The loop's next poll, if it comes to one: this holds no process.
      const owner = this.#owner;
      poll(
        owner
          ? () => {
              if (owner.holdsLoop()) owner.invoke(this.#receive);
            }
          : () => readByLoop(this.#receive),
        false,
      );
    }
    return size + 1;
  }
  send(...args: unknown[]): number {
    return this.#send(args, AF_INET);
  }
  send6(...args: unknown[]): number {
    return this.#send(args, AF_INET6);
  }

  #name(out: Name, address: string, port: number): number {
    out.address = address;
    out.family = this.#family === AF_INET ? 'IPv4' : 'IPv6';
    out.port = port;
    return 0;
  }
  getsockname(out: Name): number {
    if (this.#family === undefined) return EBADF;
    const peer = this.#peer;
    if (this.#family === AF_INET)
      return this.#name(out, peer === undefined ? '0.0.0.0' : '127.0.0.1', this.#port);
    const ipv4 = peer !== undefined && peer !== '::1';
    return this.#name(
      out,
      peer === undefined ? '::' : ipv4 ? '::ffff:127.0.0.1' : '::1',
      this.#port,
    );
  }
  getpeername(out: Name): number {
    return this.#name(out, this.#peer as string, this.#peerPort);
  }

  #option(valid: boolean): number {
    return valid ? (this.#family === undefined ? EBADF : 0) : EINVAL;
  }
  setBroadcast(on: number): number {
    const error = this.#option(true);
    if (error === 0) this.#broadcast = on !== 0;
    return error;
  }
  setTTL(ttl: number): number {
    return this.#option((ttl | 0) >= 1 && (ttl | 0) <= 255);
  }
  setMulticastTTL(ttl: number): number {
    return this.#option((ttl | 0) >= 0 && (ttl | 0) <= 255);
  }
  setMulticastLoopback(): number {
    return this.#option(true);
  }
  // Another machine's side of them.
  setMulticastInterface(): never {
    throw refusal('setMulticastInterface');
  }
  addMembership(): never {
    throw refusal('addMembership');
  }
  dropMembership(): never {
    throw refusal('dropMembership');
  }
  addSourceSpecificMembership(): never {
    throw refusal('addSourceSpecificMembership');
  }
  dropSourceSpecificMembership(): never {
    throw refusal('dropSourceSpecificMembership');
  }
  bufferSize(size: number, receive: boolean, failed: UvContext): number | undefined {
    const errno = this.#option(size <= 0x7fffffff);
    if (errno !== 0) {
      uvContext(failed, errno, `uv_${receive ? 'recv' : 'send'}_buffer_size`);
      return undefined;
    }
    const kept = MathMin(MathMax(size * 2, receive ? 2304 : 4608), DEFAULT_BUFFER * 2);
    if (size !== 0 && receive) this.#receiveBuffer = kept;
    if (size !== 0 && !receive) this.#sendBuffer = kept;
    return receive ? this.#receiveBuffer : this.#sendBuffer;
  }
  getSendQueueSize(): number {
    return 0;
  }
  getSendQueueCount(): number {
    return 0;
  }

  #hold(): void {
    const hold = this.#receiving && this.#refed;
    if (hold === (this.#release !== undefined)) return;
    this.#release?.();
    this.#release = hold ? holdHostIo(this.#owner, 'UDPWrap') : undefined;
  }
  recvStart(): number {
    this.#receiving = true;
    this.#hold();
    return 0;
  }
  recvStop(): number {
    this.#receiving = false;
    this.#hold();
    return 0;
  }
  ref(): void {
    this.#refed = true;
    this.#hold();
  }
  unref(): void {
    this.#refed = false;
    this.#hold();
  }
  hasRef(): boolean {
    return this.#refed;
  }
  close(): void {
    this.recvStop();
    ports.delete(this.#port);
    open.delete(this);
    this.#owner?.end.removeEventListener('abort', this.#closed);
  }
}

/** `UDP` whose sockets are `owner`'s. Called with `new`, it gives a `UDP`: no name of its own to print. */
export function udpOf(owner: SameRealmCallbacks | undefined): new () => UDP {
  // biome-ignore lint/complexity/useArrowFunction: it is called with `new`.
  return function () {
    return new UDP(owner);
  } as unknown as new () => UDP;
}
