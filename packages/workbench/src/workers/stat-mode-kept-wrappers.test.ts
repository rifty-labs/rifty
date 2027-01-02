/**
 * `FsStat.modeKept` (B39) reaches `which` and `command -v` through every `FsSync` wrapper: over the
 * OPFS per-file layout after a reload (a launcher reads 0o644) they search as a start does, as before
 * B39. A new implementation of `FsSync` in the sources (a class or an object with a member
 * `openFileSync`, or a class that extends a `…FsSync`) is not in the list below: put it there, with its
 * view. Not seen: an object without that member (a spread, `Object.create`, a `Proxy`) or given it by
 * assignment, a class that extends one under another name.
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
import ts from 'typescript';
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

/** Each implementation of `FsSync` in the sources, by file: a store, or a wrapper as its view of one. */
const IMPLEMENTATIONS: Record<string, ('store' | ((store: FsSync) => FsSync))[]> = {
  'packages/vfs/src/layered-fs-sync.ts': ['store'],
  'packages/vfs/src/opfs-sync.ts': ['store'],
  'packages/vfs/src/sync-mirror.ts': ['store', copyOnReadFs],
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
/** Not a class of its own: the store's object with its reads answered from shared memory (ADR-0628). */
const MIRROR: typeof IMPLEMENTATIONS = {
  'packages/vfs/src/mirror/client.ts': [
    (store) => {
      const buffer = mirrorBuffer();
      new ShmMirrorPublisher(store, { buffer }).cover('/p');
      return mirrorReads(new OpfsFsSync({} as FileSystemDirectoryHandle), buffer); // an empty owner: the mirror answers
    },
  ],
};
const ROOT = fileURLToPath(new URL('../../../..', import.meta.url));
/** The implementations of `FsSync` in a source text, however they are written. */
function implementations(text: string, file = 'source.ts'): number {
  let count = 0;
  const own = ({ name }: ts.ClassElement | ts.ObjectLiteralElementLike) =>
    name !== undefined &&
    (ts.isIdentifier(name) || ts.isStringLiteral(name)) &&
    name.text === 'openFileSync';
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node) && node.properties.some(own)) count++;
    if (ts.isClassLike(node)) {
      const parents = node.heritageClauses?.find((of) => of.token === ts.SyntaxKind.ExtendsKeyword);
      const parent = parents?.types[0]?.expression;
      if (node.members.some(own) || /FsSync$/u.test(parent?.getText() ?? '')) count++;
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  return count;
}
function sources(): Record<string, number> {
  const found: Record<string, number> = {};
  for (const group of ['packages', 'apps'])
    for (const owner of readdirSync(join(ROOT, group))) {
      let names: string[] = [];
      try {
        names = readdirSync(join(ROOT, group, owner, 'src'), { recursive: true }) as string[];
      } catch {}
      for (const name of names) {
        if (!/\.tsx?$/.test(name) || /\.test\.|\.test-|fixtures\//.test(name)) continue;
        const file = `${group}/${owner}/src/${name}`;
        const text = readFileSync(join(ROOT, file), 'utf8');
        const count = /openFileSync|FsSync/u.test(text) ? implementations(text, file) : 0;
        if (count > 0) found[file] = count;
      }
    }
  return found;
}

describe('FsStat.modeKept through every FsSync', () => {
  it('each implementation is in the list', () => {
    const listed = Object.entries(IMPLEMENTATIONS).map(([file, all]) => [file, all.length]);
    expect(sources()).toEqual(Object.fromEntries(listed));
  });

  it.each([
    ['class A { openFileSync(path) { return f; } }', 1],
    [
      'class A { public override openFileSync(path = cwd()): OpenFile | undefined { return f; } }',
      1,
    ],
    ['class A { readonly openFileSync = store.openFileSync.bind(store); }', 1],
    ['class A\n  extends MemoryFsSync\n  implements B {}', 1],
    ['const A = class<T extends B<C>> extends vfs.OpfsFsSync {};', 1],
    ['const a = { ...store, openFileSync }; const b = { openFileSync: (p) => f };', 2],
    ["class A extends MemoryFsSync { 'openFileSync'(p) { return f; } }", 1],
    ['const id = <T>(a: T): T => a; class A extends MemoryFsSync {}', 1], // not JSX
    ['interface A extends FsSync { openFileSync: (path: string) => OpenFile }', 0],
    [
      'function f<T extends MemoryFsSync>(a: T) { return a.openFileSync(p); } // extends OpfsFsSync',
      0,
    ],
  ])('sees %s: %i', (text, count) => {
    expect(implementations(text)).toBe(count);
  });

  for (const [file, views] of [...Object.entries(IMPLEMENTATIONS), ...Object.entries(MIRROR)])
    for (const view of views.filter((each) => each !== 'store'))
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
        stdout: {
          write: (chunk) => {
            stdout += Buffer.from(chunk as string).toString();
          },
        },
        stderr: { write: () => {} },
        spawn: () => Promise.reject(new Error('no program starts here')),
      });
      expect.soft([exit.code, stdout], line).toEqual([0, `${LAUNCHER}\n`]);
    }
  });
});
