import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WASI } from 'node:wasi';
import type { OpenFile } from '@riftydev/vfs';
import {
  MemoryFsSync,
  VfsError,
  layeredFile,
  resetSyncMirror,
  setSyncMirror,
} from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import type { FdNs } from './syscalls/fd-test-fixture.ts';
import type { PathNs } from './syscalls/path-test-fixture.ts';
import { E_BADF, E_INVAL, E_OVERFLOW } from './syscalls/shared.ts';
import { Wasi, runWasi } from './wasi.ts';

// wat2wasm write-loop.wat --output=- | base64 -w0
const guest = new WebAssembly.Module(
  Buffer.from(
    'AGFzbQEAAAABIQRgCX9/f39/fn5/fwF/YAR/f39/AX9gAX8Bf2ACf38BfwJoAxZ3YXNpX3NuYXBzaG90X3ByZXZpZXcxCXBhdGhfb3BlbgAAFndhc2lfc25hcHNob3RfcHJldmlldzEIZmRfd3JpdGUAARZ3YXNpX3NuYXBzaG90X3ByZXZpZXcxCGZkX2Nsb3NlAAIDAgEDBQMBABIHEQIGbWVtb3J5AgAEc2F2ZQADCm8BbQEBf0EDQQBBBEEHQQlCxgBCAEEAQQAQAARAQX8PC0EAKAIAIQJBEEGAATYCAEEUIAA2AgBBgAFBNyAA/AsAA0AgAkEQQQFBGBABBEBBfg8LQRgoAgAgAEcEQEF9DwsgAUEBayIBDQALIAIQAgsLDQEAQQQLB291dC5iaW4=',
    'base64',
  ),
);

afterEach(() => resetSyncMirror());

function setup(fault?: 'EDQUOT' | 'EROFS' | 'EIO') {
  const store = new MemoryFsSync();
  store.loadFixture({ '/out.bin': 'abc' });
  const tally = { into: 0, out: 0, opens: 0, closes: 0 };
  // Observe both halves of the real store boundary, including opens that read the whole file.
  function count<T extends object>(inner: T): T {
    return new Proxy(inner, {
      get(target, key) {
        const member = Reflect.get(target, key, target);
        if (typeof member !== 'function') return member;
        return (...args: unknown[]) => {
          for (const arg of args) if (arg instanceof Uint8Array) tally.into += arg.length;
          const result = Reflect.apply(member, target, args);
          if (result instanceof Uint8Array) tally.out += result.length;
          if (key === 'closeSync') tally.closes++;
          if (key !== 'openFileSync') return result;
          tally.opens++;
          const file = count(result as OpenFile);
          if (!fault) return file;
          return layeredFile(file, {
            change(path) {
              throw new VfsError(fault, path);
            },
          });
        };
      },
    });
  }
  setSyncMirror(count(store));
  const wasi = new Wasi({ preopens: { '/': '/' } });
  const instance = new WebAssembly.Instance(guest, wasi.imports);
  wasi.initialize(instance);
  const view = new DataView((instance.exports.memory as WebAssembly.Memory).buffer);
  const calls = wasi.wasiImport as unknown as FdNs & PathNs & { fd_close(fd: number): number };
  function open() {
    expect(calls.path_open(3, 0, 4, 7, 0, 70n, 0n, 0, 0)).toBe(0);
    return view.getUint32(0, true);
  }
  return { store, tally, instance, view, calls, open };
}

it('a wasm write loop sends the payload once, with no file bytes read at open or write', () => {
  const { store, tally, instance } = setup();
  const dir = mkdtempSync(join(tmpdir(), 'wasi-write-'));
  try {
    const node = new WASI({ version: 'preview1', preopens: { '/': dir } });
    const oracle = new WebAssembly.Instance(guest, node.getImportObject() as WebAssembly.Imports);
    node.initialize(oracle);
    for (const side of [oracle, instance]) {
      const save = side.exports.save as (size: number, n: number) => number;
      expect(save(4096, 64)).toBe(0);
    }
    const expected = readFileSync(join(dir, 'out.bin'));
    expect(expected.length).toBe(4096 * 64);
    expect(Buffer.compare(new Uint8Array(store.readFileBytesSync('/out.bin')), expected)).toBe(0);
  } finally {
    rmSync(dir, { recursive: true });
  }
  expect(tally).toEqual({ into: 4096 * 64, out: 0, opens: 1, closes: 1 });
});

it('a bad second vector or impossible offset leaves bytes, count and cursor untouched', () => {
  const { store, calls, open, view } = setup();
  const fd = open();
  view.setUint32(16, 4, true);
  view.setUint32(20, 1, true);
  view.setUint32(24, view.byteLength, true);
  view.setUint32(28, 1, true);
  view.setUint32(32, 99, true);
  expect(calls.fd_write(fd, 16, 2, 32)).toBe(E_OVERFLOW);
  expect(calls.fd_pwrite(fd, 16, 2, 0n, 32)).toBe(E_OVERFLOW);
  expect(calls.fd_pwrite(fd, 16, 1, BigInt(Number.MAX_SAFE_INTEGER), 32)).toBe(E_INVAL);
  expect(view.getUint32(32, true)).toBe(99);
  expect(calls.fd_seek(fd, 0n, 1, 40)).toBe(0);
  expect(view.getBigUint64(40, true)).toBe(0n);
  expect(new TextDecoder().decode(store.readFileBytesSync('/out.bin'))).toBe('abc');
  expect(calls.fd_close(fd)).toBe(0);
});

it('renumber releases the displaced file and close releases the moved one exactly once', () => {
  const { calls, open, tally } = setup();
  const a = open();
  const b = open();
  expect(calls.fd_renumber(a, b)).toBe(0);
  expect(tally.closes).toBe(1);
  expect(calls.fd_close(a)).toBe(E_BADF);
  expect(calls.fd_close(b)).toBe(0);
  expect(calls.fd_close(b)).toBe(E_BADF);
  expect(tally.closes).toBe(2);
});

// wat2wasm open-exit.wat --output=- | base64 -w0
const command = new WebAssembly.Module(
  Buffer.from(
    'AGFzbQEAAAABHQRgCX9/f39/fn5/fwF/YAR/f39/AX9gAX8AYAAAAmgDFndhc2lfc25hcHNob3RfcHJldmlldzEJcGF0aF9vcGVuAAAWd2FzaV9zbmFwc2hvdF9wcmV2aWV3MQdmZF9yZWFkAAEWd2FzaV9zbmFwc2hvdF9wcmV2aWV3MQlwcm9jX2V4aXQAAgMDAgIDBQMBAAEHEwIGbWVtb3J5AgAGX3N0YXJ0AAQKUwIaAEEDQQBBCEEHQQBCAkIAQQAgABAABEAACws2AEEAEANBBBADQQAoAgBBEEEBQRgQAQRAAAtBIC0AAEEBRgRAQQcQAgtBIC0AAEECRgRAAAsLCxoCAEEICwdvdXQuYmluAEEQCwggAAAAAQAAAA==',
    'base64',
  ),
);

it.each([0, 1, 2])(
  'runWasi releases both files on return, proc_exit or trap (mode %i)',
  async (mode) => {
    const { store, tally } = setup();
    store.writeFileSync('/out.bin', Uint8Array.of(mode));
    const run = runWasi(command, { preopens: { '/': '/' } });
    if (mode === 2) await expect(run).rejects.toThrow(WebAssembly.RuntimeError);
    else expect((await run).exitCode).toBe(mode === 1 ? 7 : 0);
    expect([tally.opens, tally.closes]).toEqual([2, 2]);
  },
);

it('a retained WASI instance can close its own files after start returns, as in Node', () => {
  const { store, tally } = setup();
  store.writeFileSync('/out.bin', Uint8Array.of(0));
  const dir = mkdtempSync(join(tmpdir(), 'wasi-return-'));
  try {
    writeFileSync(join(dir, 'out.bin'), Uint8Array.of(0));
    for (const wasi of [
      new WASI({ version: 'preview1', preopens: { '/': dir } }),
      new Wasi({ preopens: { '/': '/' } }),
    ]) {
      const instance = new WebAssembly.Instance(
        command,
        wasi.getImportObject() as WebAssembly.Imports,
      );
      expect(wasi.start(instance)).toBe(0);
      const view = new DataView((instance.exports.memory as WebAssembly.Memory).buffer);
      const close = wasi.wasiImport.fd_close as (fd: number) => number;
      for (const ptr of [0, 4]) expect(close(view.getUint32(ptr, true))).toBe(0);
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
  expect(tally.closes).toBe(2);
});

it.each([
  ['EDQUOT', 19],
  ['EROFS', 69],
  ['EIO', 29],
] as const)(
  'fault %s during open with truncate and during write leaves the file and cursor intact',
  (fault, errno) => {
    const { calls, view, open, store, tally } = setup(fault);
    view.setUint32(0, 99, true);
    expect(calls.path_open(3, 0, 4, 7, 8, 70n, 0n, 0, 0)).toBe(errno);
    expect(view.getUint32(0, true)).toBe(99);
    expect(tally.closes).toBe(1);
    const fd = open();
    view.setUint32(16, 4, true);
    view.setUint32(20, 2, true);
    view.setUint32(24, 99, true);
    expect(calls.fd_write(fd, 16, 1, 24)).toBe(errno);
    expect(calls.fd_pwrite(fd, 16, 1, 1n, 24)).toBe(errno);
    expect(view.getUint32(24, true)).toBe(99);
    expect(calls.fd_seek(fd, 0n, 1, 40)).toBe(0);
    expect(view.getBigUint64(40, true)).toBe(0n);
    expect(new TextDecoder().decode(store.readFileBytesSync('/out.bin'))).toBe('abc');
    expect(calls.fd_close(fd)).toBe(0);
    expect(tally.closes).toBe(2);
  },
);

it('positional I/O only transfers requested bytes, including a short scatter read at EOF', () => {
  const { calls, open, view, tally } = setup();
  const fd = open();
  view.setUint32(16, 4, true);
  view.setUint32(20, 1, true);
  expect(calls.fd_pwrite(fd, 16, 1, 1n, 32)).toBe(0);
  view.setUint32(16, 64, true);
  view.setUint32(24, 80, true);
  view.setUint32(28, 3, true);
  view.setUint8(81, 77);
  expect(calls.fd_pread(fd, 16, 2, 1n, 32)).toBe(0);
  expect(view.getUint32(32, true)).toBe(2);
  expect([view.getUint8(64), view.getUint8(80), view.getUint8(81)]).toEqual([111, 99, 77]);
  expect(calls.fd_close(fd)).toBe(0);
  expect(tally).toEqual({ into: 1, out: 2, opens: 1, closes: 1 });
});

it('opening after a renumber preserves the moved handle, including one moved onto stdout', () => {
  const { calls, open, tally } = setup();
  const fd = open();
  expect(calls.fd_renumber(fd, fd + 1)).toBe(0);
  const other = open();
  expect(other).not.toBe(fd + 1);
  expect(calls.fd_renumber(fd + 1, 1)).toBe(0);
  expect(calls.fd_close(1)).toBe(0);
  expect(calls.fd_close(other)).toBe(0);
  expect(tally.closes).toBe(2);
});
