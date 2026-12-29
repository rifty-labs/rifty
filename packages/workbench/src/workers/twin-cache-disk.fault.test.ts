/**
 * A twin's cache beside the disk (ADR-0614, correction 2026-12-29): slow is not refused. The real
 * Scratch project over the real replica store; the native files are the supplied OS boundary.
 */
import { readFileSync } from 'node:fs';
import { SyncRpcDispatcher } from '@riftydev/kernel';
import { computeIntegrity } from '@riftydev/npm-client';
import type { FsSync, OpfsFsSync } from '@riftydev/vfs';
import { dirname, resetSyncMirror } from '@riftydev/vfs/internal';
import { installOpfsFs } from '@riftydev/vfs/internal/opfs';
import { afterEach, expect, it, vi } from 'vitest';
import { createPlaygroundProjectCatalog } from '../workbench/internal/playground-project-catalog.ts';
import { definePlaygroundProject } from '../workbench/internal/playground-project-definition.ts';
import { nativeReplica } from './native-replica.test-fixture.ts';
import { createOwnerVfsAuthorityComposition } from './owner-vfs-authority.ts';
import { createPlaygroundProjectAuthority } from './playground-project-authority.ts';
import { installProjectTwins } from './workbench-owner-child-vfs.ts';

const name = '@rollup/wasm-node';
const version = '4.70.1';
const origin = 'https://registry.test';
const tarball = `${origin}/@rollup/wasm-node/-/wasm-node-4.70.1.tgz`;
const packed = new Uint8Array(
  readFileSync(
    new URL(
      '../../../../tests/integration/fixtures/registry/vite-trees/wasm-node-4.70.1.tgz',
      import.meta.url,
    ),
  ),
);
const encoder = new TextEncoder();
const text = (fs: FsSync, path: string) => new TextDecoder().decode(fs.readFileBytesSync(path));
const definition = definePlaygroundProject(
  {
    kind: 'vite',
    id: 'scratch',
    starterId: 'starter',
    templateId: 'vite-template-v1',
    files: { '/package.json': '{}\n', '/src/main.ts': 'seed\n' },
    devDependencies: {},
    port: 5173,
    firstMaterialization: { kind: 'install' },
  },
  { apiBaseUrl: 'https://play.invalid/app/', clientUrl: 'https://play.invalid/app/index.html' },
);

afterEach(() => {
  resetSyncMirror();
  vi.unstubAllGlobals();
});

/** The files of one origin across pages. `room`: the largest segment it takes. `pause`: writes wait. */
function disk() {
  let room = Number.POSITIVE_INFINITY;
  let gate: Promise<void> | null = null;
  let open = () => {};
  const directory = nativeReplica(async (step, size) => {
    if (step !== 'segment.write') return;
    await gate;
    if (size > room) throw new DOMException('no room on the disk', 'QuotaExceededError');
  });
  return {
    directory,
    limit: (bytes: number) => {
      room = bytes;
    },
    pause: () => {
      gate = new Promise((resolve) => {
        open = resolve;
      });
    },
    resume: () => {
      gate = null;
      open();
    },
    /** The write that waits never ends: its page is gone. */
    drop: () => {
      gate = null;
    },
  };
}

/** One page: opens the Scratch project; `edit` is the user's, through the project's own bookkeeping. */
async function page(files: ReturnType<typeof disk>, reportMs?: number) {
  const { fsSync } = await installOpfsFs(files.directory, {
    layout: 'replica',
    ...(reportMs === undefined ? {} : { ioReportTimeoutMs: reportMs }),
  });
  const composition = createOwnerVfsAuthorityComposition(fsSync, {
    initialRoots: ['/', '/.rifty'],
  });
  const { authority } = composition;
  let stage = 0;
  const owner = await createPlaygroundProjectAuthority({
    ...composition,
    persistence: 'required',
    now: () => '2026-12-29T12:00:00.000Z',
    createStageId: () => `stage-${++stage}`,
    acquisition: { ensure: async () => ({ kind: 'install', snapshotFailures: [] }) },
    projectSave: {
      projectSave: () => Promise.reject(new Error('no project is saved here')),
    },
  });
  const catalog = createPlaygroundProjectCatalog(owner);
  if (catalog.snapshot().scratch === null) await catalog.createScratch({ definition });
  const project = await owner.openProject(definition);
  const dispatcher = new SyncRpcDispatcher();
  const hits: string[] = [];
  let serving = () => {};
  const closeTwins = installProjectTwins(
    dispatcher,
    project.projectRoot,
    authority,
    { mode: 'registry', registryOrigin: origin, registryUrl: origin },
    async (url: string) => {
      hits.push(url);
      if (url.endsWith('.tgz')) {
        serving();
        return new Response(packed);
      }
      const dist = { tarball, integrity: await computeIntegrity(packed) };
      return Response.json({ name, versions: { [version]: { name, version, dist } } });
    },
  );
  const main = `${project.projectRoot}/src/main.ts`;
  return {
    fsSync,
    authority,
    catalog,
    main,
    hits,
    closeTwins,
    load: () =>
      dispatcher.dispatch({
        method: 'twin.ensure',
        payload: { name, version },
      }) as Promise<string>,
    onTarball: (run: () => void) => {
      serving = run;
    },
    edit: async (path: string, value: string) => {
      authority.writeFileSync(path, encoder.encode(value));
      await owner.recordMutation({
        kind: 'file',
        project,
        treeRevision: owner.treeRevision(),
      });
    },
    leave: async () => {
      expect((await fsSync.flush()).total).toBe(0);
      fsSync.closeAll();
      resetSyncMirror();
    },
  };
}
const under = (root: string) => (path: string) => `${path}/`.startsWith(`${dirname(root)}/`);
const failed = async (fs: OpfsFsSync) => (await fs.flush()).total;

it('gives the package while the disk still writes past the report time; the cache lands later', async () => {
  const files = disk();
  const one = await page(files, 30);
  one.onTarball(files.pause);
  const path = await one.load();
  // Past its time and not refused: the mark of the full ledger, and of no other reader's sample.
  const report = await one.fsSync.flush();
  expect(report.anyFailure?.((at, failure) => under(path)(at) && failure?.unsettled === true)).toBe(
    true,
  );
  expect(report.anyFailure?.((_at, failure) => failure?.unsettled !== true)).toBe(false);
  const entry = `${path}/dist/native.js`;
  const bytes = one.authority.readFileBytesSync(entry);
  files.resume();
  await one.fsSync.fence();
  expect(await failed(one.fsSync)).toBe(0);
  await one.edit(one.main, 'edited\n');
  await one.leave();

  const two = await page(files);
  expect(two.authority.readFileBytesSync(entry)).toEqual(bytes);
  expect(await two.load()).toBe(path);
  expect(two.hits).toEqual([]);
  expect(text(two.authority, two.main)).toBe('edited\n');
  await two.leave();
});

it('refuses with the reason on a disk with no room for the cache; the project goes on and is saved', async () => {
  const files = disk();
  const one = await page(files);
  files.limit(1024 * 1024);
  await expect(one.load()).rejects.toThrow(/^twin cache persistence failed: no room on the disk$/);
  expect(await failed(one.fsSync)).toBe(0);
  await one.edit(one.main, 'after the refusal\n');
  await one.edit(one.main, 'and again\n');
  expect(one.catalog.snapshot().scratch?.dirty).toBe(true);
  await one.leave();

  const two = await page(files);
  expect(text(two.authority, two.main)).toBe('and again\n');
  expect(two.catalog.snapshot().scratch?.dirty).toBe(true);
  await two.leave();
});

it('saves the files of a program that shared the refused batch', async () => {
  const files = disk();
  const one = await page(files);
  const root = dirname(dirname(one.main));
  one.authority.writeFileSync(`${root}/data.db`, encoder.encode('old'));
  expect(await failed(one.fsSync)).toBe(0);
  // An earlier write holds the disk while the package and the program's files gather behind it.
  one.onTarball(() => {
    files.pause();
    one.authority.writeFileSync(`${root}/earlier`, encoder.encode('earlier'));
    void one.fsSync.flush();
  });
  const refused = expect(one.load()).rejects.toThrow(/no room on the disk/);
  const cache = () =>
    one.authority
      .readdirSync(dirname(root))
      .find((entry) => entry.name.startsWith('.twin+') && entry.isDirectory);
  await vi.waitFor(() => {
    const dir = cache();
    expect(
      dir && one.authority.existsSync(`${dirname(root)}/${dir.name}/.rifty-twin-ready.json`),
    ).toBe(true);
  });
  one.authority.writeFileSync(`${root}/data.db`, encoder.encode('new'));
  one.authority.writeFileSync(`${root}/plain`, encoder.encode('plain'));
  const synced = Promise.resolve(one.fsSync.syncFile(`${root}/data.db`)).then(
    () => 'synced',
    (error: unknown) => `refused: ${String(error)}`,
  );
  files.limit(1024 * 1024);
  files.resume();
  await refused;
  await synced;
  expect(await failed(one.fsSync)).toBe(0);
  await one.edit(one.main, 'edited\n');
  await one.leave();

  const two = await page(files);
  expect(text(two.authority, `${root}/data.db`)).toBe('new');
  expect(text(two.authority, `${root}/plain`)).toBe('plain');
  expect(text(two.authority, two.main)).toBe('edited\n');
  await two.leave();
});

it('takes the cache away when the refusal comes after the package was given', async () => {
  const files = disk();
  const one = await page(files, 30);
  one.onTarball(files.pause);
  const path = await one.load();
  const entry = `${path}/dist/native.js`;
  expect(one.authority.existsSync(entry)).toBe(true);
  one.onTarball(() => {});
  files.limit(1024 * 1024);
  files.resume();
  await vi.waitFor(() => expect(one.authority.existsSync(entry)).toBe(false));
  // A program that has not read a file yet finds it missing; the next one asks again and is told why.
  expect(() => one.authority.readFileBytesSync(entry)).toThrow(/ENOENT/);
  await one.fsSync.fence();
  expect(await failed(one.fsSync)).toBe(0);
  await expect(one.load()).rejects.toThrow(/no room on the disk/);
  await one.edit(one.main, 'edited\n');
  await one.edit(one.main, 'edited twice\n');
  files.limit(Number.POSITIVE_INFINITY);
  expect(await one.load()).toBe(path);
  await one.leave();

  const two = await page(files);
  expect(text(two.authority, two.main)).toBe('edited twice\n');
  expect(await two.load()).toBe(path);
  expect(two.hits).toEqual([]);
  await two.leave();
});

it('downloads again after the page ended in the middle of the write', async () => {
  const files = disk();
  const one = await page(files, 30);
  one.onTarball(files.pause);
  const path = await one.load();
  files.drop();
  resetSyncMirror();

  const two = await page(files);
  expect(two.authority.existsSync(path)).toBe(false);
  expect(await two.load()).toBe(path);
  expect(two.hits).toHaveLength(2);
  expect(await failed(two.fsSync)).toBe(0);
  await two.leave();
});

it.each(['the project closes', 'the store is taken away'] as const)(
  'leaves no unhandled rejection when %s before the late refusal',
  async (event) => {
    const unhandled: unknown[] = [];
    const heard = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', heard);
    try {
      const files = disk();
      const one = await page(files, 30);
      one.onTarball(files.pause);
      const path = await one.load();
      const removals = vi.spyOn(one.fsSync, 'rmSync');
      if (event === 'the project closes') await one.closeTwins();
      else
        removals.mockImplementation(() => {
          throw new DOMException('the store was closed', 'InvalidStateError');
        });
      files.limit(1024 * 1024);
      files.resume();
      await one.fsSync.fence();
      if (event === 'the store is taken away')
        await vi.waitFor(() => expect(removals).toHaveBeenCalled());
      // Unhandled rejections are told after the microtasks of a turn.
      for (let turn = 0; turn < 5; turn++) await new Promise((next) => setImmediate(next));
      expect(unhandled).toEqual([]);
      // A closed session touches nothing: the project's storage may be another's by now.
      if (event === 'the project closes') expect(removals).not.toHaveBeenCalled();
      expect(one.fsSync.existsSync(path)).toBe(true);
      removals.mockRestore();
      one.fsSync.closeAll();
    } finally {
      process.off('unhandledRejection', heard);
    }
  },
);
