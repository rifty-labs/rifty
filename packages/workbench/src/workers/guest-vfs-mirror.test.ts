/**
 * ADR-0628 on the Workbench guest's own stack: guest view → `ProjectTerminalFsSync` → sync-RPC
 * relay (± the mirror) → the owner's handlers → owner authority (± npm image overlay) → mirror
 * publisher → store. A guest reading through the mirror sees what one asking the owner sees.
 */
import { loadBuiltin } from '@riftydev/io';
import { SyncRpcFsSync, installRuntimeJsFsHandlers } from '@riftydev/runtime-js';
import type { FsSync } from '@riftydev/vfs';
import {
  LinkResolvingFsSync,
  MemoryFsSync,
  ShmMirrorPublisher,
  dirname,
  mirrorReads,
  resetSyncMirror,
} from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it } from 'vitest';
import { createGuestLayout, guestPrivateRoot } from './guest-layout.ts';
import { adoptGuestVfsMirror, guestMirrorReads } from './guest-vfs-mirror.ts';
import { createNoCoiProjectFs } from './no-coi-project-fs.ts';
import { installNodeEntryRemoteFs } from './node-entry-remote-fs.ts';
import { npmMount } from './npm-image.ts';
import { createOwnerVfsAuthorityComposition } from './owner-vfs-authority.ts';
import { ProjectTerminalFsSync } from './project-terminal-namespace.ts';

afterEach(() => resetSyncMirror());

const enc = new TextEncoder();
const PROJECT = '/w/a/tree';
const OTHER = '/w/b/tree';
const PUBLIC = '/home/project';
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

function owner() {
  const store = new MemoryFsSync();
  store.mkdirSync(PROJECT, { recursive: true });
  store.mkdirSync(OTHER, { recursive: true });
  const mirror = new ShmMirrorPublisher(store);
  const { authority } = createOwnerVfsAuthorityComposition(mirror, {
    initialRoots: ['/', '/.rifty'],
  });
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
  const otherRpcs = new Map<FsSync, number>();
  // As the transport: payloads and replies cross as JSON.
  const handle = (from: FsSync, method: string, payload: unknown, binary: boolean): unknown => {
    const entry = registry.get(method);
    if (entry === undefined) throw new Error(`missing handler: ${method}`);
    const counts = RPC_METADATA.has(method) ? metadataRpcs : otherRpcs;
    counts.set(from, (counts.get(from) ?? 0) + 1);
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
  /** Open `root` as the active project, as the owner runtime does. */
  function open(root: string, npm: boolean) {
    const mounted = npm ? createNoCoiProjectFs(authority) : null;
    terminalFs = mounted?.fs ?? authority;
    mirror.cover(dirname(root), terminalFs);
    return {
      mountNpm() {
        const base = guestPrivateRoot(root);
        const image = new MemoryFsSync();
        image.mkdirSync(`${base}/usr/local/lib/node_modules/npm/bin`, { recursive: true });
        image.writeFileSync(
          `${base}/usr/local/lib/node_modules/npm/package.json`,
          enc.encode('{}'),
        );
        image.writeFileSync(
          `${base}/usr/local/lib/node_modules/npm/bin/npm-cli.js`,
          enc.encode(''),
        );
        image.mkdirSync(`${base}/usr/local/bin`, { recursive: true });
        image.symlinkSync('../lib/node_modules/npm/bin/npm-cli.js', `${base}/usr/local/bin/npm`);
        mounted?.mount(npmMount(authority, image, base));
        mirror.resync();
      },
      close() {
        mirror.uncover();
        terminalFs = authority;
      },
    };
  }
  /** A relay as a guest holds it, below its guest view (owner paths). */
  function ownerView(withMirror: boolean): FsSync {
    let view: FsSync | null = null;
    const rpc = relay(() => view as FsSync);
    view = withMirror ? mirrorReads(rpc, mirror.buffer) : rpc;
    return view;
  }
  /** One guest process: the guest view it reads through, with or without the mirror. */
  function guest(root: string, npm: boolean, withMirror: boolean) {
    let view: FsSync | null = null;
    const rpc = relay(() => view as FsSync);
    const inner = withMirror ? mirrorReads(rpc, mirror.buffer) : rpc;
    view = new LinkResolvingFsSync(
      new ProjectTerminalFsSync(inner, createGuestLayout(PUBLIC, root, npm)),
    );
    return view;
  }
  return {
    store,
    open,
    guest,
    ownerView,
    /** Metadata calls `guest` sent to the owner so far. */
    metadataRpcs: (guest: FsSync) => metadataRpcs.get(guest) ?? 0,
    /** Every other call (a mount root it creates, …) `guest` sent so far. */
    otherRpcs: (guest: FsSync) => otherRpcs.get(guest) ?? 0,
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

// Image paths first: a guest's first read (npm's entry) can come before anything creates the
// private root, while it is still the overlay's virtual parent.
const PROBES = [
  '/usr',
  '/usr/local',
  '/usr/local/bin',
  '/usr/local/bin/npm',
  '/usr/local/lib/node_modules',
  '/usr/local/lib/node_modules/npm/package.json',
  '/usr/local/lib/node_modules/g/index.js',
  '/usr/local/lib/node_modules/g/index.js/x',
  '/',
  '/home',
  PUBLIC,
  `${PUBLIC}/src`,
  `${PUBLIC}/src/a.js`,
  `${PUBLIC}/src/a.js/x`,
  `${PUBLIC}/link`,
  `${PUBLIC}/link/a.js`,
  `${PUBLIC}/loop`,
  `${PUBLIC}/loop/x`,
  `${PUBLIC}/up`,
  `${PUBLIC}/src/`,
  `${PUBLIC}/./src`,
  `${PUBLIC}/missing`,
  `${PUBLIC}/node_modules/.bin/tool`,
  '/tmp',
  '/tmp/t',
  '/home/rifty',
  '/home/rifty/.npmrc',
];

type Owner = ReturnType<typeof owner>;

/** The RPC guest reads first (creating what a read creates); reading the same, the mirror sends nothing else. */
function expectSameAnswers(o: Owner, rpc: FsSync, mirrored: FsSync, label: string) {
  const sent = o.otherRpcs(mirrored);
  for (const path of PROBES) {
    for (const call of METADATA) {
      const expected = outcome(() => rpc[call](path));
      expect(
        outcome(() => mirrored[call](path)),
        `${label}: ${call} ${path}`,
      ).toStrictEqual(expected);
    }
  }
  expect(o.otherRpcs(mirrored), `${label}: calls beyond metadata`).toBe(sent);
}

function writes(fs: FsSync, step: number) {
  fs.mkdirSync(`${PUBLIC}/src`, { recursive: true });
  fs.writeFileSync(`${PUBLIC}/src/a.js`, enc.encode(`step ${step}`));
  if (step === 0) {
    fs.symlinkSync('src', `${PUBLIC}/link`);
    fs.symlinkSync('loop', `${PUBLIC}/loop`);
    fs.symlinkSync('..', `${PUBLIC}/up`);
    fs.mkdirSync(`${PUBLIC}/node_modules/.bin`, { recursive: true });
    fs.symlinkSync('../t/cli.js', `${PUBLIC}/node_modules/.bin/tool`);
  }
  fs.mkdirSync('/tmp/t', { recursive: true });
  fs.writeFileSync('/home/rifty/.npmrc', enc.encode('x'));
  fs.renameSync('/tmp/t', '/tmp/u');
  fs.renameSync('/tmp/u', '/tmp/t');
  fs.rmSync(`${PUBLIC}/node_modules/t`, { recursive: true, force: true });
  fs.mkdirSync(`${PUBLIC}/node_modules/t`, { recursive: true });
}

describe('guest metadata through the owner-published mirror (ADR-0628)', () => {
  for (const npm of [false, true]) {
    it(`answers as the owner over RPC${npm ? ', across the npm image overlay' : ''}`, () => {
      const o = owner();
      const project = o.open(PROJECT, npm);
      const rpc = o.guest(PROJECT, npm, false);
      const mirrored = o.guest(PROJECT, npm, true);
      // Reads never turn the image's virtual parents into store directories (a false miss would:
      // the guest view creates a missing mount root).
      const imageParent = `${guestPrivateRoot(PROJECT)}/usr`;
      if (npm) {
        // Before any guest write the private root is the overlay's virtual parent.
        project.mountNpm();
        // Owner paths the guest view asks: the private root is shown, not listed in its parent.
        const [ownerRpc, ownerMirrored] = [o.ownerView(false), o.ownerView(true)];
        const base = guestPrivateRoot(PROJECT);
        for (const path of [
          dirname(PROJECT),
          base,
          `${base}/usr/local`,
          `${base}/usr/local/bin/npm`,
        ]) {
          for (const call of METADATA) {
            expect(
              outcome(() => ownerMirrored[call](path)),
              `${call} ${path}`,
            ).toStrictEqual(outcome(() => ownerRpc[call](path)));
          }
        }
        expectSameAnswers(o, rpc, mirrored, 'image mounted over a virtual private root');
        expect(o.store.existsSync(imageParent)).toBe(false);
      }
      writes(mirrored, 0);
      expectSameAnswers(o, rpc, mirrored, 'first writes');
      if (npm) {
        expect(o.store.existsSync(imageParent)).toBe(false);
        // A global install turns the image's virtual parents into store directories.
        mirrored.mkdirSync('/usr/local/lib/node_modules/g', { recursive: true });
        mirrored.writeFileSync('/usr/local/lib/node_modules/g/index.js', enc.encode('g'));
        expectSameAnswers(o, rpc, mirrored, 'global install');
      }
      writes(mirrored, 1);
      const [rpcBefore, mirroredBefore] = [o.metadataRpcs(rpc), o.metadataRpcs(mirrored)];
      expectSameAnswers(o, rpc, mirrored, 'after writes');
      const asked = o.metadataRpcs(mirrored) - mirroredBefore;
      // The mirror answers most; what stays: paths outside the project's container (`/`, `/usr`).
      expect(asked).toBeLessThan((o.metadataRpcs(rpc) - rpcBefore) / 4);
    });
  }

  it('a first global install over the virtual private root keeps the mirror answering', () => {
    const o = owner();
    o.open(PROJECT, true).mountNpm();
    const rpc = o.guest(PROJECT, true, false);
    const mirrored = o.guest(PROJECT, true, true);
    // Nothing has created the private root yet: the store call fails, the overlay creates the
    // parents and retries.
    mirrored.writeFileSync('/usr/local/bin/prog', enc.encode('#!'));
    mirrored.mkdirSync(`${PUBLIC}/src`, { recursive: true });
    const before = o.metadataRpcs(mirrored);
    expect(mirrored.statSync(`${PUBLIC}/src`).isDirectory).toBe(true);
    expect(mirrored.statSync('/usr/local/bin/prog').size).toBe(2);
    expect(o.metadataRpcs(mirrored), 'answered by the mirror').toBe(before);
    expectSameAnswers(o, rpc, mirrored, 'first global install');
  });

  it('a write one guest makes is what another guest reads once its call returns', () => {
    const o = owner();
    o.open(PROJECT, false);
    const writer = o.guest(PROJECT, false, true);
    const reader = o.guest(PROJECT, false, true);
    writer.mkdirSync(`${PUBLIC}/d`, { recursive: true });
    for (let i = 0; i < 50; i++) {
      writer.writeFileSync(`${PUBLIC}/d/f${i}`, enc.encode('x'.repeat(i)));
      expect(reader.statSync(`${PUBLIC}/d/f${i}`).size).toBe(i);
      expect(reader.readdirSync(`${PUBLIC}/d`)).toHaveLength(i === 0 ? 1 : 2);
      if (i === 0) continue;
      writer.rmSync(`${PUBLIC}/d/f${i - 1}`, {});
      expect(reader.existsSync(`${PUBLIC}/d/f${i - 1}`)).toBe(false);
      expect(reader.readdirSync(`${PUBLIC}/d`)).toHaveLength(1);
    }
  });

  it('after the project closes, and in the next project, a guest reads what the owner has', () => {
    const o = owner();
    const first = o.open(PROJECT, false);
    const rpc = o.guest(PROJECT, false, false);
    const stale = o.guest(PROJECT, false, true);
    writes(stale, 0);
    first.close();
    // The store changes behind the closed project's guests (a materializer, the next project).
    o.store.rmSync(`${PROJECT}/src`, { recursive: true });
    o.store.writeFileSync(`${PROJECT}/late`, enc.encode('late'));
    expectSameAnswers(o, rpc, stale, 'closed');
    const before = o.metadataRpcs(stale);
    expect(stale.existsSync(`${PUBLIC}/late`)).toBe(true);
    expect(o.metadataRpcs(stale)).toBeGreaterThan(before);
    o.open(OTHER, false);
    const next = o.guest(OTHER, false, true);
    writes(next, 0);
    expectSameAnswers(o, o.guest(OTHER, false, false), next, 'next project');
    expectSameAnswers(o, rpc, stale, 'old project while the next one is open');
  });

  it('a guest realm holds the buffer nowhere a guest value reaches', () => {
    const buffer = new SharedArrayBuffer(1 << 16);
    adoptGuestVfsMirror({ vfsMirror: buffer } as never);
    // Adopted once, before guest code: a later spec cannot replace it.
    adoptGuestVfsMirror({ vfsMirror: new SharedArrayBuffer(8) } as never);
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
