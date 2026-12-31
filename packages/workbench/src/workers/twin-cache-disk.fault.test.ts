/**
 * A twin's cache beside the disk (ADR-0614, correction 2026-12-29): slow is waited for, not refused. The real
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
import { createNoCoiInstallContext } from './no-coi-install-context.ts';
import { TWIN_CACHE_PREFIX } from './no-coi-project-fs.ts';
import { createTwinPreparation } from './no-coi-twin-preparation.ts';
import { createOwnerVfsAuthorityComposition } from './owner-vfs-authority.ts';
import { createPlaygroundProjectAuthority } from './playground-project-authority.ts';
import { TWIN_SAVE_TIMEOUT_MS, twinSave } from './twin-save.ts';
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
  let why = '';
  let gate: Promise<void> | null = null;
  let open = () => {};
  const directory = nativeReplica(async (step, size) => {
    if (step !== 'segment.write') return;
    await gate;
    if (size > room) throw new DOMException(why, 'QuotaExceededError');
  });
  return {
    directory,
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

type Store = { readonly fsSync: OpfsFsSync; readonly fs: FsSync; readonly container: string };
/** Until delivery has written the package's files, the last of them its marker. */
async function cacheWritten(store: Store) {
  await vi.waitFor(() => {
    const cache = store.fs
      .readdirSync(store.container)
      .find((entry) => /^\.(twin|rifty-twins)\+/.test(entry.name));
    const marker = `${store.container === '/' ? '' : store.container}/${cache?.name}/.rifty-twin-ready.json`;
    expect(cache !== undefined && store.fs.existsSync(marker)).toBe(true);
  });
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
  const flushes = vi.spyOn(store.fsSync, 'flush');
  await served;
  const before = flushes.mock.calls.length;
  await vi.waitFor(() => expect(flushes.mock.calls.length).toBeGreaterThan(before));
  writes();
  files.resumeOne();
  await cacheWritten(store);
  held();
  files.resume();
  flushes.mockRestore();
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

const turns = async (count = 20) => {
  for (let turn = 0; turn < count; turn++) await new Promise((next) => setImmediate(next));
};

// E04: what a report listed as not saved yet is not what the disk refused on its own.
it('saves a small write held behind the disk, listed before the package, that shared its refused batch', async () => {
  const files = disk();
  const one = await page(files, REPORT_MS);
  const data = `${dirname(dirname(one.main))}/data.db`;
  one.authority.writeFileSync(data, encoder.encode('old'));
  expect(await failed(one.fsSync)).toBe(0);
  one.onTarball(() => {
    files.pause();
    one.authority.writeFileSync(`${dirname(one.main)}/earlier`, encoder.encode('earlier'));
    void one.fsSync.flush();
    // Behind the held write: the report after the download lists it.
    one.authority.writeFileSync(data, encoder.encode('new'));
  });
  const loading = one.load();
  const refused = expect(loading).rejects.toThrow(/no room on the disk/);
  await pastReport(one.fsSync, loading);
  await cacheWritten(storeOf(one));
  files.limit(1024 * 1024);
  files.resume();
  await refused;
  expect(await failed(one.fsSync)).toBe(0);
  await one.leave();

  const two = await page(files);
  expect(text(two.authority, data)).toBe('new');
  await two.leave();
});

it('saves a small rewrite of a file the disk refused before, that shared the refused batch', async () => {
  const files = disk();
  const one = await page(files);
  const again = `${dirname(dirname(one.main))}/again`;
  files.limit(1024 * 1024);
  one.authority.writeFileSync(again, new Uint8Array(2 * 1024 * 1024));
  expect(await failed(one.fsSync)).toBe(1);
  const served = holdAtTarball(files, one);
  const refused = expect(one.load()).rejects.toThrow(/no room on the disk/);
  await inOneBatch(files, storeOf(one), served, () => {
    one.authority.writeFileSync(again, encoder.encode('rewritten'));
  });
  await refused;
  expect(await failed(one.fsSync)).toBe(0);
  await one.leave();

  const two = await page(files);
  expect(text(two.authority, again)).toBe('rewritten');
  await two.leave();
});

it('saves a small file of the refused batch past a file too big for the disk written after it', async () => {
  const files = disk();
  const one = await page(files);
  const root = dirname(dirname(one.main));
  const served = holdAtTarball(files, one);
  const refused = expect(one.load()).rejects.toThrow(/no room on the disk/);
  await inOneBatch(
    files,
    storeOf(one),
    served,
    () => {
      files.limit(1024 * 1024);
      one.authority.writeFileSync(`${root}/data.db`, encoder.encode('new'));
    },
    // A batch of its own, between the refused one and the cache's removal.
    () => {
      one.authority.writeFileSync(`${root}/big`, new Uint8Array(2 * 1024 * 1024));
      void one.fsSync.flush();
    },
  );
  await refused;
  const report = await one.fsSync.flush();
  expect(report.failures.map((failure) => failure.path)).toEqual([`${root}/big`]);
  one.fsSync.closeAll();
  resetSyncMirror();

  const { fsSync: later } = await installOpfsFs(files.directory, { layout: 'replica' });
  expect(text(later, `${root}/data.db`)).toBe('new');
  later.closeAll();
});

it('gives the package once it has landed, though a write queued before its report is held', async () => {
  const files = disk();
  // Long enough that the write beside is queued before the report.
  const one = await page(files, 2_000);
  one.onTarball(files.pause);
  const loading = one.load();
  let path: string | undefined;
  void loading.then((root) => {
    path = root;
  });
  await cacheWritten(storeOf(one));
  await turns();
  one.authority.writeFileSync(`${dirname(one.main)}/beside`, encoder.encode('beside'));
  await pastReport(one.fsSync, loading);
  files.resumeOne();
  // Its own report waits for the write beside, at most its report time.
  await vi.waitFor(() => expect(path).toBeDefined(), { timeout: 5_000, interval: 20 });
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
    ioReportTimeoutMs: REPORT_MS,
  });
  const dir = '/.rifty-twins+x';
  fsSync.mkdirSync(dir);
  expect(await failed(fsSync)).toBe(0);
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
