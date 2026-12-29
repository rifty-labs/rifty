import { initializeBackend } from '@riftydev/vfs/internal';
import { afterEach, expect, it, vi } from 'vitest';
import { checkSandboxSupport } from './check-sandbox-support.ts';

afterEach(() => void vi.useRealTimers());

// The page's copy of the owner's refusal imports nothing: this row holds the two together.
it("refuses required persistence without opfs with the storage owner's own error", async () => {
  // It refuses before any probe: a probe's deadline would never come.
  vi.useFakeTimers();
  const owner = await initializeBackend(undefined, { persistence: 'required' }).catch(
    (error: unknown) => error as Error & { code: string },
  );
  if (!(owner instanceof Error)) throw new Error('the owner opened storage it has not');
  const { name, code, message } = owner;
  expect(code).toBe('ERR_STORAGE_CAPABILITY');
  await expect(
    checkSandboxSupport({ probeBaseUrl: '/', persistence: 'required', capabilities: [] }),
  ).rejects.toMatchObject({ name, code, message });
});
