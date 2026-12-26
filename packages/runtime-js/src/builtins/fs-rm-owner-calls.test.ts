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
/** Each async form of a recursive remove of `p`. */
const ASYNC: Record<string, (p: string) => Promise<unknown>> = {
  'rm recursive force': (p) => cb((d) => fs.rm(p, { recursive: true, force: true }, d)),
  'rm recursive': (p) => cb((d) => fs.rm(p, { recursive: true }, d)),
  'promises.rm recursive': (p) => fs.promises.rm(p, { recursive: true }),
  'rmdir recursive': (p) => cb((d) => fs.rmdir(p, { recursive: true }, d)),
  'promises.rmdir recursive': (p) => fs.promises.rmdir(p, { recursive: true }),
};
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

/** The owner's real handlers over `owner`; the method of every call the guest makes, in `log`. */
function serve(owner: MemoryFsSync, log: string[]): void {
  const handlers = new Map<string, (p: unknown) => unknown>();
  installRuntimeJsFsHandlers(
    { register: (m: string, h: (p: unknown) => unknown) => handlers.set(m, h) } as never,
    () => owner,
  );
  installTestSyncRpcFs((method, payload) => {
    log.push(method);
    return (handlers.get(method) as (p: unknown) => unknown)(payload);
  });
}

/** The owner calls one remove of a tree of `files` files made. */
async function ownerCalls(form: () => Promise<unknown>, files: number): Promise<string> {
  const owner = new MemoryFsSync();
  for (let i = 0; i < files; i++) {
    owner.mkdirSync(`/t/k${i % 10}`, { recursive: true });
    owner.writeFileSync(`/t/k${i % 10}/f${i}`, new Uint8Array([1]));
  }
  owner.writeFileSync('/keep', new Uint8Array([2]));
  const log: string[] = [];
  serve(owner, log);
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

/** One `fs.rm`, after an `lstat` of what it removes (a missing name: no remove); `rmdir` first
 * `lstat`s/`stat`s it (Node's own step), `rmSync` with `force` skips Node's. */
const CONSTANT: Record<string, string> = {
  'rmSync recursive force': 'fs.lstat,fs.rm',
  'rmSync recursive': 'fs.lstat,fs.lstat,fs.rm',
  'rm recursive force': 'fs.lstat,fs.rm',
  'rm recursive': 'fs.lstat,fs.rm',
  'promises.rm recursive force': 'fs.lstat,fs.rm',
  'promises.rm recursive': 'fs.lstat,fs.rm',
  'rmdir recursive': 'fs.lstat,fs.lstat,fs.rm',
  'promises.rmdir recursive': 'fs.stat,fs.lstat,fs.rm',
  'rmdirSync recursive': 'fs.lstat,fs.lstat,fs.rm',
};

/**
 * What the walk meets first: a missing name, one under a file, the root spelled with a final `.`/`..`
 * (`/.`, `/./`, `/..`). The program's error, how many removes reached the owner (one there runs the
 * host's mutation guards: the SDK's applied effects, the Workbench package FIFO) and what is left —
 * main's (`c61a3385e7`, Node's `rimraf` step by step). The root `.`: Node's `rmdir(2)` `EINVAL`.
 */
it("a missing operand, one under a file, the root with a final `.`/`..`: main's result and removes", async () => {
  const rows: string[] = [];
  for (const operand of ['/missing', '/f/x', '/.', '/./', '/..'])
    for (const [name, form] of Object.entries(ASYNC)) {
      const owner = new MemoryFsSync();
      owner.mkdirSync('/t/d', { recursive: true });
      owner.writeFileSync('/t/d/g', new Uint8Array([1]));
      owner.writeFileSync('/f', new Uint8Array([2]));
      const log: string[] = [];
      serve(owner, log);
      const error = await form(operand).then(
        () => 'ok',
        (e: NodeJS.ErrnoException) => `${e.code}|${e.syscall}|${e.path}`,
      );
      const removes = log.filter((m) => m === 'fs.rm' || m === 'fs.unlink' || m === 'fs.rmdir');
      const left = owner.readdirSync('/').map((d) => d.name);
      rows.push(`${name} ${operand} => ${error} removes=${removes.length} left=${left.join(',')}`);
      resetSyncMirror();
    }
  expect(rows).toEqual([
    'rm recursive force /missing => ok removes=0 left=f,t',
    'rm recursive /missing => ENOENT|lstat|/missing removes=0 left=f,t',
    'promises.rm recursive /missing => ENOENT|lstat|/missing removes=0 left=f,t',
    'rmdir recursive /missing => ENOENT|lstat|/missing removes=0 left=f,t',
    'promises.rmdir recursive /missing => ENOENT|stat|/missing removes=0 left=f,t',
    'rm recursive force /f/x => ENOTDIR|lstat|/f/x removes=0 left=f,t',
    'rm recursive /f/x => ENOTDIR|lstat|/f/x removes=0 left=f,t',
    'promises.rm recursive /f/x => ENOTDIR|lstat|/f/x removes=0 left=f,t',
    'rmdir recursive /f/x => ENOTDIR|lstat|/f/x removes=0 left=f,t',
    'promises.rmdir recursive /f/x => ENOTDIR|stat|/f/x removes=0 left=f,t',
    'rm recursive force /. => EINVAL|rmdir|/. removes=0 left=f,t',
    'rm recursive /. => EINVAL|rmdir|/. removes=0 left=f,t',
    'promises.rm recursive /. => EINVAL|rmdir|/. removes=0 left=f,t',
    'rmdir recursive /. => EINVAL|rmdir|/. removes=0 left=f,t',
    'promises.rmdir recursive /. => EINVAL|rmdir|/. removes=0 left=f,t',
    'rm recursive force /./ => EINVAL|rmdir|/./ removes=0 left=f,t',
    'rm recursive /./ => EINVAL|rmdir|/./ removes=0 left=f,t',
    'promises.rm recursive /./ => EINVAL|rmdir|/./ removes=0 left=f,t',
    'rmdir recursive /./ => EINVAL|rmdir|/./ removes=0 left=f,t',
    'promises.rmdir recursive /./ => EINVAL|rmdir|/./ removes=0 left=f,t',
    'rm recursive force /.. => ENOTEMPTY|rmdir|/.. removes=6 left=',
    'rm recursive /.. => ENOTEMPTY|rmdir|/.. removes=6 left=',
    'promises.rm recursive /.. => ENOTEMPTY|rmdir|/.. removes=6 left=',
    'rmdir recursive /.. => ENOTEMPTY|rmdir|/.. removes=6 left=',
    'promises.rmdir recursive /.. => ENOTEMPTY|rmdir|/.. removes=6 left=',
  ]);
});
