/**
 * ADR-0628, the npm image mirror on the Workbench guest's own stack: guest view →
 * `ProjectTerminalFsSync` → sync-RPC relay (± the mirrors) → the owner's handlers →
 * `createNoCoiProjectFs(authority).fs` with the real npm 11.21.3 image mounted by
 * `createProjectNpm` → store. Under the image's owned root a guest reading through the mirror sees
 * what one asking the owner sees, and asks the owner nothing.
 */
import { loadBuiltin } from '@riftydev/io';
import { SyncRpcFsSync, installRuntimeJsFsHandlers } from '@riftydev/runtime-js';
import type { FsSync } from '@riftydev/vfs';
import {
  LinkResolvingFsSync,
  MemoryFsSync,
  mirrorBuffer,
  mirrorReads,
  resetSyncMirror,
} from '@riftydev/vfs/internal';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildNpmImage } from '../../../../tools/publishing/npm-image.mjs';
import { createGuestLayout, guestPrivateRoot } from './guest-layout.ts';
import { adoptGuestVfsMirrors, guestMirrorReads } from './guest-vfs-mirror.ts';
import { installNodeEntryRemoteFs } from './node-entry-remote-fs.ts';
import { NPM_IMAGE_MIRROR_ROOT, createProjectNpm } from './owner-npm-image.ts';
import { createOwnerVfsAuthorityComposition } from './owner-vfs-authority.ts';
import { ProjectTerminalFsSync } from './project-terminal-namespace.ts';

afterEach(() => resetSyncMirror());

const enc = new TextEncoder();
const PROJECT = '/w/a/tree';
const OTHER = '/w/b/tree';
const PUBLIC = '/home/project';
const ROOT = NPM_IMAGE_MIRROR_ROOT;
const METADATA = [
  'existsSync',
  'statSync',
  'statSyncOrNull',
  'lstatSync',
  'readdirSync',
  'readlinkSync',
  'realpathSync',
] as const;
const RPC_METADATA = new Set([
  'fs.exists',
  'fs.stat',
  'fs.statOrNull',
  'fs.lstat',
  'fs.readdir',
  'fs.readlink',
  'fs.realpath',
]);

let imageUrl: string;
beforeAll(() => {
  imageUrl = `data:application/octet-stream;base64,${buildNpmImage().toString('base64')}`;
});

/** The owner as `runWorkbenchOwner` composes it: one mirror buffer made at start. */
function owner() {
  const store = new MemoryFsSync();
  store.mkdirSync(PROJECT, { recursive: true });
  store.mkdirSync(OTHER, { recursive: true });
  const { authority } = createOwnerVfsAuthorityComposition(store, {
    initialRoots: ['/', '/.rifty'],
  });
  const buffer = mirrorBuffer();
  let terminalFs: FsSync = authority;
  const registry = new Map<
    string,
    { handler: (p: unknown) => unknown; decode?: (p: Uint8Array) => unknown }
  >();
  installRuntimeJsFsHandlers(
    {
      register: (
        method: string,
        handler: (p: unknown) => unknown,
        options?: { decodeBinaryRequest?: (p: Uint8Array) => unknown },
      ) => registry.set(method, { handler, decode: options?.decodeBinaryRequest }),
    } as never,
    () => terminalFs,
  );
  const metadataRpcs = new Map<FsSync, number>();
  // As the transport: payloads and replies cross as JSON.
  const handle = (from: FsSync, method: string, payload: unknown, binary: boolean): unknown => {
    const entry = registry.get(method);
    if (entry === undefined) throw new Error(`missing handler: ${method}`);
    if (RPC_METADATA.has(method)) metadataRpcs.set(from, (metadataRpcs.get(from) ?? 0) + 1);
    try {
      const reply = entry.handler(
        binary && entry.decode ? entry.decode(payload as Uint8Array) : payload,
      );
      return reply === undefined ? undefined : JSON.parse(JSON.stringify(reply));
    } catch (error) {
      const { name, message, code, path } = error as Error & { code?: string; path?: string };
      throw Object.assign(new Error(message), { name, code, path });
    }
  };
  const relay = (from: () => FsSync) =>
    new SyncRpcFsSync(
      (method, payload) => handle(from(), method, payload, false),
      (method, payload) => handle(from(), method, payload, true),
    );
  /** Open `root` as the active project, as the owner runtime does (`mirrored`: `mirrorSupported()`). */
  function open(root: string, mirrored = true) {
    const npm = createProjectNpm({
      authority,
      root,
      url: imageUrl,
      registry: undefined,
      serialize: (_signal, mount) => mount(),
      mirror: mirrored ? buffer : null,
    });
    terminalFs = npm.fs;
    return {
      npm,
      base: guestPrivateRoot(root),
      close() {
        npm.close();
        terminalFs = authority;
      },
    };
  }
  /** One guest process: the guest view it reads through, with or without the mirror. */
  function guest(root: string, withMirror: boolean): FsSync {
    let view: FsSync | null = null;
    const rpc = relay(() => view as FsSync);
    const inner = withMirror ? mirrorReads(rpc, buffer) : rpc;
    view = new LinkResolvingFsSync(
      new ProjectTerminalFsSync(inner, createGuestLayout(PUBLIC, root, true)),
    );
    return view;
  }
  return {
    store,
    open,
    guest,
    /** Metadata calls `guest` sent to the owner so far. */
    metadataRpcs: (guest: FsSync) => metadataRpcs.get(guest) ?? 0,
  };
}

function outcome(call: () => unknown): unknown {
  try {
    return { value: JSON.parse(JSON.stringify(call() ?? null)) };
  } catch (error) {
    const { name, message, code, path } = error as Error & { code?: string; path?: string };
    return { name, message, code, path };
  }
}

/** Every guest path of the image under the root; beside each a miss, and under a file ENOTDIR. */
function probes(o: ReturnType<typeof owner>, root: string): string[] {
  const reader = o.guest(root, false);
  const out: string[] = [];
  const visit = (path: string) => {
    out.push(path);
    if (path !== ROOT) out.push(`${path}.missing`);
    const stat = reader.lstatSync(path);
    if (stat.isDirectory) {
      out.push(`${path}/missing`);
      for (const entry of reader.readdirSync(path)) visit(`${path}/${entry.name}`);
    } else if (!stat.isSymbolicLink) out.push(`${path}/x`);
  };
  visit(ROOT);
  return out;
}

// The six parents the overlay merges, the image's other roots, and paths outside: the owner's.
const OUTSIDE = [
  '/',
  '/usr',
  '/usr/local',
  '/usr/local/bin',
  '/usr/local/bin/npm',
  '/usr/local/bin/npx',
  '/usr/local/lib',
  '/usr/local/lib/node_modules',
  '/usr/local/lib/node_modules/g',
  `${ROOT}.missing`,
  PUBLIC,
  `${PUBLIC}/package.json`,
  '/tmp',
  '/home/rifty',
];

function expectSameAnswers(rpc: FsSync, mirrored: FsSync, paths: readonly string[]) {
  for (const path of paths) {
    for (const call of METADATA) {
      expect(
        outcome(() => mirrored[call](path)),
        `${call} ${path}`,
      ).toStrictEqual(outcome(() => rpc[call](path)));
    }
  }
}

describe('npm image metadata through the owner-published mirror (ADR-0628)', () => {
  it('answers every path of the image as the owner, misses beside each, asking the owner nothing there', async () => {
    const o = owner();
    const project = o.open(PROJECT);
    await project.npm.prepare(new AbortController().signal);
    const rpc = o.guest(PROJECT, false);
    const mirrored = o.guest(PROJECT, true);
    const all = probes(o, PROJECT);
    expect(all.length).toBeGreaterThan(2000);
    // A guest's first call checks its `/usr/local` mount root (outside the image root) once.
    mirrored.existsSync(ROOT);
    for (const path of all) {
      for (const call of METADATA) {
        const expected = outcome(() => rpc[call](path));
        const before = o.metadataRpcs(mirrored);
        expect(
          outcome(() => mirrored[call](path)),
          `${call} ${path}`,
        ).toStrictEqual(expected);
        expect(o.metadataRpcs(mirrored) - before, `asked: ${call} ${path}`).toBe(0);
      }
    }
    expectSameAnswers(rpc, mirrored, OUTSIDE);
  }, 120_000);

  it('nothing a guest does changes the image: writes under the root are EROFS, answers unchanged', async () => {
    const o = owner();
    const project = o.open(PROJECT);
    await project.npm.prepare(new AbortController().signal);
    const rpc = o.guest(PROJECT, false);
    const mirrored = o.guest(PROJECT, true);
    const file = `${ROOT}/package.json`;
    mirrored.mkdirSync(`${PUBLIC}/src`, { recursive: true });
    mirrored.writeFileSync(`${PUBLIC}/src/a`, enc.encode('a'));
    const attempts: Record<string, () => void> = {
      overwrite: () => mirrored.writeFileSync(file, enc.encode('x')),
      create: () => mirrored.writeFileSync(`${ROOT}/new`, enc.encode('x')),
      mkdir: () => mirrored.mkdirSync(`${ROOT}/d`, {}),
      rm: () => mirrored.rmSync(file, {}),
      rmTree: () => mirrored.rmSync(`${ROOT}/lib`, { recursive: true }),
      // Another store: Node's rename across devices.
      renameFrom: () => mirrored.renameSync(file, `${PUBLIC}/p.json`),
      renameTo: () => mirrored.renameSync(`${PUBLIC}/src/a`, `${ROOT}/a`),
      symlink: () => mirrored.symlinkSync('x', `${ROOT}/l`),
      chmod: () => mirrored.chmodSync(file, 0o777),
      utimes: () => mirrored.utimes(file, 1, 1),
      copyTo: () => mirrored.copyFileSync(`${PUBLIC}/src/a`, file),
      cpTo: () => mirrored.cpSync(`${PUBLIC}/src`, `${ROOT}/src`, { recursive: true }),
    };
    for (const [name, attempt] of Object.entries(attempts)) {
      expect(outcome(attempt), name).toMatchObject({
        code: name === 'renameFrom' || name === 'renameTo' ? 'EXDEV' : 'EROFS',
      });
    }
    expectSameAnswers(rpc, mirrored, probes(o, PROJECT));
  }, 120_000);

  it('before the mount, after the project closes and while the next mounts, guests ask the owner', async () => {
    const o = owner();
    const first = o.open(PROJECT);
    const early = o.guest(PROJECT, true);
    const rpc = o.guest(PROJECT, false);
    const asked = () => o.metadataRpcs(early);
    let before = asked();
    expect(early.existsSync(`${ROOT}/package.json`)).toBe(false);
    expect(asked()).toBeGreaterThan(before);
    await first.npm.prepare(new AbortController().signal);
    before = asked();
    expect(early.statSync(`${ROOT}/package.json`).isFile).toBe(true);
    expect(asked(), 'a guest attached before the mount reads locally after it').toBe(before);
    first.close();
    before = asked();
    expectSameAnswers(rpc, early, [`${ROOT}/package.json`, `${ROOT}/missing`]);
    expect(asked()).toBeGreaterThan(before);
    const next = o.open(OTHER);
    before = asked();
    early.existsSync(`${ROOT}/package.json`);
    expect(asked()).toBeGreaterThan(before);
    await next.npm.prepare(new AbortController().signal);
    const fresh = o.guest(OTHER, true);
    expectSameAnswers(o.guest(OTHER, false), fresh, probes(o, OTHER));
    // The closed project's guest maps into the closed project: those paths are the owner's.
    before = asked();
    expectSameAnswers(rpc, early, [`${ROOT}/package.json`]);
    expect(asked()).toBeGreaterThan(before);
  }, 120_000);

  it('a failed or aborted image fetch, or a close during the fetch, leaves no mirror', async () => {
    const o = owner();
    const aborted = o.open(PROJECT);
    const abort = new AbortController();
    abort.abort();
    await expect(aborted.npm.prepare(abort.signal)).rejects.toThrow();
    const guest = o.guest(PROJECT, true);
    let before = o.metadataRpcs(guest);
    expect(guest.existsSync(`${ROOT}/package.json`)).toBe(false);
    expect(o.metadataRpcs(guest)).toBeGreaterThan(before);
    aborted.close();
    const late = o.open(PROJECT);
    const pending = late.npm.prepare(new AbortController().signal);
    late.close();
    await pending;
    before = o.metadataRpcs(guest);
    guest.existsSync(`${ROOT}/package.json`);
    expect(o.metadataRpcs(guest), 'closed before the mount finished').toBeGreaterThan(before);
  });

  it('a host without mirror support publishes nothing: guests ask the owner, answers unchanged', async () => {
    const o = owner();
    const project = o.open(PROJECT, false);
    await project.npm.prepare(new AbortController().signal);
    const guest = o.guest(PROJECT, true);
    guest.existsSync(ROOT);
    const before = o.metadataRpcs(guest);
    expectSameAnswers(o.guest(PROJECT, false), guest, [
      ROOT,
      `${ROOT}/package.json`,
      `${ROOT}/missing`,
    ]);
    expect(o.metadataRpcs(guest) - before).toBe(3 * METADATA.length);
  });

  it('a guest realm holds the buffers nowhere a guest value reaches', () => {
    const buffer = new SharedArrayBuffer(1 << 16);
    adoptGuestVfsMirrors({ vfsMirrors: [buffer] } as never);
    // Adopted once, before guest code: a later spec cannot replace them.
    adoptGuestVfsMirrors({ vfsMirrors: [new SharedArrayBuffer(8)] } as never);
    const relay = new SyncRpcFsSync(
      () => null,
      () => null,
    );
    expect(guestMirrorReads(relay)).not.toBe(relay);
    installNodeEntryRemoteFs(
      () => null,
      () => null,
      PROJECT,
      PUBLIC,
      true,
    );
    const roots = [globalThis, loadBuiltin('fs'), globalThis.process];
    expect(reachesBuffer(roots, buffer)).toBe(false);
    // The walk would see a buffer a guest could reach.
    const leak = { deep: [{ view: new Int32Array(buffer) }] };
    expect(reachesBuffer([{ leak }], buffer)).toBe(true);
    expect(Object.keys(globalThis).filter((key) => /mirror|SharedVfs/i.test(key))).toEqual([]);
  });
});

/** Every object reachable from `roots` by own property values and prototypes (no getters run). */
function reachesBuffer(roots: readonly unknown[], buffer: SharedArrayBuffer): boolean {
  const seen = new Set<unknown>();
  const queue = [...roots];
  while (queue.length > 0) {
    const value = queue.pop();
    if ((typeof value !== 'object' && typeof value !== 'function') || value === null) continue;
    if (seen.has(value)) continue;
    seen.add(value);
    if (value === buffer) return true;
    if (ArrayBuffer.isView(value) && value.buffer === buffer) return true;
    try {
      if (value instanceof Map)
        for (const entry of Map.prototype.entries.call(value)) queue.push(...entry);
      if (value instanceof Set)
        for (const entry of Set.prototype.values.call(value)) queue.push(entry);
    } catch {
      // A prototype impostor holds no entries of its own.
    }
    queue.push(Object.getPrototypeOf(value));
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
      if (descriptor !== undefined && 'value' in descriptor) queue.push(descriptor.value);
    }
  }
  return false;
}
