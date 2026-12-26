import { createHook } from 'node:async_hooks';
import { setTimeout as hostTimeout } from 'node:timers';
import { closureHashOf, computeIntegrity } from '@riftydev/npm-client';
import { installHostAsyncKeepalive } from '@riftydev/runtime-js';
import { installProcessGlobals, riftyProcess } from '@riftydev/runtime-js/builtins/process';
import { activeRefs } from '@riftydev/runtime-js/internal';
import { OpfsVfs } from '@riftydev/vfs';
import { MemoryFsSync, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { sha256Identity } from '../glue/dep-snapshot.ts';
import { runNoCoiProjectCommand } from './no-coi-project-command.ts';

// rifty's own reads and hashes share the no-COI realm with the program. None is the program's
// pending work: Stop would take the realm for live and replace the Worker (#1589).

const own = [Blob.prototype, SubtleCrypto.prototype].map(
  (prototype) => [prototype, Object.getOwnPropertyDescriptors(prototype)] as const,
);
beforeAll(async () => {
  await disk.init(root as unknown as FileSystemDirectoryHandle);
  vi.stubGlobal('process', riftyProcess);
  installProcessGlobals();
  installHostAsyncKeepalive({ Blob, SubtleCrypto, ReadableStream });
});
afterAll(() => {
  for (const [prototype, descriptors] of own) Object.defineProperties(prototype, descriptors);
  vi.unstubAllGlobals();
  resetSyncMirror();
});

const bytes = new Uint8Array(8 << 20);
/** The browser's directory handle: one file. */
const disk = new OpfsVfs();
const root = { getFileHandle: async () => ({ getFile: async () => new File([bytes], 'big') }) };

/** The most refs held from the call to its end. */
async function held(work: () => Promise<unknown>): Promise<number> {
  let most = 0;
  const sample = () => {
    most = Math.max(most, activeRefs());
  };
  const observer = createHook({ init: sample, before: sample, after: sample });
  observer.enable();
  try {
    await work();
  } finally {
    observer.disable();
  }
  return most;
}

it("a program's own hash and Blob read hold its loop", async () => {
  expect(await held(() => crypto.subtle.digest('SHA-256', bytes))).toBe(1);
  expect(await held(() => new Blob([bytes]).arrayBuffer())).toBe(1);
});

it.each([
  ['a file read from the disk', () => disk.readFile('/big')],
  ['a tarball checked', () => computeIntegrity(bytes)],
  ['a lockfile hashed', () => closureHashOf({ packages: {} } as never)],
  ['a snapshot hashed', () => sha256Identity(bytes)],
])('%s by rifty holds none', async (_name, work) => {
  expect(await held(work)).toBe(0);
});

it('Stop beside a hash of rifty keeps the Worker', async () => {
  const fs = new MemoryFsSync();
  fs.loadFixture({ '/app/run.cjs': "console.log('up');setInterval(() => {}, 1000)" });
  setSyncMirror(fs);
  const stop = new AbortController();
  let ended = false;
  let hashes: Promise<void> | undefined;
  // On the thread pool, 10 ms each: one is always pending.
  const hashOn = async () => {
    while (!ended) await computeIntegrity(bytes);
  };
  const result = await runNoCoiProjectCommand(
    { project: { root: '/app' }, cwd: '/app', command: 'node run.cjs', env: {} },
    stop.signal,
    {
      fs,
      flush: async () => 'memory',
      effects: () => 'no',
      onOutput() {
        hashes ??= hashOn();
        hostTimeout(() => stop.abort(), 0);
      },
    },
  );
  ended = true;
  await hashes;
  expect(result).toMatchObject({ status: 'cancelled', exitCode: 130 });
  expect(result.requiresTermination).toBeUndefined();
});
