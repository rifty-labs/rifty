/**
 * Rifty ceiling, not parity: no DNS server can be asked from a page. The refusal comes where Node's
 * DNS errors come, so a program that asks whether it is online (browser-sync, is-online) hears "no".
 */
import { describe, expect, it } from 'vitest';
import { ensureRuntimeJsBuiltinsRegistered, loadBuiltin } from './index.ts';

ensureRuntimeJsBuiltinsRegistered();
type Answer = (...args: unknown[]) => void;
type Resolvers = Record<string, (...args: unknown[]) => unknown>;
const dns = loadBuiltin('node:dns') as Resolvers & { promises: Resolvers };
const NAMES = Object.keys(dns).filter((name) => name.startsWith('resolve'));

describe('dns.resolve* with no server to ask', () => {
  it('gives the callback a NotImplementedError by name, after the call', async () => {
    expect(NAMES).toHaveLength(14);
    for (const name of NAMES) {
      let returned = false;
      const heard = new Promise<unknown[]>((resolve) => {
        const answer: Answer = (...args) => resolve([returned, ...args]);
        (dns[name] as Answer)('example.com', answer);
        returned = true;
      });
      const [late, error, ...rest] = await heard;
      expect([late, rest]).toEqual([true, []]);
      expect(error).toMatchObject({
        name: 'NotImplementedError',
        feature: `dns.${name}('example.com')`,
      });
    }
  });

  it('takes a record type and options before the callback', async () => {
    for (const [name, second] of [
      ['resolve', 'MX'],
      ['resolve4', { ttl: true }],
    ] as const) {
      const error = await new Promise((answer) => dns[name]?.('example.com', second, answer));
      expect(error).toMatchObject({ feature: `dns.${name}('example.com')` });
    }
  });

  it('rejects the promise with it', async () => {
    for (const name of NAMES)
      await expect(dns.promises[name]?.('example.com')).rejects.toMatchObject({
        name: 'NotImplementedError',
        feature: `dns.${name}('example.com')`,
      });
  });
});
