// A realm's web streams (ADR-0613, ADR-0621 amendment 2026-12-26): the group's or its absence's,
// whichever the list names, in either order; a list naming neither takes Node's fetch's (base's
// default) and refuses by name without it; Node's fetch with the absence refuses by name at
// install. Each test: a fresh registry (modules reset).
import { afterEach, describe, expect, it, vi } from 'vitest';

async function realm() {
  vi.resetModules();
  const io = await import('@riftydev/io');
  const { webStreamsBuiltins } = await import('./web-streams.ts');
  const { nodeFetch } = await import('../fetch/install.ts');
  const { installFetchGlobals } = await import('../fetch-globals.ts');
  return { io, webStreamsBuiltins, nodeFetch, installFetchGlobals };
}

afterEach(() => vi.unstubAllGlobals());

describe('web streams in a realm', () => {
  it("a list naming neither, with fetch's absence: the realm part refuses by name at install, before the part or any stream global changes", async () => {
    const { io, installFetchGlobals } = await realm();
    // The browser realm's branch; its globals stay the host's.
    vi.stubGlobal('WorkerGlobalScope', class {});
    const host = globalThis.ReadableStream;
    const { fetch, Response } = globalThis;
    expect(() => installFetchGlobals(io.fetchAbsent)).toThrow(
      new TypeError(
        "This realm's builtin list names neither webStreamsBuiltins (@riftydev/runtime-js/internal/builtins/web-streams) nor webStreamsAbsent (@riftydev/io): capability 'web-streams'",
      ),
    );
    expect(globalThis.ReadableStream).toBe(host);
    // `fetchAbsent` did not run: no stand-in fetch globals.
    expect([globalThis.fetch, globalThis.Response]).toEqual([fetch, Response]);
  });

  it("with its absence, Node's fetch refuses by name: no fetch over stand-ins", async () => {
    const { io, nodeFetch } = await realm();
    io.registerBuiltins([io.webStreamsAbsent]);
    expect(io.webStreams?.absent).toBe(true);
    const target = { fetch: globalThis.fetch };
    expect(() => nodeFetch(target, globalThis.fetch)).toThrow(
      new TypeError(
        "Node's fetch needs Node's web streams: list webStreamsBuiltins (@riftydev/runtime-js/internal/builtins/web-streams) with nodeFetch, or fetchAbsent (@riftydev/io) for no fetch: capabilities 'web-streams', 'fetch'",
      ),
    );
    expect(Object.keys(target)).toEqual(['fetch']);
  });

  it("the group in either order with its absence: Node's", async () => {
    for (const order of ['absence first', 'group first']) {
      const { io, webStreamsBuiltins } = await realm();
      const lists = [[io.webStreamsAbsent], [webStreamsBuiltins]];
      for (const list of order === 'group first' ? lists.reverse() : lists)
        io.registerBuiltins(list);
      expect(io.webStreams?.absent, order).toBeUndefined();
      const web = io.loadBuiltin('stream/web') as Record<string, unknown>;
      expect(typeof (web.ReadableStream as { from?: unknown }).from, order).toBe('function');
      // Not a stand-in: its `prototype` reads.
      expect(typeof (web.ReadableStream as { prototype: object }).prototype, order).toBe('object');
    }
  });

  // Last: it installs Node's web streams and fetch over this file's realm.
  it("a list naming neither, with Node's fetch: Node's web streams, as base carried them", async () => {
    const { io, nodeFetch, installFetchGlobals } = await realm();
    vi.stubGlobal('WorkerGlobalScope', class {});
    installFetchGlobals(nodeFetch);
    expect(io.webStreams?.absent).toBeUndefined();
    const web = io.loadBuiltin('stream/web') as Record<string, unknown>;
    expect(globalThis.ReadableStream).toBe(web.ReadableStream);
    expect(typeof (web.ReadableStream as { prototype: object }).prototype).toBe('object');
  });
});
