/**
 * A recursive `fs.rm`/`fs.promises.rm`/`fs.rmdir`/`fs.promises.rmdir` of a tree some layer of the host
 * refuses to remove, through the real guest `fs` and the real stores of each host: the error the program
 * gets and the tree left behind are main's (`MAIN`, measured on main `c61a3385e7`, where these forms
 * walked the tree entry by entry).
 * Each layer refuses before it removes anything, so the one store call tried first changes neither —
 * but the SDK's install claim (below).
 * Workbench (COI): guest → sync-RPC → owner handlers → namespace → owner authority → store; the child
 * write guard over the owner's real write path (`owner-inline-stack`). SDK (no-COI): the guest's `fs` over `NoCoiProjectFs` → `InstallClaimFs`. And
 * the persisted OPFS replica: a remove committed, one whose commit fails, a closed replica; then a
 * reopen of what HEAD holds. Native OPFS handles are the absent browser API (`nativeReplica`).
 */
import { SyncRpcFsSync, installRuntimeJsFsHandlers } from '@riftydev/runtime-js';
import fs from '@riftydev/runtime-js/builtins/fs';
import type { FsSync, VfsMutationGuard } from '@riftydev/vfs';
import { MemoryFsSync, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { installOpfsFs } from '@riftydev/vfs/internal/opfs';
import { afterEach, expect, it, vi } from 'vitest';
import { createGuestLayout } from './guest-layout.ts';
import { createInstallClaimFs } from './install-claim-fs.ts';
import { createNoCoiProjectFs } from './no-coi-project-fs.ts';
import { npmMount } from './npm-image.ts';
import { createOwnerVfsAuthorityComposition } from './owner-vfs-authority.ts';
import { ProjectTerminalFsSync } from './project-terminal-namespace.ts';
import { stack } from './test-fixtures/owner-inline-stack.ts';

const bytes = (text: string) => new TextEncoder().encode(text);

afterEach(() => {
  resetSyncMirror();
  vi.unstubAllGlobals();
});

/** Guest `SyncRpcFsSync` over the owner's real handlers (and its write guard). */
function guestOver(getVfs: () => FsSync, guard?: VfsMutationGuard): SyncRpcFsSync {
  const registry = new Map<string, (p: unknown) => unknown>();
  installRuntimeJsFsHandlers(
    { register: (m: string, h: (p: unknown) => unknown) => registry.set(m, h) } as never,
    getVfs,
    guard,
  );
  const handle = (method: string, payload: unknown): unknown => {
    const handler = registry.get(method);
    if (handler === undefined) throw new Error(`missing handler: ${method}`);
    return handler(payload);
  };
  return new SyncRpcFsSync(handle, (method, payload) =>
    handle(method, { path: new TextDecoder().decode(payload) }),
  );
}

/** Every entry under `root` in `store`: dirs, files and (`text`) their text. */
function tree(store: FsSync, root: string, text = true): string {
  const out: string[] = [];
  const walk = (path: string) => {
    const st = store.lstatSync(path);
    if (!st.isDirectory) {
      out.push(text ? `${path}=${new TextDecoder().decode(store.readFileBytesSync(path))}` : path);
      return;
    }
    out.push(`${path}/`);
    for (const { name } of [...store.readdirSync(path)].sort((a, b) => (a.name < b.name ? -1 : 1)))
      walk(path === '/' ? `/${name}` : `${path}/${name}`);
  };
  if (store.existsSync(root)) walk(root);
  return out.join(' ');
}

const shown = (e: unknown): string => {
  if (e === null) return 'ok';
  const { code, syscall, path, message } = e as Record<string, unknown>;
  return `${code}|${syscall}|${path}|${message}`;
};

type Setup = { store: FsSync; root: string; text?: false };
/** Each async form, each from a fresh tree: what the program sees, and what is left. */
async function removes(setup: () => Setup | Promise<Setup>, operand: string): Promise<string[]> {
  const rows: string[] = [];
  const forms: Record<string, () => Promise<unknown>> = {
    rm: () => new Promise((r) => fs.rm(operand, { recursive: true, force: true }, r)),
    'promises.rm': () =>
      fs.promises.rm(operand, { recursive: true }).then(
        () => null,
        (e) => e,
      ),
    rmdir: () => new Promise((r) => fs.rmdir(operand, { recursive: true }, r)),
    'promises.rmdir': () =>
      fs.promises.rmdir(operand, { recursive: true }).then(
        () => null,
        (e) => e,
      ),
  };
  for (const [name, form] of Object.entries(forms)) {
    const { store, root, text } = await setup();
    const error = (await form()) ?? null;
    rows.push(`${name} ${operand} => ${shown(error)} :: ${tree(store, root, text)}`);
  }
  return rows;
}

/** The Workbench project `/home/project` at owner `/scratch/app`; its private mounts beside it. */
function workbench(
  extra?: (store: MemoryFsSync, view: ProjectTerminalFsSync, claims: InstallStampClaims) => void,
) {
  return () => {
    const store = new MemoryFsSync();
    const { authority, installStampClaims } = createOwnerVfsAuthorityComposition(store);
    for (const [path, text] of Object.entries({
      '/scratch/app/a/f': 'F',
      '/scratch/app/z': 'Z',
      '/scratch/app/node_modules/m/i': 'I',
      '/scratch/app/node_modules/n': 'N',
      // After the twin `tw`: main's walk stops at `tw` and leaves it.
      '/scratch/app/node_modules/zz/k': 'K',
      '/scratch/guest/tmp/x/y': 'Y',
      '/scratch/guest/home/h': 'H',
    })) {
      authority.mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
      authority.writeFileSync(path, bytes(text));
    }
    const view = new ProjectTerminalFsSync(
      authority,
      createGuestLayout('/home/project', '/scratch/app'),
    );
    extra?.(store, view, installStampClaims);
    setSyncMirror(guestOver(() => view));
    return { store, root: '/scratch' };
  };
}
type InstallStampClaims = ReturnType<
  typeof createOwnerVfsAuthorityComposition
>['installStampClaims'];
const claimed = (_s: MemoryFsSync, _v: ProjectTerminalFsSync, claims: InstallStampClaims) =>
  claims.write('/scratch/app', bytes('claim'), { mkdirTree: true });

it('Workbench: a mount, its ancestor, a twin, an install claim inside the tree', async () => {
  const rows = [
    ...(await removes(workbench(), '/home')),
    ...(await removes(workbench(), '/tmp')),
    ...(await removes(
      workbench((store, view) => {
        store.mkdirSync('/scratch/.twin+/tw@1', { recursive: true });
        store.writeFileSync('/scratch/.twin+/tw@1/t', bytes('T'));
        view.mountTwin('/home/project/node_modules/tw', '/scratch/.twin+/tw@1');
      }),
      '/home/project/node_modules',
    )),
    ...(await removes(workbench(claimed), '/home/project/node_modules')),
    ...(await removes(workbench(claimed), '/home/project')),
  ];
  expect(rows).toEqual(MAIN.workbench);
});

/** The owner's real write path (`owner-inline-stack`): authority, package FIFO, project VFS, child guard. */
it('Workbench: the child write guard refuses a tree holding the twin cache', async () => {
  const setup = async () => {
    const h = await stack();
    const at = h.root.slice(0, h.root.lastIndexOf('/'));
    for (const path of [`${at}/.twin+/tw@1/t`, `${at}/zz/g`]) {
      h.authority.mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
      h.authority.writeFileSync(path, bytes('x'));
    }
    setSyncMirror(guestOver(() => h.authority, h.guard));
    return { store: h.storage, root: at, text: false as const };
  };
  const { root: at } = await setup();
  const rows = [...(await removes(setup, at)), ...(await removes(setup, `${at}/zz`))];
  expect(rows).toEqual(MAIN.guard);
});

/** The SDK's in-realm project: `/p` (`/p/ro` read-only), `/usr/local/lib` beside the npm image. */
function sdk(options: { readonly?: boolean; image?: boolean; claim?: boolean }) {
  return () => {
    const store = new MemoryFsSync();
    const claims = createInstallClaimFs(store);
    const project = createNoCoiProjectFs(claims.fs);
    for (const [path, text] of Object.entries({
      '/p/a/f': 'F',
      '/p/ro/g': 'G',
      '/p/z': 'Z',
      '/p/node_modules/m/i': 'I',
      '/usr/local/lib/other/o': 'O',
      '/usr/local/lib/zz': 'Z',
    })) {
      store.mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
      store.writeFileSync(path, bytes(text));
    }
    if (options.claim) claims.claims.write('/p', bytes('claim'), { mkdirTree: true });
    if (options.readonly) project.activate({ root: '/p', readonlyPaths: ['/p/ro'] });
    if (options.image) {
      const image = new MemoryFsSync();
      for (const path of [
        '/usr/local/lib/node_modules/npm/package.json',
        '/usr/local/bin/npm',
        '/usr/local/bin/npx',
      ]) {
        image.mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
        image.writeFileSync(path, bytes('npm'));
      }
      project.mount(npmMount(store, image));
    }
    setSyncMirror(project.fs);
    // What the program sees: the npm image's entries too.
    return { store: project.fs, root: '/' };
  };
}

/**
 * The SDK's `InstallClaimFs` does not refuse a tree holding an install claim: its recursive `rmSync`
 * revokes the claim and removes the tree (main's `fs.rmSync` here, and Node: the stamp is a file). So
 * the async forms now do too (these rows: HEAD's); main's walk met the stamp: `EPERM|unlink|/p/node_modules/.rifty-install-
 * stamp.json`, the stamp and the entries after it left (for `/p`: `/p/a` gone, the rest left).
 */
it('SDK: a read-only path, the npm image, an install claim inside the tree', async () => {
  const rows = [
    ...(await removes(sdk({ readonly: true }), '/p')),
    ...(await removes(sdk({ image: true }), '/usr/local/lib')),
    ...(await removes(sdk({ image: true }), '/usr')),
    ...(await removes(sdk({ claim: true }), '/p/node_modules')),
    ...(await removes(sdk({ claim: true }), '/p')),
  ];
  expect(rows).toEqual(MAIN.sdk);
});

/**
 * The SDK's applied effects (`ToolchainCommandResult.effects.applied`): a remove of a name the walk
 * does not find applies nothing — main's walk stopped at its `lstat` (`'no'` for every row).
 */
it('SDK: a missing operand, one under a file — nothing applied', async () => {
  const rows: string[] = [];
  for (const operand of ['/p/missing', '/p/f/x'])
    for (const force of [true, false])
      for (const form of ['rm', 'promises.rm', 'rmdir'] as const) {
        const store = new MemoryFsSync();
        store.mkdirSync('/p', { recursive: true });
        store.writeFileSync('/p/f', bytes('F'));
        const project = createNoCoiProjectFs(createInstallClaimFs(store).fs);
        project.activate({ root: '/p' });
        setSyncMirror(project.fs);
        const options = { recursive: true, force };
        const error = await (form === 'rm'
          ? new Promise((r) => fs.rm(operand, options, r))
          : form === 'rmdir'
            ? new Promise((r) => fs.rmdir(operand, options, r))
            : fs.promises.rm(operand, options).then(
                () => null,
                (e) => e,
              ));
        rows.push(
          `${form} ${operand} force=${force} => ${shown(error ?? null).split('|')[0]} applied=${project.effects()}`,
        );
      }
  expect(rows).toEqual([
    'rm /p/missing force=true => ok applied=no',
    'promises.rm /p/missing force=true => ok applied=no',
    'rmdir /p/missing force=true => ENOENT applied=no',
    'rm /p/missing force=false => ENOENT applied=no',
    'promises.rm /p/missing force=false => ENOENT applied=no',
    'rmdir /p/missing force=false => ENOENT applied=no',
    'rm /p/f/x force=true => ENOTDIR applied=no',
    'promises.rm /p/f/x force=true => ENOTDIR applied=no',
    'rmdir /p/f/x force=true => ENOTDIR applied=no',
    'rm /p/f/x force=false => ENOTDIR applied=no',
    'promises.rm /p/f/x force=false => ENOTDIR applied=no',
    'rmdir /p/f/x force=false => ENOTDIR applied=no',
  ]);
});

// Only the native OPFS handles: the shipped replica batches, encodes, commits HEAD, reopens.
function nativeReplica(fault: { segment: boolean }) {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  class NativeFile {
    constructor(readonly name: string) {}
    async getFile() {
      return new File([files.get(this.name) ?? new Uint8Array()], this.name);
    }
    async createSyncAccessHandle() {
      return { close() {} };
    }
    async createWritable() {
      let next: Uint8Array<ArrayBuffer>;
      return {
        write: async (data: Uint8Array<ArrayBuffer>) => {
          if (fault.segment && this.name.startsWith('segment-'))
            throw new DOMException('full', 'QuotaExceededError');
          next = data;
        },
        close: async () => {
          files.set(this.name, next);
        },
        abort: async () => {},
      };
    }
  }
  vi.stubGlobal('FileSystemFileHandle', NativeFile);
  const directory = {
    getDirectoryHandle: async () => directory,
    async *[Symbol.asyncIterator]() {
      yield ['.rifty-replica-v1', directory];
    },
    async getFileHandle(file: string, options?: { create?: boolean }) {
      if (!files.has(file) && !options?.create) throw new DOMException('missing', 'NotFoundError');
      return new NativeFile(file);
    },
    removeEntry: async (file: string) => files.delete(file),
  };
  return directory as unknown as FileSystemDirectoryHandle;
}

it('the persisted OPFS replica: committed, a failed commit, a closed replica — and a reopen', async () => {
  const rows: string[] = [];
  for (const outcome of ['commits', 'commit fails', 'closed'] as const) {
    for (const form of ['rm', 'promises.rm'] as const) {
      const fault = { segment: false };
      const directory = nativeReplica(fault);
      const { fsSync } = await installOpfsFs(directory, { layout: 'replica' });
      for (const path of ['/p/a/f', '/p/b/c/d', '/p/e', '/keep']) {
        fsSync.mkdirSync(path.slice(0, path.lastIndexOf('/')) || '/', { recursive: true });
        fsSync.writeFileSync(path, bytes(path));
      }
      expect((await fsSync.flush()).total).toBe(0);
      fault.segment = outcome === 'commit fails';
      if (outcome === 'closed') fsSync.closeAll();
      setSyncMirror(guestOver(() => fsSync));
      const error =
        form === 'rm'
          ? await new Promise((r) => fs.rm('/p', { recursive: true, force: true }, r))
          : await fs.promises.rm('/p', { recursive: true }).then(
              () => null,
              (e) => e,
            );
      resetSyncMirror();
      const live = tree(fsSync, '/');
      const failed = outcome === 'closed' ? '-' : (await fsSync.flush()).total > 0;
      if (outcome !== 'closed') fsSync.closeAll();
      fault.segment = false;
      const reopened = await installOpfsFs(directory, { layout: 'replica' });
      rows.push(
        `${outcome} ${form} => ${shown(error ?? null)} failed=${failed} live: ${live} :: ${tree(reopened.fsSync, '/')}`,
      );
      reopened.fsSync.closeAll();
    }
  }
  expect(rows).toEqual(MAIN.replica);
});

const MAIN: Record<'workbench' | 'guard' | 'sdk' | 'replica', string[]> = {
  workbench: [
    "rm /home => EPERM|rmdir|/home/project|EPERM: operation not permitted, rmdir '/home/project' :: /scratch/ /scratch/app/ /scratch/guest/ /scratch/guest/ancestors/ /scratch/guest/ancestors/home/ /scratch/guest/home/ /scratch/guest/home/h=H /scratch/guest/tmp/ /scratch/guest/tmp/x/ /scratch/guest/tmp/x/y=Y",
    "promises.rm /home => EPERM|rmdir|/home/project|EPERM: operation not permitted, rmdir '/home/project' :: /scratch/ /scratch/app/ /scratch/guest/ /scratch/guest/ancestors/ /scratch/guest/ancestors/home/ /scratch/guest/home/ /scratch/guest/home/h=H /scratch/guest/tmp/ /scratch/guest/tmp/x/ /scratch/guest/tmp/x/y=Y",
    "rmdir /home => EPERM|rmdir|/home/project|EPERM: operation not permitted, rmdir '/home/project' :: /scratch/ /scratch/app/ /scratch/guest/ /scratch/guest/ancestors/ /scratch/guest/ancestors/home/ /scratch/guest/home/ /scratch/guest/home/h=H /scratch/guest/tmp/ /scratch/guest/tmp/x/ /scratch/guest/tmp/x/y=Y",
    "promises.rmdir /home => EPERM|rmdir|/home/project|EPERM: operation not permitted, rmdir '/home/project' :: /scratch/ /scratch/app/ /scratch/guest/ /scratch/guest/ancestors/ /scratch/guest/ancestors/home/ /scratch/guest/home/ /scratch/guest/home/h=H /scratch/guest/tmp/ /scratch/guest/tmp/x/ /scratch/guest/tmp/x/y=Y",
    "rm /tmp => EPERM|rmdir|/tmp|EPERM: operation not permitted, rmdir '/tmp' :: /scratch/ /scratch/app/ /scratch/app/a/ /scratch/app/a/f=F /scratch/app/node_modules/ /scratch/app/node_modules/m/ /scratch/app/node_modules/m/i=I /scratch/app/node_modules/n=N /scratch/app/node_modules/zz/ /scratch/app/node_modules/zz/k=K /scratch/app/z=Z /scratch/guest/ /scratch/guest/home/ /scratch/guest/home/h=H /scratch/guest/tmp/",
    "promises.rm /tmp => EPERM|rmdir|/tmp|EPERM: operation not permitted, rmdir '/tmp' :: /scratch/ /scratch/app/ /scratch/app/a/ /scratch/app/a/f=F /scratch/app/node_modules/ /scratch/app/node_modules/m/ /scratch/app/node_modules/m/i=I /scratch/app/node_modules/n=N /scratch/app/node_modules/zz/ /scratch/app/node_modules/zz/k=K /scratch/app/z=Z /scratch/guest/ /scratch/guest/home/ /scratch/guest/home/h=H /scratch/guest/tmp/",
    "rmdir /tmp => EPERM|rmdir|/tmp|EPERM: operation not permitted, rmdir '/tmp' :: /scratch/ /scratch/app/ /scratch/app/a/ /scratch/app/a/f=F /scratch/app/node_modules/ /scratch/app/node_modules/m/ /scratch/app/node_modules/m/i=I /scratch/app/node_modules/n=N /scratch/app/node_modules/zz/ /scratch/app/node_modules/zz/k=K /scratch/app/z=Z /scratch/guest/ /scratch/guest/home/ /scratch/guest/home/h=H /scratch/guest/tmp/",
    "promises.rmdir /tmp => EPERM|rmdir|/tmp|EPERM: operation not permitted, rmdir '/tmp' :: /scratch/ /scratch/app/ /scratch/app/a/ /scratch/app/a/f=F /scratch/app/node_modules/ /scratch/app/node_modules/m/ /scratch/app/node_modules/m/i=I /scratch/app/node_modules/n=N /scratch/app/node_modules/zz/ /scratch/app/node_modules/zz/k=K /scratch/app/z=Z /scratch/guest/ /scratch/guest/home/ /scratch/guest/home/h=H /scratch/guest/tmp/",
    "rm /home/project/node_modules => EROFS|rmdir|/home/project/node_modules/tw|EROFS: read-only file system, rmdir '/home/project/node_modules/tw' :: /scratch/ /scratch/.twin+/ /scratch/.twin+/tw@1/ /scratch/.twin+/tw@1/t=T /scratch/app/ /scratch/app/a/ /scratch/app/a/f=F /scratch/app/node_modules/ /scratch/app/node_modules/zz/ /scratch/app/node_modules/zz/k=K /scratch/app/z=Z /scratch/guest/ /scratch/guest/home/ /scratch/guest/home/h=H /scratch/guest/tmp/ /scratch/guest/tmp/x/ /scratch/guest/tmp/x/y=Y",
    "promises.rm /home/project/node_modules => EROFS|rmdir|/home/project/node_modules/tw|EROFS: read-only file system, rmdir '/home/project/node_modules/tw' :: /scratch/ /scratch/.twin+/ /scratch/.twin+/tw@1/ /scratch/.twin+/tw@1/t=T /scratch/app/ /scratch/app/a/ /scratch/app/a/f=F /scratch/app/node_modules/ /scratch/app/node_modules/zz/ /scratch/app/node_modules/zz/k=K /scratch/app/z=Z /scratch/guest/ /scratch/guest/home/ /scratch/guest/home/h=H /scratch/guest/tmp/ /scratch/guest/tmp/x/ /scratch/guest/tmp/x/y=Y",
    "rmdir /home/project/node_modules => EROFS|rmdir|/home/project/node_modules/tw|EROFS: read-only file system, rmdir '/home/project/node_modules/tw' :: /scratch/ /scratch/.twin+/ /scratch/.twin+/tw@1/ /scratch/.twin+/tw@1/t=T /scratch/app/ /scratch/app/a/ /scratch/app/a/f=F /scratch/app/node_modules/ /scratch/app/node_modules/zz/ /scratch/app/node_modules/zz/k=K /scratch/app/z=Z /scratch/guest/ /scratch/guest/home/ /scratch/guest/home/h=H /scratch/guest/tmp/ /scratch/guest/tmp/x/ /scratch/guest/tmp/x/y=Y",
    "promises.rmdir /home/project/node_modules => EROFS|rmdir|/home/project/node_modules/tw|EROFS: read-only file system, rmdir '/home/project/node_modules/tw' :: /scratch/ /scratch/.twin+/ /scratch/.twin+/tw@1/ /scratch/.twin+/tw@1/t=T /scratch/app/ /scratch/app/a/ /scratch/app/a/f=F /scratch/app/node_modules/ /scratch/app/node_modules/zz/ /scratch/app/node_modules/zz/k=K /scratch/app/z=Z /scratch/guest/ /scratch/guest/home/ /scratch/guest/home/h=H /scratch/guest/tmp/ /scratch/guest/tmp/x/ /scratch/guest/tmp/x/y=Y",
    "rm /home/project/node_modules => EPERM|unlink|/home/project/node_modules/.rifty-install-stamp.json|EPERM: operation not permitted, unlink '/home/project/node_modules/.rifty-install-stamp.json' :: /scratch/ /scratch/app/ /scratch/app/a/ /scratch/app/a/f=F /scratch/app/node_modules/ /scratch/app/node_modules/.rifty-install-stamp.json=claim /scratch/app/node_modules/m/ /scratch/app/node_modules/m/i=I /scratch/app/node_modules/n=N /scratch/app/node_modules/zz/ /scratch/app/node_modules/zz/k=K /scratch/app/z=Z /scratch/guest/ /scratch/guest/home/ /scratch/guest/home/h=H /scratch/guest/tmp/ /scratch/guest/tmp/x/ /scratch/guest/tmp/x/y=Y",
    "promises.rm /home/project/node_modules => EPERM|unlink|/home/project/node_modules/.rifty-install-stamp.json|EPERM: operation not permitted, unlink '/home/project/node_modules/.rifty-install-stamp.json' :: /scratch/ /scratch/app/ /scratch/app/a/ /scratch/app/a/f=F /scratch/app/node_modules/ /scratch/app/node_modules/.rifty-install-stamp.json=claim /scratch/app/node_modules/m/ /scratch/app/node_modules/m/i=I /scratch/app/node_modules/n=N /scratch/app/node_modules/zz/ /scratch/app/node_modules/zz/k=K /scratch/app/z=Z /scratch/guest/ /scratch/guest/home/ /scratch/guest/home/h=H /scratch/guest/tmp/ /scratch/guest/tmp/x/ /scratch/guest/tmp/x/y=Y",
    "rmdir /home/project/node_modules => EPERM|unlink|/home/project/node_modules/.rifty-install-stamp.json|EPERM: operation not permitted, unlink '/home/project/node_modules/.rifty-install-stamp.json' :: /scratch/ /scratch/app/ /scratch/app/a/ /scratch/app/a/f=F /scratch/app/node_modules/ /scratch/app/node_modules/.rifty-install-stamp.json=claim /scratch/app/node_modules/m/ /scratch/app/node_modules/m/i=I /scratch/app/node_modules/n=N /scratch/app/node_modules/zz/ /scratch/app/node_modules/zz/k=K /scratch/app/z=Z /scratch/guest/ /scratch/guest/home/ /scratch/guest/home/h=H /scratch/guest/tmp/ /scratch/guest/tmp/x/ /scratch/guest/tmp/x/y=Y",
    "promises.rmdir /home/project/node_modules => EPERM|unlink|/home/project/node_modules/.rifty-install-stamp.json|EPERM: operation not permitted, unlink '/home/project/node_modules/.rifty-install-stamp.json' :: /scratch/ /scratch/app/ /scratch/app/a/ /scratch/app/a/f=F /scratch/app/node_modules/ /scratch/app/node_modules/.rifty-install-stamp.json=claim /scratch/app/node_modules/m/ /scratch/app/node_modules/m/i=I /scratch/app/node_modules/n=N /scratch/app/node_modules/zz/ /scratch/app/node_modules/zz/k=K /scratch/app/z=Z /scratch/guest/ /scratch/guest/home/ /scratch/guest/home/h=H /scratch/guest/tmp/ /scratch/guest/tmp/x/ /scratch/guest/tmp/x/y=Y",
    "rm /home/project => EPERM|unlink|/home/project/node_modules/.rifty-install-stamp.json|EPERM: operation not permitted, unlink '/home/project/node_modules/.rifty-install-stamp.json' :: /scratch/ /scratch/app/ /scratch/app/node_modules/ /scratch/app/node_modules/.rifty-install-stamp.json=claim /scratch/app/node_modules/m/ /scratch/app/node_modules/m/i=I /scratch/app/node_modules/n=N /scratch/app/node_modules/zz/ /scratch/app/node_modules/zz/k=K /scratch/app/z=Z /scratch/guest/ /scratch/guest/home/ /scratch/guest/home/h=H /scratch/guest/tmp/ /scratch/guest/tmp/x/ /scratch/guest/tmp/x/y=Y",
    "promises.rm /home/project => EPERM|unlink|/home/project/node_modules/.rifty-install-stamp.json|EPERM: operation not permitted, unlink '/home/project/node_modules/.rifty-install-stamp.json' :: /scratch/ /scratch/app/ /scratch/app/node_modules/ /scratch/app/node_modules/.rifty-install-stamp.json=claim /scratch/app/node_modules/m/ /scratch/app/node_modules/m/i=I /scratch/app/node_modules/n=N /scratch/app/node_modules/zz/ /scratch/app/node_modules/zz/k=K /scratch/app/z=Z /scratch/guest/ /scratch/guest/home/ /scratch/guest/home/h=H /scratch/guest/tmp/ /scratch/guest/tmp/x/ /scratch/guest/tmp/x/y=Y",
    "rmdir /home/project => EPERM|unlink|/home/project/node_modules/.rifty-install-stamp.json|EPERM: operation not permitted, unlink '/home/project/node_modules/.rifty-install-stamp.json' :: /scratch/ /scratch/app/ /scratch/app/node_modules/ /scratch/app/node_modules/.rifty-install-stamp.json=claim /scratch/app/node_modules/m/ /scratch/app/node_modules/m/i=I /scratch/app/node_modules/n=N /scratch/app/node_modules/zz/ /scratch/app/node_modules/zz/k=K /scratch/app/z=Z /scratch/guest/ /scratch/guest/home/ /scratch/guest/home/h=H /scratch/guest/tmp/ /scratch/guest/tmp/x/ /scratch/guest/tmp/x/y=Y",
    "promises.rmdir /home/project => EPERM|unlink|/home/project/node_modules/.rifty-install-stamp.json|EPERM: operation not permitted, unlink '/home/project/node_modules/.rifty-install-stamp.json' :: /scratch/ /scratch/app/ /scratch/app/node_modules/ /scratch/app/node_modules/.rifty-install-stamp.json=claim /scratch/app/node_modules/m/ /scratch/app/node_modules/m/i=I /scratch/app/node_modules/n=N /scratch/app/node_modules/zz/ /scratch/app/node_modules/zz/k=K /scratch/app/z=Z /scratch/guest/ /scratch/guest/home/ /scratch/guest/home/h=H /scratch/guest/tmp/ /scratch/guest/tmp/x/ /scratch/guest/tmp/x/y=Y",
  ],
  guard: [
    "rm /.rifty/workbench/v2/projects/scratch => EROFS|rmdir|/.rifty/workbench/v2/projects/scratch|EROFS: read-only file system, rmdir '/.rifty/workbench/v2/projects/scratch' :: /.rifty/workbench/v2/projects/scratch/ /.rifty/workbench/v2/projects/scratch/.twin+/ /.rifty/workbench/v2/projects/scratch/.twin+/tw@1/ /.rifty/workbench/v2/projects/scratch/.twin+/tw@1/t /.rifty/workbench/v2/projects/scratch/definition.json /.rifty/workbench/v2/projects/scratch/tree/ /.rifty/workbench/v2/projects/scratch/tree/index.html /.rifty/workbench/v2/projects/scratch/tree/package.json /.rifty/workbench/v2/projects/scratch/tree/src/ /.rifty/workbench/v2/projects/scratch/tree/src/main.ts /.rifty/workbench/v2/projects/scratch/tree/src/warm.txt /.rifty/workbench/v2/projects/scratch/zz/ /.rifty/workbench/v2/projects/scratch/zz/g",
    "promises.rm /.rifty/workbench/v2/projects/scratch => EROFS|rmdir|/.rifty/workbench/v2/projects/scratch|EROFS: read-only file system, rmdir '/.rifty/workbench/v2/projects/scratch' :: /.rifty/workbench/v2/projects/scratch/ /.rifty/workbench/v2/projects/scratch/.twin+/ /.rifty/workbench/v2/projects/scratch/.twin+/tw@1/ /.rifty/workbench/v2/projects/scratch/.twin+/tw@1/t /.rifty/workbench/v2/projects/scratch/definition.json /.rifty/workbench/v2/projects/scratch/tree/ /.rifty/workbench/v2/projects/scratch/tree/index.html /.rifty/workbench/v2/projects/scratch/tree/package.json /.rifty/workbench/v2/projects/scratch/tree/src/ /.rifty/workbench/v2/projects/scratch/tree/src/main.ts /.rifty/workbench/v2/projects/scratch/tree/src/warm.txt /.rifty/workbench/v2/projects/scratch/zz/ /.rifty/workbench/v2/projects/scratch/zz/g",
    "rmdir /.rifty/workbench/v2/projects/scratch => EROFS|rmdir|/.rifty/workbench/v2/projects/scratch|EROFS: read-only file system, rmdir '/.rifty/workbench/v2/projects/scratch' :: /.rifty/workbench/v2/projects/scratch/ /.rifty/workbench/v2/projects/scratch/.twin+/ /.rifty/workbench/v2/projects/scratch/.twin+/tw@1/ /.rifty/workbench/v2/projects/scratch/.twin+/tw@1/t /.rifty/workbench/v2/projects/scratch/definition.json /.rifty/workbench/v2/projects/scratch/tree/ /.rifty/workbench/v2/projects/scratch/tree/index.html /.rifty/workbench/v2/projects/scratch/tree/package.json /.rifty/workbench/v2/projects/scratch/tree/src/ /.rifty/workbench/v2/projects/scratch/tree/src/main.ts /.rifty/workbench/v2/projects/scratch/tree/src/warm.txt /.rifty/workbench/v2/projects/scratch/zz/ /.rifty/workbench/v2/projects/scratch/zz/g",
    "promises.rmdir /.rifty/workbench/v2/projects/scratch => EROFS|rmdir|/.rifty/workbench/v2/projects/scratch|EROFS: read-only file system, rmdir '/.rifty/workbench/v2/projects/scratch' :: /.rifty/workbench/v2/projects/scratch/ /.rifty/workbench/v2/projects/scratch/.twin+/ /.rifty/workbench/v2/projects/scratch/.twin+/tw@1/ /.rifty/workbench/v2/projects/scratch/.twin+/tw@1/t /.rifty/workbench/v2/projects/scratch/definition.json /.rifty/workbench/v2/projects/scratch/tree/ /.rifty/workbench/v2/projects/scratch/tree/index.html /.rifty/workbench/v2/projects/scratch/tree/package.json /.rifty/workbench/v2/projects/scratch/tree/src/ /.rifty/workbench/v2/projects/scratch/tree/src/main.ts /.rifty/workbench/v2/projects/scratch/tree/src/warm.txt /.rifty/workbench/v2/projects/scratch/zz/ /.rifty/workbench/v2/projects/scratch/zz/g",
    'rm /.rifty/workbench/v2/projects/scratch/zz => ok :: /.rifty/workbench/v2/projects/scratch/ /.rifty/workbench/v2/projects/scratch/.twin+/ /.rifty/workbench/v2/projects/scratch/.twin+/tw@1/ /.rifty/workbench/v2/projects/scratch/.twin+/tw@1/t /.rifty/workbench/v2/projects/scratch/definition.json /.rifty/workbench/v2/projects/scratch/tree/ /.rifty/workbench/v2/projects/scratch/tree/index.html /.rifty/workbench/v2/projects/scratch/tree/package.json /.rifty/workbench/v2/projects/scratch/tree/src/ /.rifty/workbench/v2/projects/scratch/tree/src/main.ts /.rifty/workbench/v2/projects/scratch/tree/src/warm.txt',
    'promises.rm /.rifty/workbench/v2/projects/scratch/zz => ok :: /.rifty/workbench/v2/projects/scratch/ /.rifty/workbench/v2/projects/scratch/.twin+/ /.rifty/workbench/v2/projects/scratch/.twin+/tw@1/ /.rifty/workbench/v2/projects/scratch/.twin+/tw@1/t /.rifty/workbench/v2/projects/scratch/definition.json /.rifty/workbench/v2/projects/scratch/tree/ /.rifty/workbench/v2/projects/scratch/tree/index.html /.rifty/workbench/v2/projects/scratch/tree/package.json /.rifty/workbench/v2/projects/scratch/tree/src/ /.rifty/workbench/v2/projects/scratch/tree/src/main.ts /.rifty/workbench/v2/projects/scratch/tree/src/warm.txt',
    'rmdir /.rifty/workbench/v2/projects/scratch/zz => ok :: /.rifty/workbench/v2/projects/scratch/ /.rifty/workbench/v2/projects/scratch/.twin+/ /.rifty/workbench/v2/projects/scratch/.twin+/tw@1/ /.rifty/workbench/v2/projects/scratch/.twin+/tw@1/t /.rifty/workbench/v2/projects/scratch/definition.json /.rifty/workbench/v2/projects/scratch/tree/ /.rifty/workbench/v2/projects/scratch/tree/index.html /.rifty/workbench/v2/projects/scratch/tree/package.json /.rifty/workbench/v2/projects/scratch/tree/src/ /.rifty/workbench/v2/projects/scratch/tree/src/main.ts /.rifty/workbench/v2/projects/scratch/tree/src/warm.txt',
    'promises.rmdir /.rifty/workbench/v2/projects/scratch/zz => ok :: /.rifty/workbench/v2/projects/scratch/ /.rifty/workbench/v2/projects/scratch/.twin+/ /.rifty/workbench/v2/projects/scratch/.twin+/tw@1/ /.rifty/workbench/v2/projects/scratch/.twin+/tw@1/t /.rifty/workbench/v2/projects/scratch/definition.json /.rifty/workbench/v2/projects/scratch/tree/ /.rifty/workbench/v2/projects/scratch/tree/index.html /.rifty/workbench/v2/projects/scratch/tree/package.json /.rifty/workbench/v2/projects/scratch/tree/src/ /.rifty/workbench/v2/projects/scratch/tree/src/main.ts /.rifty/workbench/v2/projects/scratch/tree/src/warm.txt',
  ],
  sdk: [
    "rm /p => EROFS|rmdir|/p|EROFS: read-only file system, rmdir '/p' :: // /p/ /p/a/ /p/a/f=F /p/node_modules/ /p/node_modules/m/ /p/node_modules/m/i=I /p/ro/ /p/ro/g=G /p/z=Z /usr/ /usr/local/ /usr/local/lib/ /usr/local/lib/other/ /usr/local/lib/other/o=O /usr/local/lib/zz=Z",
    "promises.rm /p => EROFS|rmdir|/p|EROFS: read-only file system, rmdir '/p' :: // /p/ /p/a/ /p/a/f=F /p/node_modules/ /p/node_modules/m/ /p/node_modules/m/i=I /p/ro/ /p/ro/g=G /p/z=Z /usr/ /usr/local/ /usr/local/lib/ /usr/local/lib/other/ /usr/local/lib/other/o=O /usr/local/lib/zz=Z",
    "rmdir /p => EROFS|rmdir|/p|EROFS: read-only file system, rmdir '/p' :: // /p/ /p/a/ /p/a/f=F /p/node_modules/ /p/node_modules/m/ /p/node_modules/m/i=I /p/ro/ /p/ro/g=G /p/z=Z /usr/ /usr/local/ /usr/local/lib/ /usr/local/lib/other/ /usr/local/lib/other/o=O /usr/local/lib/zz=Z",
    "promises.rmdir /p => EROFS|rmdir|/p|EROFS: read-only file system, rmdir '/p' :: // /p/ /p/a/ /p/a/f=F /p/node_modules/ /p/node_modules/m/ /p/node_modules/m/i=I /p/ro/ /p/ro/g=G /p/z=Z /usr/ /usr/local/ /usr/local/lib/ /usr/local/lib/other/ /usr/local/lib/other/o=O /usr/local/lib/zz=Z",
    "rm /usr/local/lib => EROFS|rmdir|/usr/local/lib|EROFS: read-only file system, rmdir '/usr/local/lib' :: // /bin/ /bin/bash=#!/usr/lib/rifty/bash\n /p/ /p/a/ /p/a/f=F /p/node_modules/ /p/node_modules/m/ /p/node_modules/m/i=I /p/ro/ /p/ro/g=G /p/z=Z /usr/ /usr/bin/ /usr/bin/bash=#!/usr/lib/rifty/bash\n /usr/local/ /usr/local/bin/ /usr/local/bin/npm=npm /usr/local/bin/npx=npm /usr/local/lib/ /usr/local/lib/node_modules/ /usr/local/lib/node_modules/npm/ /usr/local/lib/node_modules/npm/package.json=npm /usr/local/lib/other/ /usr/local/lib/other/o=O /usr/local/lib/zz=Z",
    "promises.rm /usr/local/lib => EROFS|rmdir|/usr/local/lib|EROFS: read-only file system, rmdir '/usr/local/lib' :: // /bin/ /bin/bash=#!/usr/lib/rifty/bash\n /p/ /p/a/ /p/a/f=F /p/node_modules/ /p/node_modules/m/ /p/node_modules/m/i=I /p/ro/ /p/ro/g=G /p/z=Z /usr/ /usr/bin/ /usr/bin/bash=#!/usr/lib/rifty/bash\n /usr/local/ /usr/local/bin/ /usr/local/bin/npm=npm /usr/local/bin/npx=npm /usr/local/lib/ /usr/local/lib/node_modules/ /usr/local/lib/node_modules/npm/ /usr/local/lib/node_modules/npm/package.json=npm /usr/local/lib/other/ /usr/local/lib/other/o=O /usr/local/lib/zz=Z",
    "rmdir /usr/local/lib => EROFS|rmdir|/usr/local/lib|EROFS: read-only file system, rmdir '/usr/local/lib' :: // /bin/ /bin/bash=#!/usr/lib/rifty/bash\n /p/ /p/a/ /p/a/f=F /p/node_modules/ /p/node_modules/m/ /p/node_modules/m/i=I /p/ro/ /p/ro/g=G /p/z=Z /usr/ /usr/bin/ /usr/bin/bash=#!/usr/lib/rifty/bash\n /usr/local/ /usr/local/bin/ /usr/local/bin/npm=npm /usr/local/bin/npx=npm /usr/local/lib/ /usr/local/lib/node_modules/ /usr/local/lib/node_modules/npm/ /usr/local/lib/node_modules/npm/package.json=npm /usr/local/lib/other/ /usr/local/lib/other/o=O /usr/local/lib/zz=Z",
    "promises.rmdir /usr/local/lib => EROFS|rmdir|/usr/local/lib|EROFS: read-only file system, rmdir '/usr/local/lib' :: // /bin/ /bin/bash=#!/usr/lib/rifty/bash\n /p/ /p/a/ /p/a/f=F /p/node_modules/ /p/node_modules/m/ /p/node_modules/m/i=I /p/ro/ /p/ro/g=G /p/z=Z /usr/ /usr/bin/ /usr/bin/bash=#!/usr/lib/rifty/bash\n /usr/local/ /usr/local/bin/ /usr/local/bin/npm=npm /usr/local/bin/npx=npm /usr/local/lib/ /usr/local/lib/node_modules/ /usr/local/lib/node_modules/npm/ /usr/local/lib/node_modules/npm/package.json=npm /usr/local/lib/other/ /usr/local/lib/other/o=O /usr/local/lib/zz=Z",
    "rm /usr => EROFS|rmdir|/usr|EROFS: read-only file system, rmdir '/usr' :: // /bin/ /bin/bash=#!/usr/lib/rifty/bash\n /p/ /p/a/ /p/a/f=F /p/node_modules/ /p/node_modules/m/ /p/node_modules/m/i=I /p/ro/ /p/ro/g=G /p/z=Z /usr/ /usr/bin/ /usr/bin/bash=#!/usr/lib/rifty/bash\n /usr/local/ /usr/local/bin/ /usr/local/bin/npm=npm /usr/local/bin/npx=npm /usr/local/lib/ /usr/local/lib/node_modules/ /usr/local/lib/node_modules/npm/ /usr/local/lib/node_modules/npm/package.json=npm /usr/local/lib/other/ /usr/local/lib/other/o=O /usr/local/lib/zz=Z",
    "promises.rm /usr => EROFS|rmdir|/usr|EROFS: read-only file system, rmdir '/usr' :: // /bin/ /bin/bash=#!/usr/lib/rifty/bash\n /p/ /p/a/ /p/a/f=F /p/node_modules/ /p/node_modules/m/ /p/node_modules/m/i=I /p/ro/ /p/ro/g=G /p/z=Z /usr/ /usr/bin/ /usr/bin/bash=#!/usr/lib/rifty/bash\n /usr/local/ /usr/local/bin/ /usr/local/bin/npm=npm /usr/local/bin/npx=npm /usr/local/lib/ /usr/local/lib/node_modules/ /usr/local/lib/node_modules/npm/ /usr/local/lib/node_modules/npm/package.json=npm /usr/local/lib/other/ /usr/local/lib/other/o=O /usr/local/lib/zz=Z",
    "rmdir /usr => EROFS|rmdir|/usr|EROFS: read-only file system, rmdir '/usr' :: // /bin/ /bin/bash=#!/usr/lib/rifty/bash\n /p/ /p/a/ /p/a/f=F /p/node_modules/ /p/node_modules/m/ /p/node_modules/m/i=I /p/ro/ /p/ro/g=G /p/z=Z /usr/ /usr/bin/ /usr/bin/bash=#!/usr/lib/rifty/bash\n /usr/local/ /usr/local/bin/ /usr/local/bin/npm=npm /usr/local/bin/npx=npm /usr/local/lib/ /usr/local/lib/node_modules/ /usr/local/lib/node_modules/npm/ /usr/local/lib/node_modules/npm/package.json=npm /usr/local/lib/other/ /usr/local/lib/other/o=O /usr/local/lib/zz=Z",
    "promises.rmdir /usr => EROFS|rmdir|/usr|EROFS: read-only file system, rmdir '/usr' :: // /bin/ /bin/bash=#!/usr/lib/rifty/bash\n /p/ /p/a/ /p/a/f=F /p/node_modules/ /p/node_modules/m/ /p/node_modules/m/i=I /p/ro/ /p/ro/g=G /p/z=Z /usr/ /usr/bin/ /usr/bin/bash=#!/usr/lib/rifty/bash\n /usr/local/ /usr/local/bin/ /usr/local/bin/npm=npm /usr/local/bin/npx=npm /usr/local/lib/ /usr/local/lib/node_modules/ /usr/local/lib/node_modules/npm/ /usr/local/lib/node_modules/npm/package.json=npm /usr/local/lib/other/ /usr/local/lib/other/o=O /usr/local/lib/zz=Z",
    'rm /p/node_modules => ok :: // /p/ /p/a/ /p/a/f=F /p/ro/ /p/ro/g=G /p/z=Z /usr/ /usr/local/ /usr/local/lib/ /usr/local/lib/other/ /usr/local/lib/other/o=O /usr/local/lib/zz=Z',
    'promises.rm /p/node_modules => ok :: // /p/ /p/a/ /p/a/f=F /p/ro/ /p/ro/g=G /p/z=Z /usr/ /usr/local/ /usr/local/lib/ /usr/local/lib/other/ /usr/local/lib/other/o=O /usr/local/lib/zz=Z',
    'rmdir /p/node_modules => ok :: // /p/ /p/a/ /p/a/f=F /p/ro/ /p/ro/g=G /p/z=Z /usr/ /usr/local/ /usr/local/lib/ /usr/local/lib/other/ /usr/local/lib/other/o=O /usr/local/lib/zz=Z',
    'promises.rmdir /p/node_modules => ok :: // /p/ /p/a/ /p/a/f=F /p/ro/ /p/ro/g=G /p/z=Z /usr/ /usr/local/ /usr/local/lib/ /usr/local/lib/other/ /usr/local/lib/other/o=O /usr/local/lib/zz=Z',
    'rm /p => ok :: // /usr/ /usr/local/ /usr/local/lib/ /usr/local/lib/other/ /usr/local/lib/other/o=O /usr/local/lib/zz=Z',
    'promises.rm /p => ok :: // /usr/ /usr/local/ /usr/local/lib/ /usr/local/lib/other/ /usr/local/lib/other/o=O /usr/local/lib/zz=Z',
    'rmdir /p => ok :: // /usr/ /usr/local/ /usr/local/lib/ /usr/local/lib/other/ /usr/local/lib/other/o=O /usr/local/lib/zz=Z',
    'promises.rmdir /p => ok :: // /usr/ /usr/local/ /usr/local/lib/ /usr/local/lib/other/ /usr/local/lib/other/o=O /usr/local/lib/zz=Z',
  ],
  replica: [
    'commits rm => ok failed=false live: // /keep=/keep :: // /keep=/keep',
    'commits promises.rm => ok failed=false live: // /keep=/keep :: // /keep=/keep',
    'commit fails rm => ok failed=true live: // /keep=/keep :: // /keep=/keep /p/ /p/a/ /p/a/f=/p/a/f /p/b/ /p/b/c/ /p/b/c/d=/p/b/c/d /p/e=/p/e',
    'commit fails promises.rm => ok failed=true live: // /keep=/keep :: // /keep=/keep /p/ /p/a/ /p/a/f=/p/a/f /p/b/ /p/b/c/ /p/b/c/d=/p/b/c/d /p/e=/p/e',
    "closed rm => EPERM|unlink|/p/a/f|EPERM: operation not permitted, unlink '/p/a/f' failed=- live: // /keep=/keep /p/ /p/a/ /p/a/f=/p/a/f /p/b/ /p/b/c/ /p/b/c/d=/p/b/c/d /p/e=/p/e :: // /keep=/keep /p/ /p/a/ /p/a/f=/p/a/f /p/b/ /p/b/c/ /p/b/c/d=/p/b/c/d /p/e=/p/e",
    "closed promises.rm => EPERM|unlink|/p/a/f|EPERM: operation not permitted, unlink '/p/a/f' failed=- live: // /keep=/keep /p/ /p/a/ /p/a/f=/p/a/f /p/b/ /p/b/c/ /p/b/c/d=/p/b/c/d /p/e=/p/e :: // /keep=/keep /p/ /p/a/ /p/a/f=/p/a/f /p/b/ /p/b/c/ /p/b/c/d=/p/b/c/d /p/e=/p/e",
  ],
};
