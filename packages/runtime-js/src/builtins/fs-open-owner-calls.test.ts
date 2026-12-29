/**
 * What an open for writing costs a guest in exchanges with its owner: the real sync-RPC client and the
 * owner's real handlers over a `MemoryFsSync`. A plain path, whatever is there: one `fs.openForWrite`. Measured
 * cause (npm 11.21.3, cold `npm install express`, 2026-12-29): each made file was `fs.stat`,
 * `fs.writeChunk`, `fs.open`, with `x` two `fs.lstat` before them.
 */
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { installRuntimeJsFsHandlers } from '../ipc/fs-handlers.ts';
import { installTestSyncRpcFs } from '../ipc/sync-rpc-fs-test-api.ts';
import { resetSyncMirror } from './fs-sync-mirror.ts';
import fs from './fs.ts';

const log: string[] = [];
beforeEach(() => {
  const owner = new MemoryFsSync();
  const handlers = new Map<string, (p: unknown) => unknown>();
  installRuntimeJsFsHandlers(
    { register: (m: string, h: (p: unknown) => unknown) => handlers.set(m, h) } as never,
    () => owner,
  );
  owner.mkdirSync('/p/d', { recursive: true });
  owner.writeFileSync('/p/f', new Uint8Array([1, 2, 3]));
  owner.symlinkSync('f', '/p/lf');
  owner.symlinkSync('d', '/p/ld');
  installTestSyncRpcFs((method, payload) => {
    log.push(method);
    return (handlers.get(method) as (p: unknown) => unknown)(payload);
  });
  log.length = 0;
});
afterEach(() => resetSyncMirror());

const stream = (path: string, flags: string) =>
  new Promise<void>((done) => {
    const s = fs.createWriteStream(path, { flags });
    s.on('error', () => {});
    s.on('close', () => done());
    s.end();
  });
/** Each way a program opens a file; the file it leaves is closed, which is no exchange. */
const OPENS: Record<string, (path: string, flags: string) => Promise<void>> = {
  openSync: async (path, flags) => fs.closeSync(fs.openSync(path, flags)),
  open: (path, flags) =>
    new Promise((done, fail) =>
      fs.open(path, flags, (e: Error | null, fd?: number) =>
        e ? fail(e) : done(fs.closeSync(fd as number)),
      ),
    ),
  'promises.open': async (path, flags) => (await fs.promises.open(path, flags)).close(),
  createWriteStream: stream,
};

/** `path flags` → the exchanges of that open. */
async function calls(open: (path: string, flags: string) => Promise<void>, rows: string[]) {
  const seen: Record<string, string> = {};
  for (const row of rows) {
    const [path, flags] = row.split(' ') as [string, string];
    log.length = 0;
    await open(path, flags).catch(() => {});
    seen[row] = log.join(',');
  }
  return seen;
}

it('a plain path: one exchange, whether the file is made, emptied or taken', async () => {
  const rows = ['w', 'w+', 'a', 'a+', 'wx', 'wx+', 'ax', 'ax+'].map((f, i) => `/p/new${i} ${f}`);
  rows.push(...['w', 'w+', 'a', 'a+', 'r+'].map((f) => `/p/f ${f}`));
  for (const [name, open] of Object.entries(OPENS)) {
    expect([name, await calls(open, rows)]).toEqual([
      name,
      Object.fromEntries(rows.map((row) => [row, 'fs.openForWrite'])),
    ]);
    for (let i = 0; i < 8; i++) fs.rmSync(`/p/new${i}`);
  }
});

it('a path with no link: one exchange whatever the answer, so nothing comes between', async () => {
  const flags = ['r+', 'w', 'w+', 'wx', 'wx+', 'a', 'a+', 'ax', 'ax+'];
  const rows = ['/p/f', '/p/d', '/p/none/x', '/p/f/x'].flatMap((p) =>
    flags.map((f) => `${p} ${f}`),
  );
  rows.push('/p/none r+', '/p/lf wx', '/p/lf ax+');
  for (const [name, open] of Object.entries(OPENS))
    expect([name, await calls(open, rows)]).toEqual([
      name,
      Object.fromEntries(rows.map((row) => [row, 'fs.openForWrite'])),
    ]);
});

it('every set of flags on a path with no link: the owner answers, never the separate calls', async () => {
  const C = fs.constants;
  const bits = [C.O_CREAT, C.O_EXCL, C.O_TRUNC, C.O_APPEND, C.O_NOFOLLOW];
  const others: string[] = [];
  for (const access of [C.O_WRONLY, C.O_RDWR])
    for (let set = 0; set < 32; set++)
      for (const path of ['/p/f', '/p/d', '/p/new', '/p/none/x', '/p/f/x', '/p/a..b']) {
        const flags = bits.reduce<number>(
          (all, bit, i) => (set & (1 << i) ? all | bit : all),
          access,
        );
        fs.rmSync('/p/new', { force: true });
        fs.rmSync('/p/a..b', { force: true });
        log.length = 0;
        try {
          fs.closeSync(fs.openSync(path, flags));
        } catch {}
        if (log.join() !== 'fs.openForWrite') others.push(`${path} ${flags}: ${log.join()}`);
      }
  expect(others).toEqual([]);
});

it('a link: that exchange, then the separate calls', async () => {
  const rows = {
    '/p/lf r+':
      'fs.openForWrite,fs.stat,fs.stat,fs.readlink,fs.stat,fs.open,fs.open,fs.readlink,fs.open',
    '/p/ld/n w':
      'fs.openForWrite,fs.stat,fs.stat,fs.readlink,fs.stat,fs.writeChunk,fs.writeChunk,fs.readlink,fs.writeChunk,fs.open,fs.open,fs.readlink,fs.open',
  };
  expect(await calls(OPENS.openSync as (typeof OPENS)[string], Object.keys(rows))).toEqual(rows);
});

it('names the owner is not asked about in one: a slashed one, `.`, `..`', async () => {
  const seen = await calls(OPENS.openSync as (typeof OPENS)[string], [
    '/p/f/ r+',
    '/p/f/. r+',
    '/p/d/../f r+',
  ]);
  for (const list of Object.values(seen)) expect(list).toMatch(/^fs\.(stat|lstat)/);
});

it('a package of 100 files unpacked as npm does it (`wx`, one write, close): 200 exchanges, not 600', () => {
  log.length = 0;
  for (let i = 0; i < 100; i++) {
    const fd = fs.openSync(`/p/d/f${i}`, 'wx', 0o644);
    fs.writeSync(fd, 'body');
    fs.closeSync(fd);
  }
  const count = (method: string) => log.filter((m) => m === method).length;
  expect([log.length, count('fs.openForWrite'), count('fs.fdWrite')]).toEqual([200, 100, 100]);
});

// `@pnpm/wasm` 12.31.0 brings its own WASI over `node:fs` (`@tybys/wasm-util` 0.11.3): what its `path_open`
// (`O_CREAT|O_EXCL`), one `fd_write` and `fd_close` call for each file.
it('a file made by the WASI pnpm 12 ships: 5 exchanges, not 9', () => {
  const { O_CREAT, O_EXCL, O_WRONLY } = fs.constants;
  log.length = 0;
  expect(() => fs.readlinkSync('/p/d/n')).toThrow(expect.objectContaining({ code: 'ENOENT' }));
  const fd = fs.openSync('/p/d/n', O_WRONLY | O_CREAT | O_EXCL, 0o666);
  expect(fs.fstatSync(fd, { bigint: true }).isFile()).toBe(true);
  expect(fs.fstatSync(fd, { bigint: true }).size).toBe(0n);
  fs.writeSync(fd, 'body');
  fs.closeSync(fd);
  expect(log.join()).toBe('fs.readlink,fs.openForWrite,fs.fd,fs.fd,fs.fdWrite');
});
