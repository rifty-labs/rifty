/**
 * Node's `internalBinding('block_list')` (`src/node_sockaddr.cc` v24.16.0, over libuv's address
 * text): IP addresses and the rules of a `net.BlockList`. An address is a number of 128 bits, IPv4 as
 * its `::ffff:a.b.c.d`: Node's comparisons of its four family pairs come to that.
 */
import { primordials } from '@riftydev/io';

const {
  ArrayPrototypePush: push,
  ArrayPrototypeUnshift: unshift,
  BigInt: toBigInt,
  Error: HostError,
  Number: toNumber,
  NumberPrototypeToString: numberText,
  RegExpPrototypeExec: exec,
  StringPrototypeSlice: slice,
  StringPrototypeSplit: split,
} = primordials as unknown as {
  ArrayPrototypePush<T>(list: T[], ...values: T[]): number;
  ArrayPrototypeUnshift<T>(list: T[], value: T): number;
  BigInt(value: string | number): bigint;
  Error: ErrorConstructor;
  Number(value: bigint): number;
  NumberPrototypeToString(value: number, radix: number): string;
  RegExpPrototypeExec(pattern: RegExp, text: string): RegExpExecArray | null;
  StringPrototypeSlice(text: string, from: number, to: number): string;
  StringPrototypeSplit(text: string, by: string): string[];
};

/** As the native code makes it: no `NodeError`. */
function invalidAddress(): Error {
  const error: Error & { code?: string } = new HostError('Invalid socket address');
  error.code = 'ERR_INVALID_ADDRESS';
  return error;
}

export const AF_INET = 2;
export const AF_INET6 = 10;
type Family = typeof AF_INET | typeof AF_INET6;
const MAPPED = 0xffffn << 32n;

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?!$)|$)){4}$/;
const GROUP = /^[\da-f]{1,4}$/i;

function readIPv4(text: string): bigint | undefined {
  if (exec(IPV4, text) === null) return undefined;
  const parts = split(text, '.');
  let bits = 0n;
  for (let i = 0; i < 4; i++) bits = (bits << 8n) | toBigInt(parts[i] as string);
  return bits;
}

/** The 16-bit groups of one side of `::`, an IPv4 tail as two. */
function groups(side: string, last: boolean): bigint[] | undefined {
  const words: bigint[] = [];
  if (side === '') return words;
  const parts = split(side, ':');
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] as string;
    const ipv4 = last && i === parts.length - 1 ? readIPv4(part) : undefined;
    if (ipv4 !== undefined) push(words, ipv4 >> 16n, ipv4 & 0xffffn);
    else if (exec(GROUP, part) !== null) push(words, toBigInt(`0x${part}`));
    else return undefined;
  }
  return words;
}

function readIPv6(text: string): bigint | undefined {
  const sides = split(text, '::');
  if (sides.length > 2) return undefined;
  const short = sides.length === 2;
  const head = groups(sides[0] as string, !short);
  const tail = groups(short ? (sides[1] as string) : '', true);
  if (head === undefined || tail === undefined) return undefined;
  const count = head.length + tail.length;
  if (short ? count > 7 : count !== 8) return undefined;
  let bits = 0n;
  for (let i = 0; i < head.length; i++) bits = (bits << 16n) | (head[i] as bigint);
  bits <<= toBigInt(16 * (8 - head.length));
  let low = 0n;
  for (let i = 0; i < tail.length; i++) low = (low << 16n) | (tail[i] as bigint);
  return bits | low;
}

const octet = (bits: bigint, shift: bigint): string => `${(bits >> shift) & 0xffn}`;
const writeIPv4 = (bits: bigint): string =>
  `${octet(bits, 24n)}.${octet(bits, 16n)}.${octet(bits, 8n)}.${octet(bits, 0n)}`;

/** libuv's `inet_ntop6`: the first longest run of two or more zero groups is `::`. */
function writeIPv6(bits: bigint): string {
  const words: number[] = [];
  for (let shift = 112n; shift >= 0n; shift -= 16n)
    push(words, toNumber((bits >> shift) & 0xffffn));
  let base = -1;
  let length = 1;
  for (let i = 0; i < 8; i++) {
    let end = i;
    while (end < 8 && words[end] === 0) end++;
    if (end - i > length) {
      base = i;
      length = end - i;
    }
    i = end;
  }
  if (base === 0 && (length === 6 || (length === 5 && words[5] === 0xffff)))
    return `::${length === 5 ? 'ffff:' : ''}${writeIPv4(bits)}`;
  let text = '';
  for (let i = 0; i < 8; i++) {
    if (i === base) {
      text += '::';
      i += length - 1;
    } else {
      if (i > 0 && i !== base + length) text += ':';
      text += numberText(words[i] as number, 16);
    }
  }
  return text;
}

interface Detail {
  address?: string;
  port?: number;
  family?: number;
  flowlabel?: number;
}

export class AddressHandle {
  readonly bits: bigint;
  readonly text: string;
  readonly family: Family;
  readonly #port: number;
  readonly #flowlabel: number;

  constructor(address: string, port: number, family: Family, flowlabel: number) {
    const ipv6 = family === AF_INET6;
    // A C string for libuv; the zone of an IPv6 address is not kept, and before one 39 characters are read.
    const parts = split(split(address, '\0')[0] as string, ipv6 ? '%' : '\0') as [string];
    const text = parts.length > 1 ? slice(parts[0], 0, 39) : parts[0];
    const bits = ipv6 ? readIPv6(text) : readIPv4(text);
    if (bits === undefined) throw invalidAddress();
    this.bits = ipv6 ? bits : MAPPED | bits;
    this.text = ipv6 ? writeIPv6(bits) : text;
    this.family = family;
    this.#port = port;
    this.#flowlabel = ipv6 ? flowlabel >>> 0 : 0;
  }

  detail(into: Detail): Detail {
    into.address = this.text;
    into.port = this.#port;
    into.family = this.family;
    into.flowlabel = this.#flowlabel;
    return into;
  }

  flowlabel(): number {
    return this.#flowlabel;
  }
}

/** `undefined`: an IPv4 address and an IPv6 one that maps none have no order. */
function compare(a: AddressHandle, b: AddressHandle): number | undefined {
  if (a.family !== b.family && a.bits >> 32n !== b.bits >> 32n) return undefined;
  return a.bits < b.bits ? -1 : a.bits > b.bits ? 1 : 0;
}

interface Rule {
  readonly text: string;
  has(address: AddressHandle): boolean;
}

const familyName = (address: AddressHandle): string =>
  address.family === AF_INET ? 'IPv4' : 'IPv6';

export class BlockListHandle {
  /** The newest first, as `getRules` gives them. */
  readonly #rules: Rule[] = [];

  addAddress(address: AddressHandle): void {
    unshift(this.#rules, {
      text: `Address: ${familyName(address)} ${address.text}`,
      has: ({ bits }: AddressHandle) => bits === address.bits,
    });
  }

  /** `false`: `start` is after `end`. */
  addRange(start: AddressHandle, end: AddressHandle): boolean {
    if (compare(start, end) === 1) return false;
    unshift(this.#rules, {
      text: `Range: ${familyName(start)} ${start.text}-${end.text}`,
      has(address: AddressHandle) {
        const low = compare(address, start);
        const high = compare(address, end);
        return (low === 0 || low === 1) && (high === 0 || high === -1);
      },
    });
    return true;
  }

  addSubnet(network: AddressHandle, prefix: number): void {
    const rest = toBigInt((network.family === AF_INET ? 32 : 128) - prefix);
    unshift(this.#rules, {
      text: `Subnet: ${familyName(network)} ${network.text}/${prefix}`,
      has: ({ bits }: AddressHandle) => bits >> rest === network.bits >> rest,
    });
  }

  check(address: AddressHandle): boolean {
    for (let i = 0; i < this.#rules.length; i++)
      if ((this.#rules[i] as Rule).has(address)) return true;
    return false;
  }

  getRules(): string[] {
    const rules: string[] = [];
    for (let i = 0; i < this.#rules.length; i++) push(rules, (this.#rules[i] as Rule).text);
    return rules;
  }
}
