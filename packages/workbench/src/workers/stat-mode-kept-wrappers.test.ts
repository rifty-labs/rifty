/**
 * `FsStat.modeKept` (B39) reaches `which` and `command -v` through every `FsSync` wrapper: over the
 * OPFS per-file layout after a reload (a launcher reads 0o644) they search as a start does, as before
 * B39. A new implementation of `FsSync` is not in the list below: put it there, with its view.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SyncRpcFsSync,
  installRemoteSyncFs,
  installRuntimeJsFsHandlers,
} from '@riftydev/runtime-js';
import { Shell } from '@riftydev/shell';
import { createShellChildCommands } from '@riftydev/shell/child-commands';
import { type FsSync, OpfsFsSync } from '@riftydev/vfs';
import {
  ShmMirrorPublisher,
  copyOnReadFs,
  linkView,
  mirrorBuffer,
  mirrorReads,
  resetSyncMirror,
} from '@riftydev/vfs/internal';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGuestLayout } from './guest-layout.ts';
import { createInstallClaimFs } from './install-claim-fs.ts';
import { createNoCoiProjectFs } from './no-coi-project-fs.ts';
import { followingOwnerAuthority } from './owner-vfs-authority-view.ts';
import { createOwnerVfsAuthority } from './owner-vfs-authority.ts';
import { ProjectTerminalFsSync } from './project-terminal-namespace.ts';

// The realm's reading: Node has no OPFS.
beforeEach(() => void vi.spyOn(OpfsFsSync, 'isSupported').mockReturnValue(true));
afterEach(() => {
  vi.restoreAllMocks();
  resetSyncMirror();
});

const LAUNCHER = '/p/node_modules/.bin/eslint';
/** The per-file layout as a reload leaves it: no mode given, 0o644. */
function files(): OpfsFsSync {
  const store = new OpfsFsSync({} as FileSystemDirectoryHandle);
  store.mkdirSync('/p/node_modules/.bin', { recursive: true });
  store.writeFileSync(LAUNCHER, new TextEncoder().encode('#!/usr/bin/env node\n'));
  return store;
}

/** A child realm's calls of the owner's handlers, requests and replies as they cross. */
function calls(owner: () => FsSync) {
  type Handler = (payload: unknown) => unknown;
  const handlers = new Map<string, [Handler, ((bytes: Uint8Array) => unknown) | undefined]>();
  const register = (
    method: string,
    handler: Handler,
    options?: { decodeBinaryRequest?: (bytes: Uint8Array) => unknown },
  ) => void handlers.set(method, [handler, options?.decodeBinaryRequest]);
  installRuntimeJsFsHandlers({ register } as never, owner);
  const wire = (value: unknown) =>
    value === undefined || value instanceof Uint8Array ? value : JSON.parse(JSON.stringify(value));
  return [
    (method: string, payload: unknown) => wire(handlers.get(method)![0](wire(payload))),
    (method: string, bytes: Uint8Array) => {
      const [handler, decode] = handlers.get(method)!;
      return wire(handler(decode!(bytes)));
    },
  ] as const;
}

/** Each implementation of `FsSync` in the sources: a store's own answer, or a wrapper's view of `files()`. */
const IMPLEMENTATIONS: Record<string, 'store' | ((store: FsSync) => FsSync)[]> = {
  'packages/vfs/src/layered-fs-sync.ts': 'store',
  'packages/vfs/src/opfs-sync.ts': 'store',
  // `MemoryFsSync` is a store, `copyOnReadFs` a wrapper.
  'packages/vfs/src/sync-mirror.ts': [copyOnReadFs],
  'packages/vfs/src/links.ts': [linkView],
  'packages/runtime-js/src/ipc/sync-rpc-fs.ts': [
    (store) => new SyncRpcFsSync(...(calls(() => store) as never as [never, never])),
  ],
  'packages/workbench/src/workers/install-claim-fs.ts': [(store) => createInstallClaimFs(store).fs],
  'packages/workbench/src/workers/no-coi-project-fs.ts': [
    (store) => createNoCoiProjectFs(store as never).fs,
  ],
  'packages/workbench/src/workers/owner-vfs-authority.ts': [
    (store) => createOwnerVfsAuthority(store),
  ],
  'packages/workbench/src/workers/owner-vfs-authority-view.ts': [
    (store) => {
      const authority = createOwnerVfsAuthority(store);
      return followingOwnerAuthority(authority, linkView(authority));
    },
  ],
  'packages/workbench/src/workers/project-terminal-namespace.ts': [
    (store) => new ProjectTerminalFsSync(store, createGuestLayout('/p', '/p')),
  ],
};
const ROOT = fileURLToPath(new URL('../../../..', import.meta.url));
function sources(having: RegExp): string[] {
  const found: string[] = [];
  for (const group of ['packages', 'apps'])
    for (const owner of readdirSync(join(ROOT, group))) {
      let names: string[] = [];
      try {
        names = readdirSync(join(ROOT, group, owner, 'src'), { recursive: true }) as string[];
      } catch {}
      for (const name of names) {
        if (!/\.tsx?$/.test(name) || /\.test\.|\.test-|fixtures\//.test(name)) continue;
        const file = `${group}/${owner}/src/${name}`;
        if (having.test(readFileSync(join(ROOT, file), 'utf8'))) found.push(file);
      }
    }
  return found.sort();
}

describe('FsStat.modeKept through every FsSync', () => {
  it('each implementation is in the list', () => {
    // `openFileSync`: required of an `FsSync`, no other type has it; the interface itself declares it.
    const own = sources(/^ *openFileSync(\(path: string\): OpenFile \{|: \()/mu);
    expect(own).toEqual(Object.keys(IMPLEMENTATIONS).sort());
  });

  for (const [file, views] of Object.entries(IMPLEMENTATIONS))
    for (const view of views === 'store' ? [] : views)
      it(`${file}: a launcher is found as before`, async () => {
        const fs = view(files());
        for (const stat of [
          fs.statSync(LAUNCHER),
          fs.lstatSync(LAUNCHER),
          fs.statSyncOrNull(LAUNCHER),
        ])
          expect.soft(stat?.modeKept).toBe(false);
        const typed = new Shell({ cwd: '/p', env: { PATH: '/usr/bin:/bin' }, fileSystem: fs });
        expect
          .soft(await typed.run('which eslint'))
          .toMatchObject({ exitCode: 0, stdout: `${LAUNCHER}\n` });
        const env = { PATH: '/p/node_modules/.bin:/usr/bin:/bin' };
        const sh = new Shell({ cwd: '/p', env, fileSystem: fs, binSh: true, shName: 'sh' });
        expect
          .soft(await sh.run('command -v eslint'))
          .toMatchObject({ exitCode: 0, stdout: `${LAUNCHER}\n` });
      });

  // By the packages' public entries alone: an embedder's Worker over an owner with `initBackend()`'s layout.
  it('a Worker with installRemoteSyncFs: its programs’ sh finds the launcher', async () => {
    const store = files();
    installRemoteSyncFs(...(calls(() => store) as never as [never, never]));
    const env = { PATH: '/p/node_modules/.bin:/usr/bin:/bin' };
    for (const line of ['which eslint', 'command -v eslint']) {
      const at = { cwd: '/p', env, programs: [] };
      const found = createShellChildCommands().lookup('sh', ['-c', line], at);
      if (found.kind !== 'program') throw new Error(found.kind);
      let stdout = '';
      const exit = await found.run({
        ...at,
        stdout: { write: (chunk) => void (stdout += Buffer.from(chunk as string).toString()) },
        stderr: { write: () => {} },
        spawn: () => Promise.reject(new Error('no program starts here')),
      });
      expect.soft([exit.code, stdout], line).toEqual([0, `${LAUNCHER}\n`]);
    }
  });

  // The exception: the mirror's records are numbers, the field is not among them. Safe: what it
  // mirrors is the npm image alone (`image.fs`), a tree in memory that keeps its modes. Another
  // publisher reddens the second row.
  it('declared: mirrorReads drops it', () => {
    const store = files();
    const buffer = mirrorBuffer();
    new ShmMirrorPublisher(store, { buffer }).cover('/p');
    expect(mirrorReads(store, buffer).statSync(LAUNCHER)).not.toHaveProperty('modeKept');
  });
  it('declared: only the npm image is mirrored', () => {
    expect(sources(/new ShmMirrorPublisher\(/u)).toEqual([
      'packages/workbench/src/workers/owner-npm-image.ts',
    ]);
  });
});
