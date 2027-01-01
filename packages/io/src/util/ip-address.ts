/** `net.isIP`/`isIPv4`/`isIPv6`: Node's grammar, for `net`, `dns` and `dgram` of every host. */
import { primordials } from '../primordials/node-primordials.ts';

const exec = primordials.RegExpPrototypeExec as (regexp: RegExp, text: string) => unknown;
// Regex grammar from Node lib/internal/net.js; parity pins coercion and edge cases.
const v4Seg = '(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])';
const v4Str = `(?:${v4Seg}\\.){3}${v4Seg}`;
const IPv4Reg = new RegExp(`^${v4Str}$`);

const v6Seg = '(?:[0-9a-fA-F]{1,4})';
const IPv6Reg = new RegExp(
  `^(?:${[
    `(?:${v6Seg}:){7}(?:${v6Seg}|:)`,
    `(?:${v6Seg}:){6}(?:${v4Str}|:${v6Seg}|:)`,
    `(?:${v6Seg}:){5}(?::${v4Str}|(?::${v6Seg}){1,2}|:)`,
    `(?:${v6Seg}:){4}(?:(?::${v6Seg}){0,1}:${v4Str}|(?::${v6Seg}){1,3}|:)`,
    `(?:${v6Seg}:){3}(?:(?::${v6Seg}){0,2}:${v4Str}|(?::${v6Seg}){1,4}|:)`,
    `(?:${v6Seg}:){2}(?:(?::${v6Seg}){0,3}:${v4Str}|(?::${v6Seg}){1,5}|:)`,
    `(?:${v6Seg}:){1}(?:(?::${v6Seg}){0,4}:${v4Str}|(?::${v6Seg}){1,6}|:)`,
    `(?::(?:(?::${v6Seg}){0,5}:${v4Str}|(?::${v6Seg}){1,7}|:))`,
  ].join('|')})(?:%[0-9a-zA-Z-.:]{1,})?$`,
);

export function isIPv4(input: string): boolean {
  return exec(IPv4Reg, input) !== null;
}

export function isIPv6(input: string): boolean {
  return exec(IPv6Reg, input) !== null;
}

export function isIP(input: string): number {
  if (isIPv4(input)) return 4;
  if (isIPv6(input)) return 6;
  return 0;
}

const split = primordials.StringPrototypeSplit as (text: string, by: string) => string[];
const slice = primordials.StringPrototypeSlice as (text: string, start: number) => string;
const parseInt = primordials.NumberParseInt as (text: string, radix: number) => number;
// glibc `inet_aton_exact`, which `getaddrinfo` asks first: 1-4 parts, `0x` hex, a leading `0` octal; no dot after.
const part = '(?:0x[0-9a-f]+|0[0-7]*|[1-9][0-9]*)';
const AtonReg = new RegExp(`^${part}(?:\\.${part}){0,3}$`, 'i');
const HexReg = /^0x/i;

/** The IPv4 address `getaddrinfo` reads in `host` (`127.1`, `0x7f.1`, `2130706433`: `127.0.0.1`), if any. */
export function inetAton(host: string): string | undefined {
  if (exec(AtonReg, host) === null) return undefined;
  const parts = split(host, '.');
  const last = parts.length - 1;
  let value = 0;
  for (let i = 0; i <= last; i++) {
    const text = parts[i] as string;
    const hex = exec(HexReg, text) !== null;
    const n = parseInt(hex ? slice(text, 2) : text, hex ? 16 : text[0] === '0' ? 8 : 10);
    // The last part fills the bytes the others left.
    if (n >= (i === last ? 256 ** (4 - last) : 256)) return undefined;
    value += i === last ? n : n * 256 ** (3 - i);
  }
  return `${value >>> 24}.${(value >>> 16) & 255}.${(value >>> 8) & 255}.${value & 255}`;
}

// Before a program replaces it. Not named `URL`: the isolate guest bundles this beside its own class of that name,
// which the bundler would then rename, and a program reads the name.
const PlatformURL = globalThis.URL;

/**
 * What Node's `getaddrinfo` is asked for a host as a program wrote it: a name in ASCII (`ada::idna::to_ascii`, here
 * the URL parser's, under a label that is no number), a number of `inet_aton` as its address.
 */
export function bareHost(hostname: string): string {
  let name = hostname;
  if (/[^\0-\x7f]/.test(name) && !/[\s%/\\?#@:[\]]/.test(name)) {
    try {
      name = new PlatformURL(`http://${name}.x/`).hostname.slice(0, -2);
    } catch {}
  }
  return inetAton(name) ?? name;
}
