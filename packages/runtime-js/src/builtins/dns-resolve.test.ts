/**
 * Rifty ceiling, not parity: no DNS server can be asked from a page. The refusal comes where Node's
 * DNS errors come, so a program that asks whether it is online (browser-sync) hears "no".
 */
import { describe, expect, it } from 'vitest';
import { ensureRuntimeJsBuiltinsRegistered, loadBuiltin } from './index.ts';

ensureRuntimeJsBuiltinsRegistered();
type Answer = (...args: unknown[]) => void;
type Resolvers = Record<string, (...args: unknown[]) => unknown>;
const dns = loadBuiltin('node:dns') as Resolvers & { promises: Resolvers };
const NAMES = Object.keys(dns).filter((name) => name.startsWith('resolve'));

/** Node's `resolve` asks one of the others: by default for an address. */
const asked = (name: string) => `dns.${name === 'resolve' ? 'resolve4' : name}('example.com')`;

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
        feature: asked(name),
      });
    }
  });

  it('takes a record type and options before the callback', async () => {
    for (const [name, second, query] of [
      ['resolve', 'MX', 'resolveMx'],
      ['resolve4', { ttl: true }, 'resolve4'],
    ] as const) {
      const error = await new Promise((answer) => dns[name]?.('example.com', second, answer));
      expect(error).toMatchObject({ feature: asked(query) });
    }
  });

  it('rejects the promise with it', async () => {
    for (const name of NAMES)
      await expect(dns.promises[name]?.('example.com')).rejects.toMatchObject({
        name: 'NotImplementedError',
        feature: asked(name),
      });
  });

  it("answers `localhost` for the machine's server, not for one the program names", async () => {
    const { Resolver } = dns.promises as unknown as {
      Resolver: new () => Resolvers & { setServers(to: string[]): void };
    };
    const own = new Resolver();
    expect(await own.resolve4?.('localhost')).toEqual(['127.0.0.1']);
    own.setServers(['1.1.1.1']);
    await expect(own.resolve4?.('localhost')).rejects.toMatchObject({
      feature: "dns.resolve4('localhost')",
    });
  });
});
