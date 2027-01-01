/**
 * ADR-0628, the npm image mirror on the Workbench guest's own stack: guest view →
 * `ProjectTerminalFsSync` → sync-RPC relay (± the mirrors) → the owner's handlers →
 * `createNoCoiProjectFs(authority).fs` with the real npm 11.21.3 image mounted by
 * `createProjectNpm` → store. Under the image's owned root a guest reading through the mirror sees
 * what one asking the owner sees, and asks the owner nothing.
 */
import { SyncRpcFsSync, installRuntimeJsFsHandlers } from '@riftydev/runtime-js';
import type { FsSync } from '@riftydev/vfs';
import {
  LinkResolvingFsSync,
  MemoryFsSync,
  mirrorBuffer,
  mirrorReads,
  resetSyncMirror,
} from '@riftydev/vfs/internal';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildNpmImage } from '../../../../tools/publishing/npm-image.mjs';
import { createGuestLayout, guestPrivateRoot } from './guest-layout.ts';
import { adoptGuestVfsMirrors, guestMirrorReads } from './guest-vfs-mirror.ts';
import { NPM_IMAGE_MIRROR_ROOT, createProjectNpm } from './owner-npm-image.ts';
import { createOwnerVfsAuthorityComposition } from './owner-vfs-authority.ts';
import { ProjectTerminalFsSync } from './project-terminal-namespace.ts';

afterEach(() => resetSyncMirror());

const enc = new TextEncoder();
const PROJECT = '/w/a/tree';
const OTHER = '/w/b/tree';
const PUBLIC = '/home/project';
/** One reply's bytes (`fs-rpc-protocol.ts`). */
const FS_RPC_CHUNK = 256 * 1024;
const ROOT = NPM_IMAGE_MIRROR_ROOT;
const CALLS = [
  'existsSync',
  'statSync',
  'statSyncOrNull',
  'lstatSync',
  'readdirSync',
  'readlinkSync',
  'realpathSync',
  'readFileBytesSync',
] as const;
const RPC_READS = new Set([
  'fs.exists',
  'fs.stat',
  'fs.statOrNull',
  'fs.lstat',
  'fs.readdir',
  'fs.readlink',
  'fs.realpath',
  'fs.readFileHead',
  'fs.readChunk',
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
  const reads = new Map<FsSync, number>();
  // As the transport: payloads and replies cross as JSON, bytes as bytes.
  const handle = (from: FsSync, method: string, payload: unknown, binary: boolean): unknown => {
    const entry = registry.get(method);
    if (entry === undefined) throw new Error(`missing handler: ${method}`);
    if (RPC_READS.has(method)) reads.set(from, (reads.get(from) ?? 0) + 1);
    try {
      const reply = entry.handler(
        binary && entry.decode ? entry.decode(payload as Uint8Array) : payload,
      );
      if (reply instanceof Uint8Array) return new Uint8Array(reply);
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
  function open(root: string, mirrored = true, url = imageUrl) {
    const npm = createProjectNpm({
      authority,
      root,
      url,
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
    /** Metadata calls and file reads `guest` sent to the owner so far. */
    reads: (guest: FsSync) => reads.get(guest) ?? 0,
  };
}

function outcome(call: () => unknown): unknown {
  try {
    const value = call() ?? null;
    // One string per file: the image is 13 MB.
    if (value instanceof Uint8Array) return { bytes: Buffer.from(value).toString('latin1') };
    return { value: JSON.parse(JSON.stringify(value)) };
  } catch (error) {
    const { name, message, code, path } = error as Error & { code?: string; path?: string };
    return { name, message, code, path };
  }
}

/** Every guest path of the image under the root; beside each a miss, under a file ENOTDIR, under a link through it. */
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
    } else if (stat.isSymbolicLink) out.push(`${path}/x`);
    else out.push(`${path}/x`, `${path}/x/y`);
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
    for (const call of CALLS) {
      expect(
        outcome(() => mirrored[call](path)),
        `${call} ${path}`,
      ).toStrictEqual(outcome(() => rpc[call](path)));
    }
  }
}

describe('npm image metadata and file bytes through the owner-published mirror (ADR-0628)', () => {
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
      for (const call of CALLS) {
        const expected = outcome(() => rpc[call](path));
        const before = o.reads(mirrored);
        expect(
          outcome(() => mirrored[call](path)),
          `${call} ${path}`,
        ).toStrictEqual(expected);
        expect(o.reads(mirrored) - before, `asked: ${call} ${path}`).toBe(0);
      }
    }
    expectSameAnswers(rpc, mirrored, OUTSIDE);
  }, 120_000);

  it('every file of the image read once, whole: a request per 256 KiB piece at the owner, 0 with the mirror', async () => {
    const o = owner();
    const project = o.open(PROJECT);
    await project.npm.prepare(new AbortController().signal);
    const rpc = o.guest(PROJECT, false);
    const mirrored = o.guest(PROJECT, true);
    const files = probes(o, PROJECT).filter(
      (path) => rpc.statSyncOrNull(path)?.isFile === true && !rpc.lstatSync(path).isSymbolicLink,
    );
    expect(files.length).toBeGreaterThan(1000);
    // The head carries the first piece; an empty file is one request too.
    const pieces = files.reduce(
      (sum, path) => sum + Math.max(1, Math.ceil((rpc.statSync(path).size ?? 0) / FS_RPC_CHUNK)),
      0,
    );
    for (const guest of [rpc, mirrored]) guest.existsSync(ROOT);
    const readAll = (guest: FsSync) => {
      const before = o.reads(guest);
      const bytes = files.map((path) => guest.readFileBytesSync(path));
      return { requests: o.reads(guest) - before, bytes };
    };
    const asked = readAll(rpc);
    const local = readAll(mirrored);
    expect({ asked: asked.requests, local: local.requests }).toEqual({ asked: pieces, local: 0 });
    for (const [i, path] of files.entries())
      expect(Buffer.compare(asked.bytes[i] as Uint8Array, local.bytes[i] as Uint8Array), path).toBe(
        0,
      );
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
      openWrite: () => mirrored.openFileSync(file).writeRangeSync(enc.encode('x'), 0),
      openTruncate: () => mirrored.openFileSync(file).truncateSync(0),
      openChmod: () => mirrored.openFileSync(file).chmodSync(0o777),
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
    const asked = () => o.reads(early);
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

  it('a closed project fetches nothing; a fetch that fails, or aborts or closes after it started, leaves no mirror; the next prepare covers', async () => {
    const o = owner();
    const guest = o.guest(PROJECT, true);
    const ownerAnswers = (label: string) => {
      const before = o.reads(guest);
      guest.existsSync(`${ROOT}/package.json`);
      expect(o.reads(guest), label).toBeGreaterThan(before);
    };
    // The network boundary, passed through: `onFetch` runs once the request is on its way.
    const realFetch = globalThis.fetch;
    let fetches = 0;
    let onFetch = () => {};
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((...args) => {
      fetches++;
      const response = realFetch(...args);
      onFetch();
      return response;
    });
    try {
      const shut = o.open(PROJECT);
      shut.close();
      await expect(shut.npm.prepare(new AbortController().signal)).rejects.toThrow(
        'npm image: project closed',
      );
      expect(fetches, 'a closed project fetches nothing').toBe(0);
      const project = o.open(PROJECT);
      const early = new AbortController();
      early.abort();
      await expect(project.npm.prepare(early.signal)).rejects.toThrow();
      ownerAnswers('aborted before the fetch');
      const inFlight = new AbortController();
      onFetch = () => inFlight.abort();
      await expect(project.npm.prepare(inFlight.signal)).rejects.toThrow();
      expect(fetches, 'aborted after the request started').toBe(1);
      ownerAnswers('aborted in flight');
      onFetch = () => {};
      await project.npm.prepare(new AbortController().signal);
      const before = o.reads(guest);
      expect(guest.statSync(`${ROOT}/package.json`).isFile).toBe(true);
      expect(o.reads(guest), 'the next prepare covers').toBe(before);
      project.close();
      // A corrupt image: the fetch rejects after its bytes arrive.
      const broken = o.open(PROJECT, true, 'data:application/octet-stream;base64,AAAA');
      await expect(broken.npm.prepare(new AbortController().signal)).rejects.toThrow();
      ownerAnswers('a failed fetch');
      broken.close();
      const late = o.open(PROJECT);
      onFetch = () => late.close();
      const fetched = fetches;
      await late.npm.prepare(new AbortController().signal);
      expect(fetches, 'closed after the request started').toBe(fetched + 1);
      ownerAnswers('closed before the mount finished');
    } finally {
      spy.mockRestore();
    }
  });

  it('a host without mirror support publishes nothing: guests ask the owner, answers unchanged', async () => {
    const o = owner();
    const project = o.open(PROJECT, false);
    await project.npm.prepare(new AbortController().signal);
    const guest = o.guest(PROJECT, true);
    guest.existsSync(ROOT);
    const before = o.reads(guest);
    expectSameAnswers(o.guest(PROJECT, false), guest, [
      ROOT,
      `${ROOT}/package.json`,
      `${ROOT}/missing`,
    ]);
    expect(o.reads(guest) - before).toBe(3 * CALLS.length);
  });

  it("a guest realm adopts its spec's buffers once: a later spec cannot replace them", () => {
    const buffer = new SharedArrayBuffer(1 << 16);
    adoptGuestVfsMirrors({ vfsMirrors: [buffer] } as never);
    adoptGuestVfsMirrors({ vfsMirrors: [] } as never);
    const relay = new SyncRpcFsSync(
      () => null,
      () => null,
    );
    expect(guestMirrorReads(relay)).not.toBe(relay);
  });
});
