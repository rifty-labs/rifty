/**
 * A recursive remove costs the owner a constant number of calls, not one per entry: every form, a tree of
 * N files (N = 1, 10, 100, in up to 10 directories), through the real sync-RPC client and the owner's real
 * handlers over a `MemoryFsSync`. Measured cause (npm ci, persisted, 2026-12-26): 67 `fs.rm` calls by the
 * guest made 2 498 owner calls (1 565 `fs.lstat`, 810 `fs.rm`, 123 `fs.readdir`) — the async forms walked.
 */
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import { installRuntimeJsFsHandlers } from '../ipc/fs-handlers.ts';
import { installTestSyncRpcFs } from '../ipc/sync-rpc-fs-test-api.ts';
import { resetSyncMirror } from './fs-sync-mirror.ts';
import fs from './fs.ts';

const cb = (run: (done: (e: unknown) => void) => void) =>
  new Promise<void>((resolve, reject) => run((e) => (e ? reject(e) : resolve())));
const FORMS: Record<string, () => Promise<unknown>> = {
  'rmSync recursive force': async () => fs.rmSync('/t', { recursive: true, force: true }),
  'rmSync recursive': async () => fs.rmSync('/t', { recursive: true }),
  'rm recursive force': () => cb((d) => fs.rm('/t', { recursive: true, force: true }, d)),
  'rm recursive': () => cb((d) => fs.rm('/t', { recursive: true }, d)),
  'promises.rm recursive force': () => fs.promises.rm('/t', { recursive: true, force: true }),
  'promises.rm recursive': () => fs.promises.rm('/t', { recursive: true }),
  'rmdir recursive': () => cb((d) => fs.rmdir('/t', { recursive: true }, d)),
  'promises.rmdir recursive': () => fs.promises.rmdir('/t', { recursive: true }),
  'rmdirSync recursive': async () => fs.rmdirSync('/t', { recursive: true }),
};

afterEach(() => resetSyncMirror());

/** The owner calls one remove of a tree of `files` files made. */
async function ownerCalls(form: () => Promise<unknown>, files: number): Promise<string> {
  const owner = new MemoryFsSync();
  for (let i = 0; i < files; i++) {
    owner.mkdirSync(`/t/k${i % 10}`, { recursive: true });
    owner.writeFileSync(`/t/k${i % 10}/f${i}`, new Uint8Array([1]));
  }
  owner.writeFileSync('/keep', new Uint8Array([2]));
  const handlers = new Map<string, (p: unknown) => unknown>();
  installRuntimeJsFsHandlers(
    { register: (m: string, h: (p: unknown) => unknown) => handlers.set(m, h) } as never,
    () => owner,
  );
  const log: string[] = [];
  installTestSyncRpcFs((method, payload) => {
    log.push(method);
    return (handlers.get(method) as (p: unknown) => unknown)(payload);
  });
  await form();
  const calls = log.join(',');
  expect([fs.existsSync('/t'), owner.existsSync('/t'), owner.existsSync('/keep')]).toEqual([
    false,
    false,
    true,
  ]);
  return calls;
}

it('removing a tree of N entries: the same owner calls for every N', async () => {
  const rows: string[] = [];
  for (const [name, form] of Object.entries(FORMS)) {
    const calls: string[] = [];
    for (const n of [1, 10, 100]) calls.push(await ownerCalls(form, n));
    rows.push(`${name}: ${calls.join(' | ')}`);
  }
  expect(rows).toEqual(
    Object.entries(CONSTANT).map(
      ([name, calls]) => `${name}: ${[calls, calls, calls].join(' | ')}`,
    ),
  );
});

/** One `fs.rm`; `rmSync` and `rmdir` first `lstat`/`stat` what they remove (Node's own steps). */
const CONSTANT: Record<string, string> = {
  'rmSync recursive force': 'fs.lstat,fs.rm',
  'rmSync recursive': 'fs.lstat,fs.lstat,fs.rm',
  'rm recursive force': 'fs.rm',
  'rm recursive': 'fs.rm',
  'promises.rm recursive force': 'fs.rm',
  'promises.rm recursive': 'fs.rm',
  'rmdir recursive': 'fs.lstat,fs.rm',
  'promises.rmdir recursive': 'fs.stat,fs.rm',
  'rmdirSync recursive': 'fs.lstat,fs.lstat,fs.rm',
};
