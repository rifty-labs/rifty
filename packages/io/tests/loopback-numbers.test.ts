import { promises as dns } from 'node:dns';
import { BlockList } from 'node:net';
import { expect, it } from 'vitest';
import { isLoopbackHost } from '../src/index.ts';
import { inetAton } from '../src/util/index.ts';

/**
 * Numbers a program may write for a host (C07), against the Node that runs this test: its `dns.lookup` is
 * `getaddrinfo`, which reads an IPv4 number as glibc's `inet_aton` and leaves an IPv6 one as written. Loopback
 * (ADR-0676 §1): 127/8, the address of no machine, `::1`, `::`, their mapped spellings.
 */
const LOOPBACK = new BlockList();
LOOPBACK.addSubnet('127.0.0.0', 8);
LOOPBACK.addAddress('0.0.0.0');
LOOPBACK.addAddress('::1', 'ipv6');
LOOPBACK.addAddress('::', 'ipv6');
LOOPBACK.addSubnet('::ffff:127.0.0.0', 104, 'ipv6');
LOOPBACK.addAddress('::ffff:0.0.0.0', 'ipv6');

let seed = 0xc07;
/** mulberry32: the same hosts each run. */
const random = (n: number): number => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * n) | 0;
};
const pick = <T>(of: readonly T[]): T => of[random(of.length)] as T;

/** One part of `inet_aton`, in any of its bases and cases. */
function written(n: number): string {
  const base = random(3);
  if (base === 0) return String(n);
  if (base === 1) return `0${'0'.repeat(random(3))}${n.toString(8)}`;
  const hex = `${'0'.repeat(random(3))}${n.toString(16)}`;
  return `${pick(['0x', '0X'])}${random(2) ? hex.toUpperCase() : hex}`;
}

function ipv4(): string {
  const value = pick([
    () => 0x7f000000 + random(2 ** 24),
    () => 0x7f000000 + pick([0, 1, 0xffffff, 0xfffffe]),
    () => random(256),
    () => 0,
    () => pick([0x7e, 0x80, 0x0a, 0xc0, 0xa9, 0x01]) * 2 ** 24 + random(2 ** 24),
    () => random(2 ** 31) * 2 + random(2),
  ])();
  const count = 1 + random(4);
  const bytes = [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
  const parts = bytes.slice(0, count - 1).map(written);
  parts.push(written(bytes.slice(count - 1).reduce((sum, byte) => sum * 256 + byte, 0)));
  return parts.join('.');
}

/**
 * What `getaddrinfo` reads no number in, though near: Node v24.16.0 finds no address for any. Written down, not
 * asked: these go to the machine's resolver, which may be away or answer any name.
 */
const NO_NUMBER = [
  ...['127.0.0.1.', '127.1.', '2130706433.', '127.0.0.1..', '.127.0.0.1', '127..1', '127.0.0.1.1'],
  ...['127.0.0.256', '256.0.0.1', '127.256.1', '127.16777216', '4294967296', '0x100000000'],
  ...['127.0.0.08', '08.0.0.1', '0x', '0x.0.0.1', '127.0.0.0x', '0x7g.1', '127.1x', '0x0x7f.1'],
  ...[' 127.0.0.1', '127.0.0.1 ', '127.0.0.1\t', '127.0.0.1\n', '+127.1', '-127.1', '127.0.0.1:80'],
];

function ipv6(): string {
  const words = pick([
    () => [0, 0, 0, 0, 0, 0, 0, 1],
    () => [0, 0, 0, 0, 0, 0, 0, 0],
    () => [0, 0, 0, 0, 0, 0xffff, 0x7f00 + random(256), random(65536)],
    () => [0, 0, 0, 0, 0, 0xffff, 0, 0],
    () => [0, 0, 0, 0, 0, pick([0, 0xffff, 0xfffe]), pick([0x7f00, 0x8000, 0]), pick([0, 1, 2])],
    () => [0, 0, 0, 0, 0, 0, 0, pick([2, 0x10, 0x100])],
    () => [pick([0xfe80, 1, 0x64]), 0, 0, 0, 0, 0, 0, 1],
  ])();
  let groups = words.map((word) => {
    const hex = `${'0'.repeat(random(2))}${word.toString(16)}`.slice(-4);
    return random(2) ? hex.toUpperCase() : hex;
  });
  if (random(3) === 0) {
    const [high, low] = [words[6] as number, words[7] as number];
    groups = [...groups.slice(0, 6), `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`];
  }
  const text = groups.join(':');
  const zeros = /(?:^|:)0+(?::0+)+(?=:|$)/.exec(text);
  return zeros && random(3) ? text.replace(zeros[0], '::').replace(':::', '::') : text;
}

const FIXED = [
  '10.0.0.1',
  '192.168.1.1',
  '169.254.1.1',
  'fe80::1',
  '1.1',
  '0x1.1',
  '1',
  '127.1',
  '0',
];

it('is loopback where Node connects to loopback, and reads the address Node reads', async () => {
  const hosts = [
    ...new Set([
      ...FIXED,
      ...Array.from({ length: 2500 }, ipv4),
      ...Array.from({ length: 1500 }, ipv6),
    ]),
  ];
  const node = await Promise.all(
    hosts.map((host) =>
      dns.lookup(host, { family: host.includes(':') ? 6 : 4 }).then(
        ({ address, family }) => ({ address, loopback: LOOPBACK.check(address, `ipv${family}`) }),
        () => ({ address: undefined, loopback: false }),
      ),
    ),
  );
  const differ = hosts.flatMap((host, i) => {
    const { address, loopback } = node[i] as { address?: string; loopback: boolean };
    const read = host.includes(':') ? address : inetAton(host);
    return isLoopbackHost(host) === loopback && read === address ? [] : [[host, address, loopback]];
  });
  expect(differ).toEqual([]);
  // The set has both sides, and `getaddrinfo` read each: no resolver was asked.
  expect(node.filter(({ loopback }) => loopback).length).toBeGreaterThan(800);
  expect(node.filter(({ address, loopback }) => address && !loopback).length).toBeGreaterThan(300);
  expect(hosts.filter((_, i) => node[i]?.address === undefined)).toEqual([]);
});

// IDNA leaves a name with `%` as it is: a URL's parser would decode it.
const NO_NAME = ['%6C\uff4fcalhost', '\uff11\uff12\uff17%2E0.0.1', '%6cocalhost\u3002'];

it('is no number, nor loopback, where Node finds none', () => {
  expect(NO_NAME.filter(isLoopbackHost)).toEqual([]);
  expect(NO_NUMBER.filter((host) => inetAton(host) !== undefined || isLoopbackHost(host))).toEqual(
    [],
  );
});
