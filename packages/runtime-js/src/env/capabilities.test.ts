import { realmRecord } from '@riftydev/io';
import { expect, it, vi } from 'vitest';
import { detectCapabilities } from './capabilities.ts';

it("reads `navigator` in a program's realm, where the browser's getter takes the global alone (ADR-0675)", () => {
  const realm = globalThis;
  class WorkerGlobalScope {
    get navigator() {
      if (this !== (realm as unknown)) throw new TypeError('Illegal invocation');
      return { serviceWorker: {} };
    }
  }
  const { get } = Object.getOwnPropertyDescriptor(WorkerGlobalScope.prototype, 'navigator') ?? {};
  vi.stubGlobal('navigator', undefined);
  Object.defineProperty(realm, 'navigator', { get, configurable: true });
  realmRecord.browserGlobals = Object.create(realm, { Worker: { value: class {} } });
  try {
    expect(detectCapabilities().capabilities).toMatchObject({ worker: true, serviceWorker: true });
  } finally {
    Reflect.deleteProperty(realmRecord, 'browserGlobals');
    vi.unstubAllGlobals();
  }
});
