/**
 * `internalBinding('udp_wrap')` of a host with no UDP: Linux's loopback with nobody on it. A socket
 * gets a port of its own, a datagram to this machine leaves and nobody has it, a connected socket hears
 * so (`ECONNREFUSED`). What another party would see is refused by name: a port of the program's choice,
 * another machine, one of these sockets as the receiver.
 */
import { primordials } from '@riftydev/io';
import { bindFrame } from '@riftydev/io/internal';
import { commandHttpEnd } from '../../internal/command-http.ts';
import { holdHostIo } from '../host-async-hold.ts';
import { sameRealmCallbacks } from '../process-bootstrap-identity.ts';
import { publicNodeProcess } from '../process-public.ts';
import { setImmediate } from '../timers.ts';
import { AF_INET, AF_INET6, AddressHandle } from './block-list.ts';
import {
  EBADF,
  ECONNREFUSED,
  EINVAL,
  EMSGSIZE,
  ENETUNREACH,
  REFUSED,
  refusal,
} from './system-error.ts';

const { MathFloor, MathRandom, SafeSet } = primordials as unknown as {
  MathFloor(value: number): number;
  MathRandom(): number;
  SafeSet: SetConstructor;
};

export function nextTick(run: (...args: unknown[]) => void, ...args: unknown[]): void {
  (publicNodeProcess() as { nextTick: typeof nextTick }).nextTick(run, ...args);
}

type Family = typeof AF_INET | typeof AF_INET6;
interface Name {
  address?: string;
  family?: string;
  port?: number;
}

/** The ports this realm's sockets have. */
const ports = new SafeSet<number>();
function takePort(): number {
  let port: number;
  // Linux's range.
  do port = 32768 + MathFloor(MathRandom() * 28232);
  while (ports.has(port));
  ports.add(port);
  return port;
}

const LOOPBACK6 = 1n;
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
  #receiving = false;
  #release: (() => void) | undefined;
  /** The program that made it. */
  readonly #owner = sameRealmCallbacks();
  /** Its end: a realm goes on to the next program. */
  readonly #end = this.#owner?.end ?? commandHttpEnd();
  readonly #closed = (): void => this.close();
  declare onmessage: (nread: number, handle: UDP) => void;
  declare onerror: (nread: number, handle: UDP, error: Error) => void;
  /** In the async context the socket was made in, as a handle's callbacks. */
  readonly #receive = bindFrame(() => {
    if (!this.#failed || !this.#receiving) return;
    this.#failed = false;
    this.onmessage(ECONNREFUSED, this);
  });

  /** rifty's `async_hooks` numbers no resources. */
  getAsyncId(): number {
    return 0;
  }

  #bind(port: number, flags: number, family: Family): number {
    if (port !== 0) return REFUSED;
    this.#family = family;
    this.#only = (flags & 1) !== 0;
    this.#port = takePort();
    this.#end?.addEventListener('abort', this.#closed, { once: true });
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
    const [, list, count, port, ip] = args as [unknown, Uint8Array[], number, number, string];
    const connected = this.#peer;
    const to = connected ?? this.#reach(ip, port, family);
    if (typeof to === 'number') {
      // Node drops an error nobody asked for. This is none: it is said as a failed lookup is.
      if (to === REFUSED && args[5] !== true)
        nextTick(() => this.onerror(REFUSED, this, refusal('send')));
      return to;
    }
    let size = 0;
    for (let i = 0; i < count; i++) size += (list[i] as Uint8Array).length;
    const ipv4 = family === AF_INET || mapped((read(to, 0, family) as AddressHandle).bits);
    if (size > (ipv4 ? 65507 : 65527)) return EMSGSIZE;
    if (this.#failed) {
      this.#failed = false;
      return ECONNREFUSED;
    }
    if (connected !== undefined) {
      this.#failed = true;
      // The loop's next poll; it holds no process its socket does not.
      setImmediate(this.#receive).unref();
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
  setBroadcast(): number {
    return this.#option(true);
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
  // Another machine's side of them, and the buffers there are none of.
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
  bufferSize(size: number, receive: boolean): never {
    throw refusal(`${size === 0 ? 'get' : 'set'}${receive ? 'Recv' : 'Send'}BufferSize`);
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
    this.#release = hold ? holdHostIo(this.#owner) : undefined;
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
    this.#end?.removeEventListener('abort', this.#closed);
  }
}
