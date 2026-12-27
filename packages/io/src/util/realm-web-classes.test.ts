// The classes rifty's own HTTP makes its requests and answers of. The capture is once per realm.
import { afterEach, expect, it, vi } from 'vitest';
import { fetchAbsent } from '../absent-builtins.ts';
import { realmRecord } from '../realm-record.ts';

const CLASSES = Symbol.for('rifty.io.realm-web-classes.v1');
const copy = async () => {
  vi.resetModules();
  return await import('./realm-web-classes.ts');
};

afterEach(() => {
  delete realmRecord[CLASSES];
  vi.unstubAllGlobals();
});

it("Node's classes, not the program's, in each copy of the module", async () => {
  const early = await copy();
  class NodeHeaders {}
  vi.stubGlobal('Headers', NodeHeaders);
  (await copy()).captureRealmWebClasses();
  vi.stubGlobal('Headers', class ProgramHeaders {});
  const late = await copy();
  late.captureRealmWebClasses();
  for (const { Headers } of [early, late]) {
    expect(Object.getPrototypeOf(new Headers())).toBe(NodeHeaders.prototype);
    expect(new NodeHeaders() instanceof Headers).toBe(true);
    expect(new globalThis.Headers() instanceof Headers).toBe(false);
  }
});

it('without the fetch capability: its stand-ins, or what the program puts in their place', async () => {
  const { Headers, Request } = await copy();
  const own = { Headers: globalThis.Headers, Request: globalThis.Request };
  for (const name of ['Request', 'Response', 'Headers', 'FormData', 'fetch'] as const)
    vi.stubGlobal(name, globalThis[name]);
  fetchAbsent(globalThis);
  expect(() => new Headers()).toThrow("add the 'fetch' capability");
  vi.stubGlobal('Headers', own.Headers);
  vi.stubGlobal('Request', own.Request);
  expect(new Headers({ a: 'b' }).get('a')).toBe('b');
  expect(new own.Request('http://localhost/') instanceof Request).toBe(true);
});
