/**
 * A twin's cache beside the disk (ADR-0614, correction 2026-12-29): slow is waited for, not refused. The real
 * Scratch project over the real replica store; the native files are the supplied OS boundary.
 */
import { readFileSync } from 'node:fs';
import { SyncRpcDispatcher } from '@riftydev/kernel';
import { computeIntegrity } from '@riftydev/npm-client';
import type { FsSync, OpfsFsSync } from '@riftydev/vfs';
import { dirname, replicaRetry, resetSyncMirror } from '@riftydev/vfs/internal';
import { installOpfsFs } from '@riftydev/vfs/internal/opfs';
import { afterEach, expect, it, vi } from 'vitest';
import { createPlaygroundProjectCatalog } from '../workbench/internal/playground-project-catalog.ts';
import { definePlaygroundProject } from '../workbench/internal/playground-project-definition.ts';
import { nativeReplica } from './native-replica.test-fixture.ts';
import { createNoCoiInstallContext } from './no-coi-install-context.ts';
import { TWIN_CACHE_PREFIX } from './no-coi-project-fs.ts';
import { createTwinPreparation } from './no-coi-twin-preparation.ts';
import { createOwnerVfsAuthorityComposition } from './owner-vfs-authority.ts';
import { createPlaygroundProjectAuthority } from './playground-project-authority.ts';
import { TWIN_SAVE_TIMEOUT_MS, twinSave } from './twin-save.ts';
import { installProjectTwins } from './workbench-owner-child-vfs.ts';

/**
 * The store's report time (ADR-0358) as an event: a page opened with `reports.ms` reports when the test
 * says `due()`, however long its process stalls. The store takes its timers as its module loads.
 */
const reports = vi.hoisted(() => {
  const { setTimeout, clearTimeout } = globalThis;
  const ms = 2 ** 30;
  const held = new Map<unknown, () => void>();
  let real: number | null = null;
  globalThis.setTimeout = ((run: () => void, after?: number, ...args: []) => {
    if (after !== ms) return setTimeout(run, after, ...args);
    if (real !== null) return setTimeout(run, real, ...args);
    const id = {};
    held.set(id, run);
    return id;
  }) as typeof setTimeout;
  globalThis.clearTimeout = (id) => {
    if (!held.delete(id)) clearTimeout(id);
  };
  return {
    ms,
    due: () => {
      const runs = [...held.values()];
      held.clear();
      for (const run of runs) run();
    },
    /** From now on by the real clock, `after` ms from the write. */
    byClock: (after: number) => {
      real = after;
    },
    /** What a row has left not due is no later row's. */
    drop: () => {
      held.clear();
      real = null;
    },
    loaded: () => Object.assign(globalThis, { setTimeout, clearTimeout }),
  };
});
reports.loaded();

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
  reports.drop();
  resetSyncMirror();
  vi.unstubAllGlobals();
});

/** The files of one origin across pages. `room`: the largest segment it takes. `pause`: writes wait. */
function disk() {
  let room = Number.POSITIVE_INFINITY;
  let why = '';
  let gate: Promise<void> | null = null;
  let open = () => {};
  let onBatch: (paths: readonly string[]) => void = () => {};
  const batches: string[][] = [];
  const directory = nativeReplica(async (step, size) => {
    if (step !== 'segment.write') return;
    onBatch(batches.at(-1) ?? []);
    await gate;
    if (size > room) throw new DOMException(why, 'QuotaExceededError');
  }, batches);
  return {
    directory,
    /** The paths of each batch written, refused ones too. */
    batches,
    /** Runs as the disk is given a batch, before it answers. */
    onBatch: (run: typeof onBatch) => {
      onBatch = run;
    },
    limit: (bytes: number, message = 'no room on the disk') => {
      room = bytes;
      why = message;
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
    /** Lets go what waits now; what comes after it waits. */
    resumeOne: () => {
      const go = open;
      gate = new Promise((resolve) => {
        open = resolve;
      });
      go();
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
    ...(reportMs === undefined ? {} : { ioReportTimeoutMs: reports.ms }),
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
  let during: (() => Promise<void>) | null = null;
  const closeTwins = installProjectTwins(
    dispatcher,
    project.projectRoot,
    authority,
    { mode: 'registry', registryOrigin: origin, registryUrl: origin },
    async (url: string) => {
      hits.push(url);
      if (url.endsWith('.tgz')) {
        await during?.();
        serving();
        return new Response(packed);
      }
      const dist = { tarball, integrity: await computeIntegrity(packed) };
      return Response.json({ name, versions: { [version]: { name, version, dist } } });
    },
  );
  // Only now: a process that stalls while its project opens is no disk past its report time.
  if (reportMs !== undefined && reportMs !== reports.ms) reports.byClock(reportMs);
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
    /** Runs while the package is on its way. */
    duringDownload: (run: () => Promise<void>) => {
      during = run;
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
const failed = async (fs: OpfsFsSync) => (await fs.flush()).total;
/** The supplied report time: far over a stall of this process, whose writes are not slow. */
const REPORT_MS = 400;
/** Until the store has reported the held write; `work` still waits then. */
async function pastReport(fs: OpfsFsSync, work: Promise<unknown>) {
  let ended = false;
  const end = () => {
    ended = true;
  };
  work.then(end, end);
  await vi.waitFor(async () => expect(await failed(fs)).toBeGreaterThan(0), {
    timeout: 5_000,
    interval: 20,
  });
  // The delivery hears of it in the same turn; a few more for its answer.
  for (let turn = 0; turn < 20; turn++) await new Promise((next) => setImmediate(next));
  expect(ended).toBe(false);
}

it('waits for a disk that still writes past the report time', async () => {
  const files = disk();
  const one = await page(files, REPORT_MS);
  one.onTarball(files.pause);
  const loading = one.load();
  await pastReport(one.fsSync, loading);
  files.resume();
  const path = await loading;
  expect(await failed(one.fsSync)).toBe(0);
  const entry = `${path}/dist/native.js`;
  const bytes = one.authority.readFileBytesSync(entry);
  await one.edit(one.main, 'edited\n');
  await one.leave();

  const two = await page(files);
  expect(two.authority.readFileBytesSync(entry)).toEqual(bytes);
  expect(await two.load()).toBe(path);
  expect(two.hits).toEqual([]);
  expect(text(two.authority, two.main)).toBe('edited\n');
  await two.leave();
});

// `fence()` covers the writes before its call alone (`settledBarrier`): an install beside it does not hold it.
it('gives the package once its own write has landed, whatever is written on beside it', async () => {
  const files = disk();
  const one = await page(files, REPORT_MS);
  one.onTarball(files.pause);
  const loading = one.load();
  await pastReport(one.fsSync, loading);
  let written = 0;
  const beside = setInterval(() => {
    one.authority.writeFileSync(
      `${dirname(one.main)}/beside-${written++}`,
      encoder.encode('beside'),
    );
  }, 5);
  try {
    await vi.waitFor(() => expect(written).toBeGreaterThan(3));
    files.resumeOne();
    const path = await loading;
    // The package has landed; what is written beside it is still held.
    const report = await one.fsSync.flush();
    const cache = dirname(path);
    expect(report.anyFailure?.((at) => `${at}/`.startsWith(`${cache}/`))).toBe(false);
    expect(report.anyFailure?.((at) => at.includes('/beside-'))).toBe(true);
  } finally {
    clearInterval(beside);
  }
  files.resume();
  await one.fsSync.fence();
  await one.leave();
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

/** The disk is given a batch with `file`; without it, any. */
const given = (files: ReturnType<typeof disk>, file = '') =>
  new Promise<void>((resolve) => {
    files.onBatch((paths) => {
      if (paths.some((path) => path.endsWith(file))) resolve();
    });
  });
type Store = { readonly fsSync: OpfsFsSync; readonly fs: FsSync; readonly container: string };
/** The store's next `flush` at which `when` holds. Bound by no time of its own: one that never comes ends
 * the row at its limit. */
const flushed = (fsSync: OpfsFsSync, when = () => true) =>
  new Promise<void>((resolve) => {
    const flush = fsSync.flush.bind(fsSync);
    const spy = vi.spyOn(fsSync, 'flush').mockImplementation((options) => {
      const report = flush(options);
      if (when()) {
        spy.mockRestore();
        resolve();
      }
      return report;
    });
  });
/** Until delivery has written the package's files, the last of them its marker: it asks the disk at once. */
async function cacheWritten(store: Store) {
  const written = () => {
    const cache = store.fs
      .readdirSync(store.container)
      .find((entry) => /^\.(twin|rifty-twins)\+/.test(entry.name));
    const marker = `${store.container === '/' ? '' : store.container}/${cache?.name}/.rifty-twin-ready.json`;
    return cache !== undefined && store.fs.existsSync(marker);
  };
  if (!written()) await flushed(store.fsSync, written);
}
/**
 * One batch of the package and of `writes`: they are made while delivery waits, after the download, for a
 * write of before, so both gather behind it. `held` runs with that batch still held.
 */
async function inOneBatch(
  files: ReturnType<typeof disk>,
  store: Store,
  served: Promise<void>,
  writes: () => void,
  held = () => {},
) {
  await served;
  await flushed(store.fsSync);
  // An answer that is there is read before `writes`: they are not what it lists.
  await turns();
  // Only a barrier starts a batch now, the package's own: `writes` cannot go before it.
  const release = store.fsSync.holdSaving();
  writes();
  // The package's batch, or one that a sync request of `writes` has put before it.
  const next = given(files);
  files.resumeOne();
  await cacheWritten(store);
  await next;
  release();
  held();
  files.resume();
}
/** Holds the disk with a write of the project once the package's tarball is asked for. */
function holdAtTarball(files: ReturnType<typeof disk>, one: Awaited<ReturnType<typeof page>>) {
  return new Promise<void>((resolve) => {
    one.onTarball(() => {
      files.pause();
      one.authority.writeFileSync(`${dirname(one.main)}/earlier`, encoder.encode('earlier'));
      void one.fsSync.flush();
      resolve();
    });
  });
}
const storeOf = (one: Awaited<ReturnType<typeof page>>) => ({
  fsSync: one.fsSync,
  fs: one.authority,
  container: dirname(dirname(dirname(one.main))),
});

it('saves the files of a program that shared the refused batch', async () => {
  const files = disk();
  const one = await page(files);
  const root = dirname(dirname(one.main));
  one.authority.writeFileSync(`${root}/data.db`, encoder.encode('old'));
  expect(await failed(one.fsSync)).toBe(0);
  const served = holdAtTarball(files, one);
  const refused = expect(one.load()).rejects.toThrow(/no room on the disk/);
  await inOneBatch(files, storeOf(one), served, () => {
    files.limit(1024 * 1024);
    one.authority.writeFileSync(`${root}/data.db`, encoder.encode('new'));
    one.authority.writeFileSync(`${root}/plain`, encoder.encode('plain'));
  });
  await refused;
  expect(await failed(one.fsSync)).toBe(0);
  await one.edit(one.main, 'edited\n');
  await one.leave();

  const two = await page(files);
  expect(text(two.authority, `${root}/data.db`)).toBe('new');
  expect(text(two.authority, `${root}/plain`)).toBe('plain');
  expect(text(two.authority, two.main)).toBe('edited\n');
  await two.leave();
});

it.each(['synced', 'not synced'] as const)(
  'saves edits made while the disk was silent, %s, when it then refuses the cache',
  async (kind) => {
    const files = disk();
    const one = await page(files, REPORT_MS);
    const data = `${dirname(dirname(one.main))}/data.db`;
    await one.edit(one.main, 'first\n');
    one.authority.writeFileSync(data, encoder.encode('old'));
    expect(await failed(one.fsSync)).toBe(0);
    one.onTarball(() => {
      files.pause();
      one.authority.writeFileSync(`${dirname(one.main)}/earlier`, encoder.encode('earlier'));
      void one.fsSync.flush();
    });
    const loading = one.load();
    const refused = expect(loading).rejects.toThrow(/no room on the disk/);
    await pastReport(one.fsSync, loading);
    await one.edit(one.main, 'while silent\n');
    one.authority.writeFileSync(data, encoder.encode('new'));
    const synced =
      kind === 'synced'
        ? Promise.resolve()
            .then(() => one.fsSync.syncFile(data))
            .catch(() => {})
        : null;
    one.onTarball(() => {});
    files.limit(1024 * 1024);
    files.resume();
    await refused;
    await synced;
    expect(await failed(one.fsSync)).toBe(0);
    await one.edit(one.main, 'after\n');
    files.limit(Number.POSITIVE_INFINITY);
    expect(await one.load()).toContain(version);
    await one.leave();

    const two = await page(files);
    expect(text(two.authority, data)).toBe('new');
    expect(text(two.authority, two.main)).toBe('after\n');
    expect(await two.load()).toContain(version);
    expect(two.hits).toEqual([]);
    await two.leave();
  },
);

it('leaves alone what the project had unsaved before the package, and gives it', async () => {
  const files = disk();
  const one = await page(files);
  const big = `${dirname(one.main)}/big`;
  files.limit(6 * 1024 * 1024);
  one.authority.writeFileSync(big, new Uint8Array(7 * 1024 * 1024));
  expect(await failed(one.fsSync)).toBe(1);
  const path = await one.load();
  expect(one.hits).toHaveLength(2);
  // Refused once more it would have failed the package in its batch.
  const report = await one.fsSync.flush();
  expect(report.failures.map((failure) => failure.path)).toEqual([big]);
  expect(one.authority.existsSync(`${path}/dist/native.js`)).toBe(true);
  one.fsSync.closeAll();
});

it.each(['before the package', 'during its download'] as const)(
  'saves the files of the refused batch past a file too big for the disk, refused %s',
  async (when) => {
    const files = disk();
    const one = await page(files);
    const root = dirname(dirname(one.main));
    files.limit(1024 * 1024);
    // Refused once and saved since: refused with the cache it is the cache's doing again.
    one.authority.writeFileSync(`${root}/again`, new Uint8Array(2 * 1024 * 1024));
    expect(await failed(one.fsSync)).toBe(1);
    const big = async () => {
      one.authority.writeFileSync(`${root}/again`, encoder.encode('small'));
      await one.fsSync.flush();
      one.authority.writeFileSync(`${root}/big`, new Uint8Array(2 * 1024 * 1024));
      expect(await failed(one.fsSync)).toBe(1);
    };
    if (when === 'before the package') await big();
    const served = holdAtTarball(files, one);
    if (when === 'during its download') one.duringDownload(big);
    const refused = expect(one.load()).rejects.toThrow(/no room on the disk/);
    let synced: Promise<unknown> | undefined;
    await inOneBatch(files, storeOf(one), served, () => {
      one.authority.writeFileSync(`${root}/data.db`, encoder.encode('new'));
      one.authority.writeFileSync(`${root}/again`, encoder.encode('rewritten'));
      synced = Promise.resolve(one.fsSync.syncFile(`${root}/data.db`)).catch(() => {});
    });
    await refused;
    await synced;
    one.authority.writeFileSync(`${root}/after`, encoder.encode('after'));
    const report = await one.fsSync.flush();
    expect(report.failures.map((failure) => failure.path)).toEqual([`${root}/big`]);
    one.fsSync.closeAll();
    resetSyncMirror();

    const { fsSync: later } = await installOpfsFs(files.directory, { layout: 'replica' });
    expect(text(later, `${root}/data.db`)).toBe('new');
    expect(text(later, `${root}/again`)).toBe('rewritten');
    expect(text(later, `${root}/after`)).toBe('after');
    later.closeAll();
  },
);

it('empties the refused cache though a file of its batch is itself too big for the disk', async () => {
  const files = disk();
  const one = await page(files);
  const root = dirname(dirname(one.main));
  const served = holdAtTarball(files, one);
  const refused = expect(one.load()).rejects.toThrow(/no room on the disk/);
  await inOneBatch(files, storeOf(one), served, () => {
    files.limit(1024 * 1024);
    one.authority.writeFileSync(`${root}/big`, new Uint8Array(2 * 1024 * 1024));
  });
  await refused;
  // As without a package: the project's report has its own file, and what is written next is saved.
  one.authority.writeFileSync(`${root}/after`, encoder.encode('after'));
  const report = await one.fsSync.flush();
  expect(report.failures.map((failure) => failure.path)).toEqual([`${root}/big`]);
  one.fsSync.closeAll();
});

it('tells the disk’s own reason past the report’s sample', async () => {
  const files = disk();
  const one = await page(files);
  files.limit(0, 'an earlier refusal');
  for (let i = 0; i < 25; i++) one.authority.writeFileSync(`/other-${i}`, encoder.encode('x'));
  expect(await failed(one.fsSync)).toBe(25);
  files.limit(1024 * 1024);
  await expect(one.load()).rejects.toThrow(/^twin cache persistence failed: no room on the disk$/);
  one.fsSync.closeAll();
});

it('saves the files of the refused batch without COI too', async () => {
  const files = disk();
  const { fsSync } = await installOpfsFs(files.directory, { layout: 'replica' });
  const context = createNoCoiInstallContext();
  const { fs } = context;
  fs.mkdirSync('/app/node_modules', { recursive: true });
  fs.writeFileSync(
    '/app/node_modules/.package-lock.json',
    encoder.encode(JSON.stringify({ packages: { 'node_modules/rollup': { version } } })),
  );
  fs.writeFileSync('/app/data.db', encoder.encode('old'));
  expect(await failed(fsSync)).toBe(0);
  let hold = () => {};
  const served = new Promise<void>((resolve) => {
    hold = resolve;
  });
  vi.stubGlobal('fetch', async (url: string) => {
    if (!String(url).endsWith('.tgz')) {
      const dist = { tarball, integrity: await computeIntegrity(packed) };
      return Response.json({ name, versions: { [version]: { name, version, dist } } });
    }
    files.pause();
    fs.writeFileSync('/app/earlier', encoder.encode('earlier'));
    void fsSync.flush();
    hold();
    return new Response(packed);
  });
  const prepare = createTwinPreparation(
    fs,
    fs,
    TWIN_CACHE_PREFIX,
    () => fsSync.flush(),
    () => JSON.stringify({ origin, base: origin }),
    undefined,
    context.twinDurability,
  );
  const prepared = prepare('/app');
  await inOneBatch(files, { fsSync, fs, container: '/' }, served, () => {
    files.limit(1024 * 1024);
    fs.writeFileSync('/app/data.db', encoder.encode('new'));
  });
  expect((await prepared).results[0]?.error).toMatch(/no room on the disk/);
  expect(await failed(fsSync)).toBe(0);
  fsSync.closeAll();
  resetSyncMirror();

  const later = await installOpfsFs(files.directory, { layout: 'replica' });
  expect(text(later.fsSync, '/app/data.db')).toBe('new');
  later.fsSync.closeAll();
});

it('keeps a cache that has landed when the project closes, a write beside it still held', async () => {
  const files = disk();
  const one = await page(files, reports.ms);
  const packaged = given(files, '/.rifty-twin-ready.json');
  one.onTarball(files.pause);
  const loading = one.load();
  const aborted = expect(loading).rejects.toThrow(/abort/i);
  await packaged;
  reports.due();
  expect(await failed(one.fsSync)).toBeGreaterThan(0);
  await turns();
  const landed = one.fsSync.fence();
  const waits = given(files, '/beside');
  one.authority.writeFileSync(`${dirname(one.main)}/beside`, encoder.encode('beside'));
  files.resumeOne();
  await landed;
  // The delivery asks again, and hears nothing until the write beside is reported.
  await waits;
  await turns();
  const closing = one.closeTwins();
  await turns();
  reports.due();
  await closing;
  await aborted;
  files.resume();
  await one.fsSync.fence();
  await one.leave();

  const two = await page(files);
  expect(await two.load()).toContain(version);
  expect(two.hits).toEqual([]);
  await two.leave();
});

// The anchor of the row above on the real clock: that supplying the report's time does not lie (AGENTS
// §Fidelity, «OS readings»). The mutant is held deterministically there. Here a process stalled past the
// report closes too late and passes idle; it cannot red for it.
it('keeps a landed cache at a close on the real clock too', async () => {
  const files = disk();
  const one = await page(files, 1_000);
  const packaged = given(files, '/.rifty-twin-ready.json');
  one.onTarball(files.pause);
  const ended = Promise.allSettled([one.load()]);
  await packaged;
  // The store's own second.
  expect(await failed(one.fsSync)).toBeGreaterThan(0);
  await turns();
  const landed = one.fsSync.fence();
  const waits = given(files, '/beside');
  one.authority.writeFileSync(`${dirname(one.main)}/beside`, encoder.encode('beside'));
  files.resumeOne();
  await landed;
  await waits;
  await turns();
  await one.closeTwins();
  await ended;
  files.resume();
  await one.fsSync.fence();
  await one.leave();

  const two = await page(files);
  expect(await two.load()).toContain(version);
  expect(two.hits).toEqual([]);
  await two.leave();
});

it('downloads again after the page ended in the middle of the write', async () => {
  const files = disk();
  const one = await page(files, REPORT_MS);
  one.onTarball(files.pause);
  await pastReport(one.fsSync, one.load());
  files.drop();
  resetSyncMirror();

  const two = await page(files);
  const path = await two.load();
  expect(two.hits).toHaveLength(2);
  expect(two.authority.existsSync(`${path}/dist/native.js`)).toBe(true);
  expect(await failed(two.fsSync)).toBe(0);
  await two.leave();
});

it('does not hold the closing of a project on a silent disk', async () => {
  const files = disk();
  const one = await page(files, REPORT_MS);
  one.onTarball(files.pause);
  const loading = one.load();
  const refused = expect(loading).rejects.toThrow(/did not settle|closed|abort/i);
  await pastReport(one.fsSync, loading);
  await one.closeTwins();
  await refused;
  files.resume();
  await one.fsSync.fence();
  await one.leave();

  const two = await page(files);
  expect(text(two.authority, two.main)).toBe('seed\n');
  await two.leave();
});

// The documented bound at its value, on the supplied clock. A real write past its time is above.
it('gives a disk that never answers up at five minutes', async () => {
  vi.useFakeTimers();
  try {
    const dir = '/projects/app/.twin+x';
    const said = twinSave(
      {
        flush: async () => ({
          total: 1,
          failures: [{ path: `${dir}/package`, op: 'write', message: 'did not settle' }],
        }),
        fence: () => new Promise(() => {}),
      },
      '/projects/app/.twin+',
    ).flush(dir, new AbortController().signal);
    expect(TWIN_SAVE_TIMEOUT_MS).toBe(300_000);
    let answer: string | null | undefined;
    void said.then((value) => {
      answer = value;
    });
    await vi.advanceTimersByTimeAsync(299_999);
    expect(answer).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toBe('did not settle');
  } finally {
    vi.useRealTimers();
  }
});

const ofCache = (path: string) => path.includes('/.twin+') || path.includes('/.rifty-twins+');
const turns = async (count = 20) => {
  for (let turn = 0; turn < count; turn++) await new Promise((next) => setImmediate(next));
};

it('gives the package once it has landed, though a write queued before its report is held', async () => {
  const files = disk();
  const one = await page(files, reports.ms);
  one.onTarball(files.pause);
  const packaged = given(files, '/.rifty-twin-ready.json');
  const loading = one.load();
  let path: string | undefined;
  void loading.then((root) => {
    path = root;
  });
  await packaged;
  await turns();
  let reported = false;
  const report1 = one.fsSync.flush().then(() => {
    reported = true;
  });
  await turns();
  one.authority.writeFileSync(`${dirname(one.main)}/beside`, encoder.encode('beside'));
  expect(reported).toBe(false);
  reports.due();
  await report1;
  await pastReport(one.fsSync, loading);
  const next = given(files, '/beside');
  files.resumeOne();
  await next;
  await turns();
  // Its own report waits for the write beside, at most its report time.
  reports.due();
  await turns();
  expect(path).toBeDefined();
  const report = await one.fsSync.flush();
  expect(report.anyFailure?.((at) => `${at}/`.startsWith(`${dirname(path ?? '')}/`))).toBe(false);
  expect(report.anyFailure?.((at) => at.endsWith('/beside'))).toBe(true);
  files.resume();
  await one.fsSync.fence();
  await one.leave();
});

// The documented bound at its value, counted from the ask: the report's 30 s (ADR-0358) are within it.
it('gives a disk that never answers up at five minutes from the ask, its report included', async () => {
  const files = disk();
  const { fsSync } = await installOpfsFs(files.directory, {
    layout: 'replica',
    ioReportTimeoutMs: reports.ms,
  });
  const dir = '/.rifty-twins+x';
  fsSync.mkdirSync(dir);
  expect(await failed(fsSync)).toBe(0);
  reports.byClock(REPORT_MS);
  files.pause();
  fsSync.writeFileSync(`${dir}/package`, encoder.encode('package'));
  // The supplied clock: the drain's stays the realm's, its report REPORT_MS real.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    let answer: string | null | undefined;
    void twinSave(fsSync, '/.rifty-twins+')
      .flush(dir, new AbortController().signal)
      .then((value) => {
        answer = value;
      });
    // The report's time, passed on this clock while the store reports.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await failed(fsSync)).toBe(1);
    await turns();
    expect(answer).toBeUndefined();
    await vi.advanceTimersByTimeAsync(269_999);
    expect(answer).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toMatch(/did not settle/);
  } finally {
    vi.useRealTimers();
  }
  files.drop();
  fsSync.closeAll();
});

// What the writing again may not do: lose what the disk had, or what is written meanwhile, or go on for ever.
const MB = 1024 * 1024;
/** The refused batch of a package and of `writes`; `again` runs as each batch after it is given to the disk. */
async function refusedWith(
  files: ReturnType<typeof disk>,
  one: Awaited<ReturnType<typeof page>>,
  writes: () => void,
  again: (paths: readonly string[], batch: number) => void = () => {},
) {
  const served = holdAtTarball(files, one);
  const refused = expect(one.load()).rejects.toThrow(/no room on the disk/);
  let batch = 0;
  await inOneBatch(files, storeOf(one), served, writes, () => {
    files.onBatch((paths) => again(paths, ++batch));
  });
  return { refused, batches: () => batch };
}
const unsaved = async (fs: OpfsFsSync) =>
  (await fs.flush()).failures.map((failure) => failure.path).sort();
async function reopened(files: ReturnType<typeof disk>, one: Awaited<ReturnType<typeof page>>) {
  files.onBatch(() => {});
  one.fsSync.closeAll();
  resetSyncMirror();
  return (await installOpfsFs(files.directory, { layout: 'replica' })).fsSync;
}

it.each(['renamed', 'copied and removed'] as const)(
  'keeps on the disk a big file %s in the refused batch, that does not fit again',
  async (how) => {
    const files = disk();
    const one = await page(files);
    const root = dirname(dirname(one.main));
    const bytes = new Uint8Array(MB / 2).fill(7);
    one.authority.writeFileSync(`${root}/dump`, bytes);
    expect(await failed(one.fsSync)).toBe(0);
    const { refused } = await refusedWith(files, one, () => {
      files.limit(MB / 4);
      if (how === 'renamed') one.authority.renameSync(`${root}/dump`, `${root}/moved`);
      else {
        one.authority.writeFileSync(`${root}/moved`, bytes);
        one.authority.rmSync(`${root}/dump`, {});
      }
    });
    await refused;
    expect(await unsaved(one.fsSync)).toEqual([`${root}/dump`, `${root}/moved`]);
    const later = await reopened(files, one);
    expect(Buffer.compare(later.readFileBytesSync(`${root}/dump`), bytes)).toBe(0);
    later.closeAll();
  },
);

it.each([
  ['before the package', 'written'],
  ['before the package', 'synced'],
  ['with the package', 'written'],
] as const)(
  'saves what is written while the batch is written again, a big file refused %s; %s',
  async (when, how) => {
    const files = disk();
    const one = await page(files);
    const root = dirname(dirname(one.main));
    const big = () => one.authority.writeFileSync(`${root}/big`, new Uint8Array(2 * MB));
    files.limit(MB);
    if (when === 'before the package') {
      big();
      expect(await failed(one.fsSync)).toBe(1);
    }
    let edits = 0;
    const { refused } = await refusedWith(
      files,
      one,
      () => {
        if (when === 'with the package') big();
        one.authority.writeFileSync(`${root}/data.db`, encoder.encode('new'));
      },
      (paths) => {
        // Each time the project's files go to the disk, whichever batch it is.
        if (edits > 9 || !paths.some((path) => /\/(data\.db|big)$/.test(path))) return;
        one.authority.writeFileSync(`${root}/edit-${edits++}`, encoder.encode('edit'));
        if (how === 'written') return;
        try {
          one.fsSync.syncFile(`${root}/data.db`, true);
        } catch {
          // EIO while the file is unsaved: the program's to hear.
        }
      },
    );
    await refused;
    expect(edits).toBeGreaterThan(0);
    one.authority.writeFileSync(`${root}/after`, encoder.encode('after'));
    // Refused in one batch the two stay together: `vfs/replica-retry-refused-batch-in-order.md`.
    const together = when === 'with the package';
    expect(await unsaved(one.fsSync)).toEqual(
      together ? [`${root}/big`, `${root}/data.db`] : [`${root}/big`],
    );
    const later = await reopened(files, one);
    if (!together) expect(text(later, `${root}/data.db`)).toBe('new');
    for (let i = 0; i < edits; i++) expect(text(later, `${root}/edit-${i}`)).toBe('edit');
    expect(text(later, `${root}/after`)).toBe('after');
    later.closeAll();
  },
);

it('saves a small file beside a big one refused before the package and written again with it', async () => {
  const files = disk();
  const one = await page(files);
  const root = dirname(dirname(one.main));
  const big = (size: number) => one.authority.writeFileSync(`${root}/big`, new Uint8Array(size));
  files.limit(MB);
  big(2 * MB);
  expect(await failed(one.fsSync)).toBe(1);
  const { refused } = await refusedWith(files, one, () => {
    one.authority.writeFileSync(`${root}/data.db`, encoder.encode('new'));
    big(3 * MB);
  });
  await refused;
  expect(await unsaved(one.fsSync)).toEqual([`${root}/big`]);
  const later = await reopened(files, one);
  expect(text(later, `${root}/data.db`)).toBe('new');
  later.closeAll();
});

it('asks a full disk once for each refused batch, not once a file', async () => {
  const files = disk();
  const one = await page(files);
  const root = dirname(dirname(one.main));
  const { refused, batches } = await refusedWith(files, one, () => {
    files.limit(0);
    for (let i = 0; i < 200; i++) one.authority.writeFileSync(`${root}/f${i}`, encoder.encode('x'));
  });
  await refused;
  // The cache's removal, and each refused batch once. A batch a file: 200 and more.
  expect(batches()).toBeLessThan(6);
  one.fsSync.closeAll();
});

it('does not hold the closing of a project while the batch is written again on a silent disk', async () => {
  const files = disk();
  const one = await page(files, reports.ms);
  const root = dirname(dirname(one.main));
  let silent = () => {};
  const paused = new Promise<void>((resolve) => {
    silent = resolve;
  });
  const { refused } = await refusedWith(
    files,
    one,
    () => {
      files.limit(MB);
      one.authority.writeFileSync(`${root}/data.db`, encoder.encode('new'));
    },
    (paths) => {
      if (!paths.includes(`${root}/data.db`) || paths.some(ofCache)) return;
      files.pause();
      silent();
    },
  );
  await paused;
  const closing = one.closeTwins();
  await turns();
  // At most the store's report, not the write's end.
  reports.due();
  await closing;
  await refused;
  files.onBatch(() => {});
  files.resume();
  await one.fsSync.fence();
  await one.leave();
});

/** The disk's side alone, the order of its calls the test's. */
async function side(files: ReturnType<typeof disk>, reportMs = REPORT_MS) {
  const { fsSync } = await installOpfsFs(files.directory, {
    layout: 'replica',
    ioReportTimeoutMs: reports.ms,
  });
  if (reportMs !== reports.ms) reports.byClock(reportMs);
  const save = () =>
    twinSave(
      {
        flush: () => fsSync.flush(),
        fence: () => fsSync.fence(),
        retryReplica: replicaRetry(fsSync),
      },
      '/.rifty-twins+',
    );
  return { fsSync, save, signal: new AbortController().signal };
}

// The rows below: the bound on the supplied clock alone. No gate waits five real minutes, and the bound is no knob.
it('answers at five minutes though the package has landed and a write beside it is held', async () => {
  const files = disk();
  const { fsSync, save, signal } = await side(files, reports.ms);
  const dir = '/.rifty-twins+x';
  fsSync.mkdirSync(dir);
  expect(await failed(fsSync)).toBe(0);
  files.pause();
  const packaged = given(files, '/package');
  fsSync.writeFileSync(`${dir}/package`, encoder.encode('package'));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    let answer: string | null | undefined;
    void save()
      .flush(dir, signal)
      .then((value) => {
        answer = value;
      });
    await packaged;
    reports.due();
    expect(await failed(fsSync)).toBe(1);
    await vi.advanceTimersByTimeAsync(299_999);
    // The package's own end: not the write beside it, that stays held and is not reported.
    const landed = fsSync.fence();
    fsSync.writeFileSync('/beside', encoder.encode('beside'));
    files.resumeOne();
    await landed;
    await turns();
    expect(answer).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toMatch(/did not settle/);
  } finally {
    vi.useRealTimers();
  }
  files.drop();
  fsSync.closeAll();
});

it('neither waits on a disk given up nor drops what its batch took along', async () => {
  const files = disk();
  const { fsSync, save: make, signal } = await side(files);
  const dir = '/.rifty-twins+x';
  fsSync.mkdirSync(dir);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const save = make();
    expect(await save.flush(dir, signal)).toBeNull();
    files.limit(MB);
    files.pause();
    fsSync.writeFileSync(`${dir}/package`, new Uint8Array(2 * MB));
    fsSync.writeFileSync('/data.db', encoder.encode('new'));
    const said = save.flush(dir, signal);
    expect(await failed(fsSync)).toBeGreaterThan(0);
    await turns();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(await said).toMatch(/did not settle/);
    fsSync.rmSync(dir, { recursive: true });
    await save.refused(dir);
  } finally {
    vi.useRealTimers();
  }
  // The disk answers at last, and refuses: what is left goes behind.
  files.resume();
  await fsSync.fence();
  expect(await unsaved(fsSync)).toEqual([]);
  fsSync.closeAll();
});

it('does not wait on a cache given up, though its write has ended after all', async () => {
  const files = disk();
  const { fsSync, save: make, signal } = await side(files);
  const dir = '/.rifty-twins+x';
  fsSync.mkdirSync(dir);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const save = make();
    expect(await save.flush(dir, signal)).toBeNull();
    files.pause();
    fsSync.writeFileSync(`${dir}/package`, encoder.encode('package'));
    const said = save.flush(dir, signal);
    expect(await failed(fsSync)).toBe(1);
    await turns();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(await said).toMatch(/did not settle/);
    // Nor does the answer that comes too late ask the store: a closed project's may be another's by then.
    const asks = vi.spyOn(fsSync, 'flush');
    files.resume();
    await fsSync.fence();
    await turns();
    expect(asks).not.toHaveBeenCalled();
    asks.mockRestore();
    files.pause();
    fsSync.rmSync(dir, { recursive: true });
    let ended = false;
    void save.refused(dir).then(() => {
      ended = true;
    });
    expect(await failed(fsSync)).toBe(1);
    await turns();
    expect(ended).toBe(true);
  } finally {
    vi.useRealTimers();
  }
  files.drop();
  fsSync.closeAll();
});

// A refused batch is atomic: whatever is written again of it, the disk keeps the only copy of what is not saved.
const KB = 1024;
const lots = (size = 512 * KB) => new Uint8Array(size).fill(7);
type Fs = Awaited<ReturnType<typeof page>>['authority'];
const only: readonly {
  readonly what: string;
  readonly before: (fs: Fs, at: string) => void;
  /** Refused before the package. */
  readonly early?: (fs: Fs, at: string) => void;
  readonly writes: (fs: Fs, at: string) => void;
  /** In a batch of its own, refused too: after the package's, before the cache's removal. */
  readonly later?: (fs: Fs, at: string) => void;
  /** As the disk is given that batch, with `other`: behind it, and it lands. */
  readonly last?: (fs: Fs, at: string) => void;
  /** What the disk must still have, 512 KB of it. */
  readonly kept: string;
}[] = [
  {
    what: 'rotated, a small new file at its name',
    before: (fs, at) => fs.writeFileSync(`${at}/log`, lots()),
    writes: (fs, at) => {
      fs.renameSync(`${at}/log`, `${at}/log.1`);
      fs.writeFileSync(`${at}/log`, encoder.encode('new'));
    },
    kept: 'log',
  },
  {
    what: 'copied, then emptied',
    before: (fs, at) => fs.writeFileSync(`${at}/log`, lots()),
    writes: (fs, at) => {
      fs.writeFileSync(`${at}/log.1`, lots());
      fs.writeFileSync(`${at}/log`, new Uint8Array());
    },
    kept: 'log',
  },
  {
    what: 'moved with its directory, a link at the name',
    before: (fs, at) => {
      fs.mkdirSync(`${at}/d`, {});
      fs.writeFileSync(`${at}/d/big`, lots());
    },
    writes: (fs, at) => {
      fs.renameSync(`${at}/d`, `${at}/d.bak`);
      fs.symlinkSync('d.bak', `${at}/d`);
    },
    kept: 'd/big',
  },
  {
    what: 'moved, a directory with a small file at its name',
    before: (fs, at) => fs.writeFileSync(`${at}/a`, lots()),
    writes: (fs, at) => {
      fs.renameSync(`${at}/a`, `${at}/b`);
      fs.mkdirSync(`${at}/a`, {});
      fs.writeFileSync(`${at}/a/x`, encoder.encode('x'));
    },
    kept: 'a',
  },
  {
    what: 'moved, its new name written once more by the next refused batch',
    before: (fs, at) => fs.writeFileSync(`${at}/a`, lots()),
    writes: (fs, at) => fs.renameSync(`${at}/a`, `${at}/b`),
    later: (fs, at) => fs.writeFileSync(`${at}/b`, lots(600 * KB)),
    kept: 'a',
  },
  {
    what: 'copied, then removed by the next refused batch',
    before: (fs, at) => fs.writeFileSync(`${at}/a`, lots()),
    writes: (fs, at) => fs.writeFileSync(`${at}/b`, lots()),
    later: (fs, at) => {
      fs.rmSync(`${at}/a`, {});
      fs.writeFileSync(`${at}/other`, lots());
    },
    last: (fs, at) => fs.rmSync(`${at}/other`, {}),
    kept: 'a',
  },
  {
    what: 'moved with its directory before the package, the directory made again',
    before: (fs, at) => {
      fs.mkdirSync(`${at}/d`, {});
      fs.writeFileSync(`${at}/d/big`, lots());
    },
    early: (fs, at) => fs.renameSync(`${at}/d`, `${at}/d.old`),
    writes: (fs, at) => {
      fs.mkdirSync(`${at}/d`, {});
      fs.writeFileSync(`${at}/d/x`, encoder.encode('x'));
    },
    kept: 'd/big',
  },
  {
    what: 'written bigger before the package, then rotated',
    before: (fs, at) => fs.writeFileSync(`${at}/log`, lots()),
    early: (fs, at) => fs.writeFileSync(`${at}/log`, lots(600 * KB)),
    writes: (fs, at) => {
      fs.renameSync(`${at}/log`, `${at}/log.1`);
      fs.writeFileSync(`${at}/log`, encoder.encode('new'));
    },
    kept: 'log',
  },
  {
    what: 'moved on by the next refused batch',
    before: (fs, at) => fs.writeFileSync(`${at}/a`, lots()),
    writes: (fs, at) => fs.renameSync(`${at}/a`, `${at}/b`),
    later: (fs, at) => fs.renameSync(`${at}/b`, `${at}/c`),
    kept: 'a',
  },
  {
    what: 'moved out of a directory the next refused batch removes',
    before: (fs, at) => {
      fs.mkdirSync(`${at}/d`, {});
      fs.writeFileSync(`${at}/d/a`, lots());
    },
    writes: (fs, at) => fs.renameSync(`${at}/d/a`, `${at}/b`),
    later: (fs, at) => {
      fs.rmSync(`${at}/d`, { recursive: true });
      fs.writeFileSync(`${at}/other`, lots());
    },
    // Of the refused removal nothing big is left: by itself it would land.
    last: (fs, at) => fs.rmSync(`${at}/other`, {}),
    kept: 'd/a',
  },
];
it.each(only)(
  'keeps the only copy of a big file: $what',
  async ({ before, early, writes, later, last, kept }) => {
    const files = disk();
    const one = await page(files);
    const root = dirname(dirname(one.main));
    before(one.authority, root);
    expect(await failed(one.fsSync)).toBe(0);
    if (early) {
      files.limit(256 * KB);
      early(one.authority, root);
      expect(await failed(one.fsSync)).toBeGreaterThan(0);
    }
    const served = holdAtTarball(files, one);
    const refused = expect(one.load()).rejects.toThrow(/no room on the disk/);
    await inOneBatch(
      files,
      storeOf(one),
      served,
      () => {
        files.limit(256 * KB);
        writes(one.authority, root);
      },
      () => {
        later?.(one.authority, root);
        if (later) void one.fsSync.flush();
        files.onBatch((paths) => {
          if (!paths.includes(`${root}/other`)) return;
          files.onBatch(() => {});
          last?.(one.authority, root);
        });
      },
    );
    await refused;
    expect(await failed(one.fsSync)).toBeGreaterThan(0);
    const disked = await reopened(files, one);
    expect(Buffer.compare(disked.readFileBytesSync(`${root}/${kept}`), lots())).toBe(0);
    disked.closeAll();
  },
);

it('saves the files beside a directory that became a link in the refused batch', async () => {
  const files = disk();
  const one = await page(files);
  const root = dirname(dirname(one.main));
  const { refused } = await refusedWith(files, one, () => {
    files.limit(MB);
    one.authority.writeFileSync(`${root}/data.db`, encoder.encode('new'));
    one.authority.mkdirSync(`${root}/d`, {});
    one.authority.writeFileSync(`${root}/d/f`, encoder.encode('f'));
    one.authority.rmSync(`${root}/d`, { recursive: true });
    one.authority.symlinkSync('src', `${root}/d`);
  });
  await refused;
  expect(await failed(one.fsSync)).toBe(0);
  const later = await reopened(files, one);
  expect(text(later, `${root}/data.db`)).toBe('new');
  expect(later.readlinkSync(`${root}/d`)).toBe('src');
  later.closeAll();
});

it('ends on a moved directory whose files fit one by one and not together', async () => {
  const files = disk();
  const one = await page(files);
  const root = dirname(dirname(one.main));
  one.authority.mkdirSync(`${root}/d`, {});
  for (const name of ['a', 'b', 'c'])
    one.authority.writeFileSync(`${root}/d/${name}`, lots(400 * KB));
  expect(await failed(one.fsSync)).toBe(0);
  const { refused, batches } = await refusedWith(
    files,
    one,
    () => {
      files.limit(MB);
      one.authority.renameSync(`${root}/d`, `${root}/e`);
    },
    // Room at last: a loop ends too, and is counted.
    (_paths, batch) => {
      if (batch === 40) files.limit(Number.POSITIVE_INFINITY);
    },
  );
  await refused;
  expect(batches()).toBeLessThan(40);
  one.fsSync.closeAll();
});

/** Two writes in a row that run out of stack on their way to the drain (E07), on a disk `full` from then
 * on: the store cannot tell which, and no batch saves the whole tree. */
async function loseTwoWrites(fs: OpfsFsSync, full: () => void): Promise<void> {
  const write = (path: string) => {
    try {
      fs.writeFileSync(path, new Uint8Array([1]));
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
    }
  };
  const both = (..._slots: number[]) => {
    write('/one');
    write('/two');
  };
  // Every function runs at the bottom first: a lazy compile at the end of the stack always throws.
  for (let index = 0; index < 3; index += 1) {
    both();
    await fs.flush();
  }
  full();
  const atHeight = (height: number, slots: number[]) => {
    const down = (): number => {
      let below: number;
      try {
        below = down() + 1;
      } catch {
        return 0;
      }
      if (below === height) both(...slots);
      return below;
    };
    down();
  };
  for (let height = 1; height < 100; height += 1)
    for (let slots = 0; slots < 17; slots += 1) {
      atHeight(height, new Array<number>(slots).fill(0));
      if ((await fs.flush()).failures.some(({ path }) => path === '/')) return;
    }
  throw new Error('no two writes in a row were lost');
}

it('tells a twin its files are not saved when the store lost changes it cannot name', async () => {
  const files = disk();
  const { fsSync } = await installOpfsFs(files.directory, { layout: 'replica' });
  const twins = twinSave(fsSync, '/twins/');
  const saved = () => twins.flush('/twins/a', new AbortController().signal);
  expect(await saved()).toBeNull();
  await loseTwoWrites(fsSync, () => files.limit(0));
  expect(await saved()).toBe('not saved'); // no failure names a file of the twin
  // The disk refuses the twin's own file: its reason, not the lost changes'.
  fsSync.mkdirSync('/twins/a', { recursive: true });
  fsSync.writeFileSync('/twins/a/bin.js', new Uint8Array([1]));
  expect(await saved()).toBe('no room on the disk');
  files.limit(Number.POSITIVE_INFINITY);
  fsSync.writeFileSync('/later', new Uint8Array([1]));
  expect(await saved()).toBeNull();
});
