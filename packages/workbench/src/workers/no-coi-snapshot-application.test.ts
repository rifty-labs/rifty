import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { TARBALL_CACHE_ROOT } from '@riftydev/npm-client';
import { createMemoryFs } from '@riftydev/vfs/internal';
import { afterEach, expect, it, vi } from 'vitest';
import { projectDependencySnapshotTier } from '../glue/dep-snapshot-runtime-tier.ts';
import { parseDepSnapshot, serializeDepSnapshot } from '../glue/dep-snapshot.ts';
import { workspaceArchiveFileBytes } from '../glue/workspace-archive.ts';
import { applyNoCoiSnapshot } from './no-coi-snapshot-application.ts';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function bakedVite() {
  return parseDepSnapshot(
    gunzipSync(
      readFileSync(
        new URL(
          '../../../../apps/playground/public/snapshots/vite-node-modules.json.gz',
          import.meta.url,
        ),
      ),
    ).toString('utf8'),
  );
}

function serveSnapshot(bytes: Uint8Array) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(bytes.slice())),
  );
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

it('applies a COI-identity snapshot with one replay-cache verification and the no-COI projection', async () => {
  // The baked `vite` starter is no-COI; its COI projection rewrites the lock and
  // esbuild facade, so applying it must project back exactly once.
  const noCoi = bakedVite();
  const coi = projectDependencySnapshotTier(noCoi, 'coi');
  expect(coi.lockfile).not.toBe(noCoi.lockfile);
  expect(coi.tarballCache.files.length).toBeGreaterThan(0);
  const bytes = new TextEncoder().encode(serializeDepSnapshot(coi));
  const replayLengths = new Set(
    coi.tarballCache.files.map((file) => workspaceArchiveFileBytes(file).byteLength),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(bytes)),
  );
  const digest = vi.spyOn(globalThis.crypto.subtle, 'digest');
  const { fsSync } = createMemoryFs();
  fsSync.mkdirSync('/project', { recursive: true });

  await applyNoCoiSnapshot(
    {
      cwd: '/project',
      snapshot: {
        snapshotId: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
        assetUrl: 'https://sdk.test/snapshots/vite.json',
        templateId: coi.templateId,
      },
    },
    { fs: fsSync, flush: async () => undefined },
  );

  expect(fsSync.existsSync('/project/node_modules/vite/package.json')).toBe(true);
  const restoredLockfile = new TextDecoder().decode(
    fsSync.readFileBytesSync('/project/package-lock.json'),
  );
  expect(JSON.parse(restoredLockfile)).toEqual(JSON.parse(noCoi.lockfile));
  const replayVerifications = digest.mock.calls.filter(
    ([algorithm, data]) =>
      algorithm === 'SHA-512' && replayLengths.has((data as ArrayBufferView).byteLength),
  );
  expect(replayVerifications).toHaveLength(coi.tarballCache.files.length);
}, 60_000);

it('[fault: poisoned-cache] rejects a corrupt replay cache before any cache or project write', async () => {
  const baked = bakedVite();
  expect(baked.tarballCache.files.length).toBeGreaterThan(0);
  const corrupt = {
    ...baked,
    tarballCache: {
      ...baked.tarballCache,
      files: baked.tarballCache.files.map((file) => ({
        path: file.path,
        encoding: 'base64' as const,
        content: Buffer.from('corrupt replay bytes').toString('base64'),
      })),
    },
  };
  const bytes = new TextEncoder().encode(serializeDepSnapshot(corrupt));
  const snapshotId = serveSnapshot(bytes);
  const { fsSync } = createMemoryFs();
  fsSync.mkdirSync('/project', { recursive: true });
  const flush = vi.fn(async () => undefined);

  await expect(
    applyNoCoiSnapshot(
      {
        cwd: '/project',
        snapshot: {
          snapshotId,
          assetUrl: 'https://sdk.test/snapshots/corrupt.json',
          templateId: baked.templateId,
        },
      },
      { fs: fsSync, flush },
    ),
  ).rejects.toThrow(/^Dep snapshot replay cache integrity mismatch for /);

  expect(fsSync.existsSync(TARBALL_CACHE_ROOT)).toBe(false);
  expect(fsSync.readdirSync('/project')).toEqual([]);
  expect(flush).not.toHaveBeenCalled();
}, 60_000);

// ADR-0620: the no-COI owner downloads beside its program runner; writes wait for the switch.
/** A promise that sees its own await: an apply parked on it is past every check. */
function parkedGate() {
  let release!: () => void;
  let awaited!: () => void;
  const reached = new Promise<void>((resolve) => {
    awaited = resolve;
  });
  class Gate extends Promise<void> {
    static override get [Symbol.species]() {
      return Promise;
    }
    override then<A = void, B = never>(
      // biome-ignore lint/suspicious/noConfusingVoidType: the signature of Promise<void>.then
      onFulfilled?: ((value: void) => A | PromiseLike<A>) | null,
      onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
    ): Promise<A | B> {
      awaited();
      return super.then(onFulfilled, onRejected);
    }
  }
  const beforeWrites = new Gate((resolve) => {
    release = resolve;
  });
  return { beforeWrites, reached, release };
}

function parkedApply() {
  const baked = bakedVite();
  const bytes = new TextEncoder().encode(serializeDepSnapshot(baked));
  const snapshotId = serveSnapshot(bytes);
  const { fsSync } = createMemoryFs();
  fsSync.mkdirSync('/project', { recursive: true });
  const gate = parkedGate();
  const input = {
    cwd: '/project',
    snapshot: {
      snapshotId,
      assetUrl: 'https://sdk.test/snapshots/vite.json',
      templateId: baked.templateId,
    },
  };
  let settled = false;
  const applied = applyNoCoiSnapshot(input, {
    fs: fsSync,
    flush: async () => undefined,
    beforeWrites: gate.beforeWrites,
  });
  void applied.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  const parked = Promise.race([
    gate.reached,
    applied.then(
      () => {
        throw new Error('settled without waiting for beforeWrites');
      },
      (error: unknown) => {
        throw error;
      },
    ),
  ]);
  return { fsSync, input, applied, parked, release: gate.release, settled: () => settled };
}

it('[fault: observable-order] downloads and checks before writes may start, and writes nothing until then', async () => {
  const digest = vi.spyOn(globalThis.crypto.subtle, 'digest');
  const { fsSync, input, applied, parked, release, settled } = parkedApply();

  await parked;
  expect(digest).toHaveBeenCalledWith('SHA-256', expect.anything());
  expect(settled()).toBe(false);
  expect(fsSync.readdirSync('/project')).toEqual([]);
  expect(fsSync.existsSync(TARBALL_CACHE_ROOT)).toBe(false);
  release();
  await applied;
  expect(fsSync.existsSync('/project/node_modules/vite/package.json')).toBe(true);

  // A failed check is the apply's error at once: it does not wait for the writes it never makes.
  const never = {
    fs: fsSync,
    flush: async () => undefined,
    beforeWrites: new Promise<void>(() => {}),
  };
  await expect(
    applyNoCoiSnapshot(
      { ...input, snapshot: { ...input.snapshot, snapshotId: `sha256:${'0'.repeat(64)}` } },
      never,
    ),
  ).rejects.toMatchObject({ name: 'SandboxSnapshotMismatchError', message: /identity/ });
  await expect(
    applyNoCoiSnapshot({ ...input, snapshot: { ...input.snapshot, templateId: 'other' } }, never),
  ).rejects.toMatchObject({ name: 'SandboxSnapshotMismatchError', message: /template/ });
  const foreign = new TextEncoder().encode(
    serializeDepSnapshot({ ...bakedVite(), installArtifactIdentity: `sha256:${'1'.repeat(64)}` }),
  );
  await expect(
    applyNoCoiSnapshot(
      { ...input, snapshot: { ...input.snapshot, snapshotId: serveSnapshot(foreign) } },
      never,
    ),
  ).rejects.toMatchObject({
    name: 'SandboxSnapshotMismatchError',
    message: /runtime compatibility/,
  });
}, 60_000);

// Root fs crosses the switch: what it writes while the apply is parked is the conflict check's.
it('[fault: observable-order] a file written while the apply is parked is a conflict, kept as written', async () => {
  const { fsSync, applied, parked, release } = parkedApply();
  await parked;
  const written = new TextEncoder().encode('{"name":"written-meanwhile"}');
  fsSync.writeFileSync('/project/package.json', written);
  release();
  await expect(applied).rejects.toMatchObject({
    name: 'SnapshotApplicationConflictError',
    conflictingPaths: ['/package.json'],
  });
  expect(fsSync.readFileBytesSync('/project/package.json')).toEqual(written);
}, 60_000);
