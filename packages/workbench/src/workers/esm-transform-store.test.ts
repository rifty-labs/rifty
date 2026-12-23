/**
 * ADR-0631 over the Workbench transport: guest children (worker_threads: the production loader
 * and store client) over real SAB sync-RPC rings to the production owner store on this thread.
 * Every child's outcome is compared with a child without a store (main's path).
 */
import { Worker } from 'node:worker_threads';
import { SyncRpcDispatcher, createSabRing, encodeBinaryRequest } from '@riftydev/kernel';
import {
  ESM_STORE_MIN_SOURCE,
  ESM_STORE_PUT,
  createEsmTransformStoreClient,
  encodeEsmStorePut,
} from '@riftydev/runtime-js/internal';
import { afterEach, describe, expect, it } from 'vitest';
import { guestEsmTransformStore } from './guest-esm-transform-store.ts';
import {
  ESM_STORE_MAX_BYTES,
  type OwnerEsmTransformStore,
  createOwnerEsmTransformStore,
  installProjectEsmTransformStore,
} from './owner-esm-transform-store.ts';
import type {
  ChildReply,
  EntryOutcome,
  StoreChildData,
} from './test-fixtures/esm-transform-store.test.child.ts';

const HELPER = new URL('./test-fixtures/esm-transform-store.test.child.ts', import.meta.url);
const live = new Set<Worker>();
afterEach(async () => {
  await Promise.all([...live].map((worker) => worker.terminate()));
  live.clear();
});

function run(data: StoreChildData): Promise<ChildReply> {
  const worker = new Worker(HELPER, { execArgv: ['--import', 'tsx'], workerData: data });
  live.add(worker);
  return new Promise((resolve, reject) => {
    worker.once('message', resolve);
    worker.once('error', reject);
  });
}

async function child(data: StoreChildData): Promise<readonly EntryOutcome[]> {
  return (await run(data)).outcomes;
}

/** Above the 64 KiB floor; every observable this PR could change, in `report`. */
function program(pad = 'x'): Record<string, string> {
  return {
    'm.mjs': [
      "import { dep } from './dep.mjs';",
      "import * as cyc from './cyc.mjs';",
      `export const pad = '${pad.repeat(70_000)}';`,
      'const tla = await Promise.resolve(42);',
      'function where() {',
      "  return new Error('here').stack.split('\\n')[1].trim();",
      '}',
      'export const report = {',
      '  url: import.meta.url, filename: import.meta.filename, dep, tla, where: where(),',
      "  dyn: (await import('./dyn.mjs')).v, cyc: cyc.c(), keys: Object.keys(cyc), head: pad.slice(0, 3),",
      '};',
      'export default 7;',
      '',
    ].join('\n'),
    'dep.mjs': 'export const dep = "dep";\n',
    'dyn.mjs': 'export const v = "dyn";\n',
    'cyc.mjs': "import { pad } from './m.mjs';\nexport function c() { return pad.length; }\n",
    'bad.mjs': `export const pad = '${'x'.repeat(70_000)}';\nexport const = ;\n`,
    'throws.mjs': `export const pad = '${'x'.repeat(70_000)}';\n\nthrow new Error('boom on line 3');\n`,
  };
}

function at(root: string, files: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(files).map(([name, text]) => [`${root}/${name}`, text]));
}

/** The production store, its reads and writes counted at its one writer and one reader. */
function owner(store: OwnerEsmTransformStore = createOwnerEsmTransformStore()) {
  const dispatcher = new SyncRpcDispatcher();
  // `served`: records the children's clients handed their loaders.
  const counts = { hits: 0, misses: 0, admits: 0, served: 0, keys: [] as string[] };
  const counted: OwnerEsmTransformStore = {
    admit(key, record) {
      counts.admits++;
      counts.keys.push(key);
      store.admit(key, record);
    },
    read(key) {
      const record = store.read(key);
      if (record === undefined) counts.misses++;
      else counts.hits++;
      return record;
    },
    get bytes() {
      return store.bytes;
    },
  };
  let close: (() => void) | undefined = installProjectEsmTransformStore(dispatcher, counted);
  return {
    dispatcher,
    store,
    counts,
    close() {
      close?.();
      close = undefined;
    },
    async child(data: Omit<StoreChildData, 'sab'>): Promise<readonly EntryOutcome[]> {
      const { sab, ring } = createSabRing();
      dispatcher.attach(ring);
      try {
        const reply = await run({ ...data, sab });
        counts.served += reply.served;
        return reply.outcomes;
      } finally {
        dispatcher.detach(ring);
      }
    },
  };
}

const P = '/home/project';

describe('ESM transform store (ADR-0631)', () => {
  it('a second process runs the first one’s plan: no transform, what main runs', async () => {
    const data = { files: at(P, program()), entries: [`${P}/m.mjs`] };
    const main = await child(data);
    expect(main[0]).toMatchObject({ report: { tla: 42, dyn: 'dyn', cyc: 70_000 } });
    const o = owner();
    expect(await o.child(data)).toEqual(main);
    expect(o.counts).toMatchObject({ hits: 0, misses: 1, admits: 1 });
    expect(await o.child(data)).toEqual(main);
    // The hit: the plan reached the loader and no transform made a new one to offer.
    expect(o.counts).toMatchObject({ hits: 1, misses: 1, admits: 1, served: 1 });
  }, 60_000);

  it('a record carries the async context rewrite, a source with its name in it too', async () => {
    const text = [
      `const pad = '${'x'.repeat(70_000)}';`,
      'const ª = 2; await 1;',
      'const where = async () => { await 1; await ª; return new Error("x").stack.split("\\n")[1]; };',
      'export const report = await where();',
    ].join('\n');
    const data = { files: at(P, { 'm.mjs': text }), entries: [`${P}/m.mjs`] };
    const o = owner();
    const first = await o.child(data);
    expect(first[0]).toMatchObject({ report: expect.stringMatching(/m\.mjs:\d+:54\)/) });
    expect(await o.child(data)).toEqual(first);
    expect(o.counts).toMatchObject({ hits: 1, admits: 1, served: 1 });
  }, 60_000);

  it('a module that fails to transform throws as main, every time; nothing is stored', async () => {
    const data = { files: at(P, program()), entries: [`${P}/bad.mjs`, `${P}/throws.mjs`] };
    const main = await child(data);
    expect(main[0]).toMatchObject({ message: expect.stringMatching(/Failed to parse ESM source/) });
    expect(main[1]).toMatchObject({ message: 'boom on line 3' });
    const o = owner();
    expect(await o.child(data)).toEqual(main);
    expect(await o.child(data)).toEqual(main);
    // `throws.mjs` transforms (its throw is evaluation's) and is reused; `bad.mjs` never stored.
    expect(o.counts).toMatchObject({ admits: 1, hits: 1, misses: 3 });
  }, 60_000);

  it('the same bytes at two paths: one plan, each path’s own url, stack and errors', async () => {
    const files = { ...at(`${P}/a`, program()), ...at(`${P}/b`, program()) };
    const a = { files, entries: [`${P}/a/m.mjs`] };
    const b = { files, entries: [`${P}/b/m.mjs`] };
    const mainB = await child(b);
    expect(mainB[0]).toMatchObject({ report: { url: `file://${P}/b/m.mjs` } });
    const o = owner();
    await o.child(a);
    expect(await o.child(b)).toEqual(mainB);
    expect(o.counts).toMatchObject({ admits: 1, hits: 1 });
  }, 60_000);

  it('two modules at one path over time, same size and mtime: the new bytes miss', async () => {
    const v1 = { files: at(P, program('x')), entries: [`${P}/m.mjs`] };
    const v2 = { files: at(P, program('y')), entries: [`${P}/m.mjs`] };
    expect(v2.files[`${P}/m.mjs`]?.length).toBe(v1.files[`${P}/m.mjs`]?.length);
    const main2 = await child(v2);
    const o = owner();
    await o.child(v1);
    expect(await o.child(v2)).toEqual(main2);
    expect(main2[0]).toMatchObject({ report: { head: 'yyy' } });
    expect(o.counts).toMatchObject({ admits: 2, hits: 0, misses: 2 });
  }, 60_000);

  it('another transform version misses', async () => {
    const data = { files: at(P, program()), entries: [`${P}/m.mjs`] };
    const o = owner();
    await o.child(data);
    await o.child({ ...data, codeId: 'other-transform' });
    expect(o.counts).toMatchObject({ admits: 2, hits: 0, misses: 2 });
    expect(new Set(o.counts.keys).size).toBe(2);
  }, 60_000);

  // A project mounted at `/` covers `/.rifty`: its reserved `.rifty` (twins included) still never asks.
  for (const publicRoot of [P, '/'])
    it(`twin and npm-image paths never ask the store, even for bytes it holds (project at ${publicRoot})`, async () => {
      const twin = '/.rifty/twins/x@1.0.0/node_modules/x';
      const image = '/usr/local/lib/node_modules/npm/lib';
      const files = { ...at(P, program()), ...at(twin, program()), ...at(image, program()) };
      const o = owner();
      await o.child({ files, entries: [`${P}/m.mjs`], publicRoot });
      expect(o.counts).toMatchObject({ admits: 1, misses: 1, hits: 0 });
      const data = { files, entries: [`${twin}/m.mjs`, `${image}/m.mjs`], publicRoot };
      expect(await o.child(data)).toEqual(await child(data));
      expect(o.counts).toMatchObject({ admits: 1, misses: 1, hits: 0 });
    }, 60_000);

  for (const publicRoot of [P, '/'])
    it(`one process: the same bytes at a writable path, then at a twin path; the twin never asks (project at ${publicRoot})`, async () => {
      const twin = '/.rifty/twins/x@1.0.0/node_modules/x';
      const files = { ...at(P, program()), ...at(twin, program()) };
      const data = { files, entries: [`${P}/m.mjs`, `${twin}/m.mjs`], publicRoot };
      const o = owner();
      expect(await o.child(data)).toEqual(await child(data));
      expect(o.counts).toMatchObject({ admits: 1, misses: 1, hits: 0 });
    }, 60_000);

  it('pnpm’s place under /usr/local is a guest’s to write: it asks', async () => {
    const pnpm = '/usr/local/lib/node_modules/pnpm/dist';
    const data = { files: at(pnpm, program()), entries: [`${pnpm}/m.mjs`] };
    const o = owner();
    await o.child(data);
    expect(await o.child(data)).toEqual(await child(data));
    expect(o.counts).toMatchObject({ admits: 1, hits: 1 });
  }, 60_000);

  it('no store (never installed, or the project closed) runs as main; reopen starts empty', async () => {
    const data = { files: at(P, program()), entries: [`${P}/m.mjs`] };
    const main = await child(data);
    const o = owner();
    await o.child(data);
    o.close();
    expect(await o.child(data)).toEqual(main);
    expect(o.counts).toMatchObject({ admits: 1, hits: 0 });
    const reopened = owner();
    expect(await reopened.child(data)).toEqual(main);
    expect(reopened.counts).toMatchObject({ admits: 1, hits: 0, misses: 1 });
  }, 60_000);
});

describe('ESM transform store faults (ADR-0631; fault-classes.md)', () => {
  it('quota: holds exactly 16 MiB, then drops the least recently used', () => {
    const store = createOwnerEsmTransformStore();
    expect(ESM_STORE_MAX_BYTES).toBe(16_777_216);
    const quarter = ESM_STORE_MAX_BYTES / 4;
    for (const key of ['a', 'b', 'c', 'd']) store.admit(key, new Uint8Array(quarter - 1));
    expect(store.bytes).toBe(ESM_STORE_MAX_BYTES);
    for (const key of ['a', 'b', 'c', 'd']) expect(store.read(key)?.length).toBe(quarter - 1);
    store.read('a'); // 'b' is now the least recently used
    store.admit('e', new Uint8Array(0));
    expect(store.read('b')).toBeUndefined();
    expect(store.read('a')?.length).toBe(quarter - 1);
    expect(store.bytes).toBe(ESM_STORE_MAX_BYTES - quarter + 1);
    const held = store.bytes;
    store.admit('huge', new Uint8Array(ESM_STORE_MAX_BYTES));
    expect(store.read('huge')).toBeUndefined();
    // Refused before eviction: nothing left for it.
    expect(store.bytes).toBe(held);
  });

  it('concurrent-same-key: two processes transform at once, both run main’s code, one record', async () => {
    const data = { files: at(P, program()), entries: [`${P}/m.mjs`] };
    const main = await child(data);
    const o = owner();
    // Both gets answer before either put: the race at its worst, every run.
    const putBarrier = { counter: new SharedArrayBuffer(4), parties: 2 };
    const both = [o.child({ ...data, putBarrier }), o.child({ ...data, putBarrier })];
    expect(await Promise.all(both)).toEqual([main, main]);
    expect(o.counts).toMatchObject({ admits: 2, misses: 2 });
    // One record, counted once: both offered the same key.
    const [key] = o.counts.keys as [string];
    expect(o.counts.keys).toEqual([key, key]);
    expect(o.store.bytes).toBe(key.length + (o.store.read(key)?.length ?? 0));
    expect(await o.child(data)).toEqual(main);
    expect(o.counts).toMatchObject({ admits: 2, hits: 1 });
  }, 60_000);

  it('first write wins: a later record for a held key changes nothing', () => {
    const store = createOwnerEsmTransformStore();
    const first = new Uint8Array([1, 2, 3]);
    store.admit('k', first);
    store.admit('k', new Uint8Array([9, 9, 9, 9]));
    expect(store.read('k')).toBe(first);
    expect(store.bytes).toBe('k'.length + first.length);
  });

  it('corrupt-input: a put without a decoded frame is ignored, never thrown; a frame is admitted', () => {
    const store = createOwnerEsmTransformStore();
    const dispatcher = new SyncRpcDispatcher();
    installProjectEsmTransformStore(dispatcher, store);
    const put = (payload: unknown) => dispatcher.dispatch({ method: ESM_STORE_PUT, payload });
    const bad = [
      {},
      null,
      'k',
      { key: 'k' },
      { key: 'k', record: 'r' },
      { key: 1, record: new Uint8Array(1) },
    ];
    expect(bad.map(put)).toEqual(bad.map(() => null));
    const frame = (payload: Uint8Array) =>
      dispatcher.dispatch({ binary: true, method: ESM_STORE_PUT, payload });
    expect(frame(new Uint8Array(0))).toBeNull();
    expect(store.bytes).toBe(0);
    expect(frame(encodeEsmStorePut('k', 'r'))).toBeNull();
    expect(store.read('k')).toEqual(new TextEncoder().encode('r'));
  });

  it('corrupt-input: a record this code cannot use is a miss, the module transforms as main', async () => {
    const data = { files: at(P, program()), entries: [`${P}/m.mjs`] };
    const main = await child(data);
    const first = owner();
    await first.child(data);
    const [key] = first.counts.keys as [string];
    const good = JSON.parse(new TextDecoder().decode(first.store.read(key))) as unknown[][][][];
    (good[0]?.[0]?.[0] as unknown[])[1] = 1e9; // an edit past the source's end
    const records = [
      new TextEncoder().encode('not a record'),
      new TextEncoder().encode('[1,2,3]'),
      new TextEncoder().encode(JSON.stringify(good)),
    ];
    for (const record of records) {
      const lied = createOwnerEsmTransformStore();
      lied.admit(key, record);
      const o = owner(lied);
      expect(await o.child(data)).toEqual(main);
      expect(o.counts).toMatchObject({ hits: 1, admits: 1 });
    }
  }, 60_000);

  it('torn-state: a caller dead mid-put leaves no record; a whole frame is all or nothing', async () => {
    const data = { files: at(P, program()), entries: [`${P}/m.mjs`] };
    const first = owner();
    await first.child(data);
    const [key] = first.counts.keys as [string];
    const frame = encodeBinaryRequest(
      ESM_STORE_PUT,
      encodeEsmStorePut(key, new TextDecoder().decode(first.store.read(key))),
    );
    // Dead while writing: half a frame, the request never leaves WRITING.
    const o = owner();
    const dead = createSabRing();
    o.dispatcher.attach(dead.ring);
    const words = new Int32Array(dead.sab);
    const state = dead.ring.header.REQ_STATE >> 2;
    expect(Atomics.compareExchange(words, state, 0, 3)).toBe(0);
    new Uint8Array(dead.sab).set(
      frame.subarray(0, frame.length >> 1),
      dead.ring.header.REQ_PAYLOAD_OFFSET,
    );
    // Published, then dead before reading its reply: the owner takes the whole frame.
    const late = createSabRing();
    o.dispatcher.attach(late.ring);
    late.ring.writeRequest(frame);
    await late.ring.waitReplyAsync(10_000);
    expect(Atomics.load(words, state)).toBe(3);
    o.dispatcher.detach(dead.ring);
    o.dispatcher.detach(late.ring);
    // One admit, the whole record: the torn half was never read.
    expect(o.counts.admits).toBe(1);
    expect(o.store.read(key)).toEqual(first.store.read(key));
    expect(await o.child(data)).toEqual(await child(data));
    expect(o.counts).toMatchObject({ hits: 1, admits: 1 });
  }, 60_000);
});

describe('ESM transform store client keys (ADR-0631)', () => {
  /** The production client over the owner's own dispatch (the wire frames, no ring). */
  async function filled() {
    const files = at(P, program());
    const source = files[`${P}/m.mjs`] ?? '';
    const o = owner();
    await o.child({ files, entries: [`${P}/m.mjs`] });
    const client = createEsmTransformStoreClient({
      call: (method, payload) => o.dispatcher.dispatch({ method, payload }),
      callBinary: (method, payload) => o.dispatcher.dispatch({ binary: true, method, payload }),
      admits: () => true,
    });
    const record = client.get(`${P}/m.mjs`, source, true);
    if (record === undefined) throw new Error('the child did not fill the store');
    o.counts.hits = 0;
    o.counts.misses = 0;
    o.counts.admits = 0;
    return { o, client, source, record };
  }

  it('asks from 64 KiB of source, never below', async () => {
    const { o, client, record } = await filled();
    expect(ESM_STORE_MIN_SOURCE).toBe(65_536);
    client.put(`${P}/a.mjs`, 'x'.repeat(65_535), true, record);
    expect(client.get(`${P}/a.mjs`, 'x'.repeat(65_535), true)).toBeUndefined();
    expect(o.counts).toMatchObject({ hits: 0, misses: 0, admits: 0 });
    client.put(`${P}/a.mjs`, 'x'.repeat(65_536), true, record);
    expect(client.get(`${P}/a.mjs`, 'x'.repeat(65_536), true)).toStrictEqual(record);
    expect(o.counts).toMatchObject({ hits: 1, misses: 0, admits: 1 });
  }, 60_000);

  it('a source with a lone surrogate never asks (its UTF-8 equals another source’s)', async () => {
    const { o, client, record } = await filled();
    const lone = `${'x'.repeat(70_000)}\uD800`;
    client.put(`${P}/a.mjs`, lone, true, record);
    expect(client.get(`${P}/a.mjs`, `${'x'.repeat(70_000)}\uFFFD`, true)).toBeUndefined();
    expect(client.get(`${P}/a.mjs`, lone, true)).toBeUndefined();
    expect(o.counts).toMatchObject({ hits: 0, misses: 1, admits: 0 });
  }, 60_000);

  it('turns off for good after a transport failure: no further request, cold or warm', async () => {
    const { source, record } = await filled();
    const failing = {
      'get throws': [
        () => {
          throw new Error('no handler');
        },
        () => null,
      ],
      'get answers no bytes': [() => null, () => null],
      'put throws': [
        () => new Uint8Array(0),
        () => {
          throw new Error('closed');
        },
      ],
    } as const;
    const sent: Record<string, string[]> = {};
    for (const [name, [get, put]] of Object.entries(failing)) {
      const methods: string[] = [];
      const client = createEsmTransformStoreClient({
        call: (method) => {
          methods.push(method);
          return get();
        },
        callBinary: (method) => {
          methods.push(method);
          return put();
        },
        admits: () => true,
      });
      for (let round = 0; round < 2; round++) {
        expect(client.get(`${P}/m.mjs`, source, true)).toBeUndefined();
        client.put(`${P}/m.mjs`, source, true, record);
      }
      sent[name] = methods;
    }
    expect(sent).toEqual({
      'get throws': ['esmStore.get'],
      'get answers no bytes': ['esmStore.get'],
      'put throws': ['esmStore.get', 'esmStore.put'],
    });
  }, 60_000);

  it('only a realm stamped direct gets a client: relayed or unstamped realms never ask, even warm', async () => {
    const { o, source, record } = await filled();
    const asked: Record<string, string[] | 'no client'> = {};
    for (const relayed of [true, undefined, false]) {
      const methods: string[] = [];
      const client = guestEsmTransformStore(
        (method, payload) => {
          methods.push(method);
          return o.dispatcher.dispatch({ method, payload });
        },
        (method, payload) => {
          methods.push(method);
          return o.dispatcher.dispatch({ binary: true, method, payload });
        },
        { relayed, remoteFsRoot: '/owner/project', publicRoot: P, originalNpm: true },
      );
      if (client === undefined) {
        asked[String(relayed)] = 'no client';
        continue;
      }
      expect(client.get(`${P}/m.mjs`, source, true)).toStrictEqual(record);
      asked[String(relayed)] = methods;
    }
    expect(asked).toEqual({ true: 'no client', undefined: 'no client', false: ['esmStore.get'] });
    expect(o.counts).toMatchObject({ hits: 1, misses: 0 });
  }, 60_000);

  it('the top-level-await marking (shared realm or not) is part of the key', async () => {
    const { o, client, source, record } = await filled();
    expect(client.get(`${P}/m.mjs`, source, false)).toBeUndefined();
    expect(client.get(`${P}/m.mjs`, source, true)).toStrictEqual(record);
    expect(o.counts).toMatchObject({ hits: 1, misses: 1, admits: 0 });
  }, 60_000);
});
