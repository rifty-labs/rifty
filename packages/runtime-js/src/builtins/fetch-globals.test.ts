// The composition's `fetch` part (ADR-0622): Node's (`nodeFetch`) and its absence (`fetchAbsent`)
// install the same globals, in Node's fetch installer's order; the realm part runs whichever.
import { NotImplementedError, fetchAbsent, loopbackWebSocket } from '@riftydev/io';
import { describe, expect, it } from 'vitest';
import { installFetchGlobals } from './fetch-globals.ts';
import { nodeFetch } from './fetch/install.ts';

/** The host's fetch inherited, so each own key is one the part assigned, in its order. */
const added = (part: Parameters<typeof installFetchGlobals>[0]) => {
  const target: Record<string, unknown> = Object.create({
    fetch: globalThis.fetch.bind(globalThis),
  });
  installFetchGlobals(part, target);
  return { target, keys: Object.keys(target) };
};

describe('fetch part', () => {
  // The generator's list (`GLOBALS.fetch`, `fetchGlobals`): `fetchAbsent` assigns in its order.
  it("Node's and its absence install the same globals in the same order", () => {
    const node = added(nodeFetch);
    const absent = added(fetchAbsent);
    expect(node.keys).toEqual(['Request', 'Response', 'Headers', 'FormData', 'fetch']);
    expect(absent.keys).toEqual(node.keys);
    expect(new (node.target.Headers as typeof Headers)({ a: 'b' }).get('a')).toBe('b');
    expect(() => new (absent.target.Headers as typeof Headers)()).toThrow(NotImplementedError);
  });

  it('installs once per target: a second part changes nothing', () => {
    const { target } = added(fetchAbsent);
    const standIn = target.Response;
    installFetchGlobals(nodeFetch, target);
    expect(target.Response).toBe(standIn);
  });

  it('without it a `WebSocket` to the project names what to add', () => {
    added(fetchAbsent);
    expect(() => loopbackWebSocket?.(WebSocket, ['ws://localhost:3000'], WebSocket)).toThrow(
      "Not implemented: WebSocket.loopback (Node's fetch is not in this sandbox: add the 'fetch' capability)",
    );
  });
});
