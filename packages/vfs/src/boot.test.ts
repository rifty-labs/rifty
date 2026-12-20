import { afterEach, describe, expect, it } from 'vitest';
import { initializeBackend } from './boot.ts';
import { opfsStorage } from './opfs-storage.ts';
import type { VfsStorageOptions } from './storage-options.ts';
import { MemoryFsSync, asyncVfs, resetSyncMirror, syncMirror, syncStore } from './sync-mirror.ts';

/**
 * The vfs boot with and without OPFS storage handed in, each storage request. Node is a realm
 * without the sync OPFS backend: handed in, OPFS is unavailable here; left out, it is not in this
 * sandbox. The two refuse with different texts.
 */
const NO_OPFS = "OPFS storage is not in this sandbox: add the 'opfs' capability";
const UNAVAILABLE = 'OPFS is unavailable in this realm';
const REQUESTS: Record<string, VfsStorageOptions | undefined> = {
  'no options': undefined,
  omitted: {},
  preferred: { persistence: 'preferred' },
  required: { persistence: 'required' },
  'required, namespaced': { persistence: 'required', namespace: 'sdk-A' },
  ephemeral: { persistence: 'ephemeral' },
};

/** The backend it installed, or its refusal; the mirror left unchanged on refusal. */
async function boot(opfs: typeof opfsStorage | undefined, request: VfsStorageOptions | undefined) {
  resetSyncMirror();
  const before = syncStore();
  try {
    const result = await initializeBackend(opfs, request);
    const store = syncStore();
    syncMirror().writeFileSync('/probe.txt', new TextEncoder().encode('x'));
    return {
      result,
      store: store === before ? 'unchanged' : store.constructor.name,
      paired: (await asyncVfs()?.readFile('/probe.txt')) !== undefined,
    };
  } catch (error) {
    const failure = error as Error & { code?: string };
    return {
      error: { name: failure.name, code: failure.code, message: failure.message },
      store: syncStore() === before ? 'unchanged' : 'replaced',
    };
  }
}

const memory = { result: { backend: 'memory' }, store: MemoryFsSync.name, paired: true };
/** Left out with nothing requested: memory that says why; `ephemeral` asked for memory. */
const memoryLeftOut = { ...memory, result: { backend: 'memory', reason: NO_OPFS } };
const refused = (message: string) => ({
  error: { name: 'StorageCapabilityError', code: 'ERR_STORAGE_CAPABILITY', message },
  store: 'unchanged',
});

describe('initializeBackend: OPFS storage handed in or left out', () => {
  afterEach(() => resetSyncMirror());

  it.each(Object.keys(REQUESTS))('left out, %s', async (name) => {
    const expected =
      name === 'ephemeral'
        ? memory
        : name === 'no options'
          ? memoryLeftOut
          : // Omitted and preferred refuse too: the realm's starter falls back to memory and reports
            // this text (`bootRuntimeWorker`); required does not fall back.
            refused(NO_OPFS);
    expect(await boot(undefined, REQUESTS[name])).toEqual(expected);
  });

  it.each(Object.keys(REQUESTS))('handed in, this realm cannot host it, %s', async (name) => {
    const expected = name === 'no options' || name === 'ephemeral' ? memory : refused(UNAVAILABLE);
    expect(await boot(opfsStorage, REQUESTS[name])).toEqual(expected);
  });

  it('validates the request before choosing', async () => {
    await expect(
      initializeBackend(undefined, { persistence: 'durable' } as unknown as VfsStorageOptions),
    ).rejects.toThrow(
      new TypeError('storage.persistence must be required, preferred or ephemeral'),
    );
  });
});
