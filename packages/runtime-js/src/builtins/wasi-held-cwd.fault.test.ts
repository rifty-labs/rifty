// The process's cwd is the directory `chdir` landed on, not its name: a relative preopen is opened
// from where that directory is when the WASI is made. Faults at the store boundary between the
// `chdir` and the WASI: the directory moved and its name reused, the store no longer naming it, the
// store refusing to open it. Node's rows: tools/node-parity-runner/cases/wasi/preopen-held-cwd.case.ts.
import { type FsSync, type OpenFile, VfsError } from '@riftydev/vfs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import { installRuntimeJsFsHandlers } from '../ipc/fs-handlers.ts';
import { installTestSyncRpcFs } from '../ipc/sync-rpc-fs-test-api.ts';
import { resetSyncMirror, setSyncMirror } from './fs-sync-mirror.ts';
import { ensureRuntimeJsBuiltinsRegistered, loadBuiltin } from './index.ts';
import { setProcessCwd } from './process.ts';

// path_open of w-self in the first preopen (CREAT|TRUNC), fd_write of 'from wasi'.
const WRITER = Buffer.from(
  'AGFzbQEAAAABGQNgCX9/f39/fn5/fwF/YAR/f39/AX9gAAACRgIWd2FzaV9zbmFwc2hvdF9wcmV2aWV3MQlwYXRoX29wZW4AABZ3YXNpX3NuYXBzaG90X3ByZXZpZXcxCGZkX3dyaXRlAAEDAgECBQMBAAEHEwIGbWVtb3J5AgAGX3N0YXJ0AAIKKAEmAEEDQQBBAEEGQQBCwABCAEEAQTAQABpBMCgCAEEQQQFBNBABGgsLJwMAQQALBnctc2VsZgBBEAsIIAAAAAkAAAAAQSALCWZyb20gd2FzaQ==',
  'base64',
);
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const encode = (s: string) => new TextEncoder().encode(s);

afterEach(() => {
  resetSyncMirror();
  setProcessCwd('/workspace');
});

function builtins() {
  ensureRuntimeJsBuiltinsRegistered();
  const { WASI } = loadBuiltin('node:wasi') as {
    WASI: new (
      options: object,
    ) => {
      getImportObject(): WebAssembly.Imports;
      start(instance: WebAssembly.Instance): number;
    };
  };
  const process = loadBuiltin('node:process') as { chdir(dir: string): void; cwd(): string };
  const writeSelf = (preopen: string) => {
    const wasi = new WASI({ version: 'preview1', preopens: { '/': preopen } });
    wasi.start(new WebAssembly.Instance(new WebAssembly.Module(WRITER), wasi.getImportObject()));
  };
  return { process, writeSelf };
}

/** `target` with the members of `own` instead of its own (a boundary decorator). */
function over<T extends object>(target: T, own: Partial<T>): T {
  return new Proxy(target, {
    get(t, key) {
      if (Object.hasOwn(own, key)) return own[key as keyof T];
      const value = Reflect.get(t, key) as unknown;
      return typeof value === 'function' ? value.bind(t) : value;
    },
  });
}

/** `/w/a` holds w-self 'untouched'; the process in it; then `/w/a` → `/w/b` and `/w/a` made again. */
function moveCwdAndReuseName(store: FsSync, process: { chdir(dir: string): void }): void {
  store.mkdirSync('/w/a', { recursive: true });
  store.writeFileSync('/w/a/w-self', encode('untouched'));
  setProcessCwd('/w');
  process.chdir('a');
  store.renameSync('/w/a', '/w/b');
  store.mkdirSync('/w/a', {});
  store.writeFileSync('/w/a/w-self', encode('keep-this'));
}

it('writes into the moved directory, never the one made at its old name', () => {
  const store = new MemoryFsSync();
  setSyncMirror(store);
  const { process, writeSelf } = builtins();
  moveCwdAndReuseName(store, process);
  writeSelf('.');
  expect(text(store.readFileBytesSync('/w/a/w-self'))).toBe('keep-this');
  expect(text(store.readFileBytesSync('/w/b/w-self'))).toBe('from wasi');
});

it("a child's cwd held in its owner's store: the owner moves it, the child writes there", () => {
  const owner = new MemoryFsSync();
  const handlers = new Map<string, (payload: unknown) => unknown>();
  installRuntimeJsFsHandlers(
    { register: (m: string, h: (p: unknown) => unknown) => handlers.set(m, h) } as never,
    () => owner,
  );
  installTestSyncRpcFs((method, payload) => handlers.get(method)!(payload));
  const { process, writeSelf } = builtins();
  moveCwdAndReuseName(owner, process);
  writeSelf('.');
  expect(text(owner.readFileBytesSync('/w/a/w-self'))).toBe('keep-this');
  expect(text(owner.readFileBytesSync('/w/b/w-self'))).toBe('from wasi');
});

it('the store no longer names the held directory: UVWASI_ENOENT, nothing at the old name', () => {
  const store = new MemoryFsSync();
  // As an OPFS index read again from the disk: the entry the handle holds is not there.
  const forgetful = over<FsSync>(store, {
    openFileSync: (path: string) =>
      over<OpenFile>(store.openFileSync(path), {
        pathSync: () => {
          throw new VfsError('ENOENT', path);
        },
      }),
  });
  setSyncMirror(forgetful);
  const { process, writeSelf } = builtins();
  moveCwdAndReuseName(store, process);
  expect(() => writeSelf('.')).toThrow(
    expect.objectContaining({ code: 'UVWASI_ENOENT', syscall: 'uvwasi_init' }),
  );
  expect(text(store.readFileBytesSync('/w/a/w-self'))).toBe('keep-this');
  expect(text(store.readFileBytesSync('/w/b/w-self'))).toBe('untouched');
});

it('a store that cannot open the directory refuses the chdir: the cwd stays', () => {
  const store = new MemoryFsSync();
  const refusing = over<FsSync>(store, {
    openFileSync: (path: string) => {
      throw new VfsError('EIO', path);
    },
  });
  setSyncMirror(refusing);
  store.mkdirSync('/w/a', { recursive: true });
  setProcessCwd('/w');
  const { process } = builtins();
  expect(() => process.chdir('a')).toThrow(
    expect.objectContaining({ code: 'EIO', syscall: 'chdir' }),
  );
  expect(process.cwd()).toBe('/w');
});
