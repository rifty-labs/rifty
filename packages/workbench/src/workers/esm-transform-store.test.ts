/**
 * ADR-0631 over the Workbench transport: guest children (worker_threads: the production loader
 * and store client) over real SAB sync-RPC rings to the production owner store on this thread.
 * Every child's outcome is compared with a child without a store (main's path).
 */
import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { SyncRpcDispatcher, createSabRing, encodeBinaryRequest } from '@riftydev/kernel';
import {
  ESM_STORE_MAX_FRAME,
  ESM_STORE_MAX_RECORD,
  ESM_STORE_MIN_SOURCE,
  ESM_STORE_PART,
  ESM_STORE_PUT,
  createEsmTransformStoreClient,
  decodeEsmStorePut,
  encodeEsmStorePut,
} from '@riftydev/runtime-js/internal';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
    worker.once('exit', () => reject(new Error('killed')));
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

describe('ESM transform store: `import()` in text an `eval` builds (the plan gives the text its helper)', () => {
  const rows = [
    'const run = (text) => eval(text);',
    'const word = "im" + "port";',
    'export const report = {',
    `  direct: (await run(word + "('./dyn.mjs')")).v,`,
    `  missing: await run(word + "('./nope.mjs')").catch((e) => e.code),`,
    '};',
  ];
  // A plan in one frame, and one of two parts and their list.
  const fillers = {
    'one frame': { lines: [`export const pad = '${'x'.repeat(70_000)}';`], puts: 1 },
    parts: {
      lines: Array.from({ length: 33_000 }, (_, i) => `const f${i} = () => import.meta.url;`),
      puts: 3,
    },
  };
  for (const [name, { lines, puts }] of Object.entries(fillers))
    it(`a second process runs it from the stored plan, as without a store: ${name}`, async () => {
      const files = {
        'm.mjs': [...lines, ...rows].join('\n'),
        'dyn.mjs': program()['dyn.mjs'] ?? '',
      };
      const data = { files: at(P, files), entries: [`${P}/m.mjs`] };
      const main = await child(data);
      expect(main).toEqual([
        {
          report: {
            direct: 'dyn',
            missing: 'ERR_MODULE_NOT_FOUND',
          },
        },
      ]);
      const o = owner();
      expect(await o.child(data)).toEqual(main);
      expect(o.counts).toMatchObject({ misses: 1, admits: puts, served: 0 });
      expect(await o.child(data)).toEqual(main);
      expect(o.counts).toMatchObject({ misses: 1, admits: puts, served: 1 });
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

  it('the top-level-await marking (shared realm or not) is part of the key', async () => {
    const { o, client, source, record } = await filled();
    expect(client.get(`${P}/m.mjs`, source, false)).toBeUndefined();
    expect(client.get(`${P}/m.mjs`, source, true)).toStrictEqual(record);
    expect(o.counts).toMatchObject({ hits: 1, misses: 1, admits: 0 });
  }, 60_000);
});

describe('ESM transform store: a record over one frame (ADR-0631)', () => {
  const LINES = 33_000;
  const text = [
    ...Array.from({ length: LINES }, (_, i) => `const f${i} = () => import.meta.url;`),
    'export const report = {',
    `  first: f0(), last: f${LINES - 1}(), where: new Error('x').stack.split('\\n')[1].trim(),`,
    '};',
  ].join('\n');
  const data = { files: at(P, { 'big.mjs': text }), entries: [`${P}/big.mjs`] };
  let asMain: Promise<readonly EntryOutcome[]> | undefined;
  const main = () => {
    asMain ??= child(data);
    return asMain;
  };

  it('a second process runs the first one’s plan: no transform, what main runs', async () => {
    expect((await main())[0]).toMatchObject({
      report: { last: `file://${P}/big.mjs`, where: expect.stringMatching(/big\.mjs:33002:/) },
    });
    const o = owner();
    expect(await o.child(data)).toEqual(await main());
    expect(o.counts).toMatchObject({ hits: 0, misses: 1, served: 0 });
    expect(o.store.bytes).toBeGreaterThan(960 * 1024);
    const { admits } = o.counts;
    expect(await o.child(data)).toEqual(await main());
    // The plan reached the loader and no transform made a new one to offer.
    expect(o.counts).toMatchObject({ misses: 1, admits, served: 1 });
  }, 60_000);

  // Two parts, then the list of their names.
  for (const at of [2, 3])
    it(`torn-state: a putter killed before its put ${at} of 3 leaves no record; the next one fills it`, async () => {
      const o = owner();
      const putGate = { open: new SharedArrayBuffer(4), at };
      const dead = expect(o.child({ ...data, putGate })).rejects.toThrow('killed');
      await vi.waitFor(() => expect(o.counts.admits).toBe(at - 1), 30_000);
      await Promise.all([...live].map((worker) => worker.terminate()));
      await dead;
      expect(o.counts.keys.every((key) => key.startsWith('p'))).toBe(true);
      expect(await o.child(data)).toEqual(await main());
      expect(o.counts).toMatchObject({ served: 0, admits: at - 1 + 3 });
      // What the dead one left is part of the record, not beside it.
      const whole = owner();
      await whole.child(data);
      expect(o.store.bytes).toBe(whole.store.bytes);
      expect(await o.child(data)).toEqual(await main());
      expect(o.counts).toMatchObject({ served: 1, admits: at - 1 + 3 });
    }, 60_000);

  it('a reader during a put has a miss and runs as main; one record after both', async () => {
    const o = owner();
    const open = new SharedArrayBuffer(4);
    const putter = o.child({ ...data, putGate: { open, at: 3 } });
    await vi.waitFor(() => expect(o.counts.admits).toBe(2), 30_000);
    const { bytes } = o.store;
    expect(await o.child(data)).toEqual(await main());
    expect(o.counts).toMatchObject({ served: 0, misses: 2, admits: 5 });
    Atomics.store(new Int32Array(open), 0, 1);
    Atomics.notify(new Int32Array(open), 0);
    expect(await putter).toEqual(await main());
    const [list] = o.counts.keys.slice(-1) as [string];
    expect(o.store.bytes).toBe(bytes + list.length + (o.store.read(list)?.length ?? 0));
    expect(await o.child(data)).toEqual(await main());
    expect(o.counts).toMatchObject({ served: 1, admits: 6 });
  }, 60_000);

  it('quota: a part evicted between a reader’s parts is a miss; the reader fills it again', async () => {
    const store = createOwnerEsmTransformStore();
    let parts = 0;
    const o = owner({
      admit: store.admit,
      read(key) {
        // The second part is the least recently used now: this evicts it alone.
        if (key.startsWith('p') && ++parts === 2) {
          const { bytes } = store;
          store.admit('', new Uint8Array(ESM_STORE_MAX_BYTES - bytes + 1));
          expect(store.bytes).toBeGreaterThan(ESM_STORE_MAX_BYTES - ESM_STORE_PART);
        }
        return store.read(key);
      },
      get bytes() {
        return store.bytes;
      },
    });
    await o.child(data);
    expect(o.counts).toMatchObject({ misses: 1, admits: 3 });
    expect(await o.child(data)).toEqual(await main());
    // The list and the first part were there.
    expect(o.counts).toMatchObject({ hits: 2, misses: 2, served: 0, admits: 6 });
    expect(await o.child(data)).toEqual(await main());
    expect(o.counts).toMatchObject({ hits: 5, misses: 2, served: 1, admits: 6 });
  }, 60_000);

  it('concurrent-same-key: two processes put at once, both run main’s code, one record', async () => {
    const o = owner();
    const putBarrier = { counter: new SharedArrayBuffer(4), parties: 2 };
    const both = [o.child({ ...data, putBarrier }), o.child({ ...data, putBarrier })];
    expect(await Promise.all(both)).toEqual([await main(), await main()]);
    expect(o.counts).toMatchObject({ admits: 6, misses: 2, served: 0 });
    const keys = [...new Set(o.counts.keys)];
    expect(keys.length).toBe(3);
    const size = (key: string) => key.length + (o.store.read(key)?.length ?? 0);
    expect(o.store.bytes).toBe(keys.reduce((sum, key) => sum + size(key), 0));
    expect(await o.child(data)).toEqual(await main());
    expect(o.counts).toMatchObject({ admits: 6, served: 1 });
  }, 60_000);

  /** Clients over the owner's own dispatch, and records of a chosen encoded length. */
  async function clients() {
    const seed = owner();
    const small = at(P, program());
    await seed.child({ files: small, entries: [`${P}/m.mjs`] });
    const o = owner();
    const frames: Uint8Array[] = [];
    const client = (over: OwnerEsmTransformStore, beforePut: (at: number) => void = () => {}) => {
      const dispatcher = new SyncRpcDispatcher();
      installProjectEsmTransformStore(dispatcher, over);
      let puts = 0;
      return createEsmTransformStoreClient({
        call: (method, payload) => dispatcher.dispatch({ method, payload }),
        callBinary: (method, payload) => {
          beforePut(++puts);
          frames.push(payload);
          return dispatcher.dispatch({ binary: true, method, payload });
        },
        admits: () => true,
        codeId: 'code',
      });
    };
    const base = createEsmTransformStoreClient({
      call: (method, payload) => seed.dispatcher.dispatch({ method, payload }),
      callBinary: () => null,
      admits: () => true,
    }).get(`${P}/m.mjs`, small[`${P}/m.mjs`] ?? '', true);
    if (base === undefined) throw new Error('the child did not fill the store');
    const named = (name: string) => ({
      ...base,
      plan: {
        ...base.plan,
        linkedExports: { ...base.plan.linkedExports, explicitNames: new Set([name]) },
      },
    });
    client(o.store).put('/m', 'x'.repeat(70_000), true, named(''));
    const rest = decodeEsmStorePut(frames.splice(0)[0] as Uint8Array)?.record.length ?? 0;
    return {
      client,
      frames,
      named,
      /** A record that encodes to `length` bytes; `fill` marks all of it, no two parts alike. */
      sized: (length: number, fill = 'a') => {
        const words = Array.from({ length: Math.ceil(length / 8) }, (_, i) =>
          fill.concat(String(i).padStart(7, '0')),
        );
        return named(words.join('').slice(0, length - rest));
      },
    };
  }
  const SOURCE = 'x'.repeat(70_000);
  const sha512 = (bytes: string | Uint8Array) => createHash('sha512').update(bytes).digest('hex');
  const sent = (frames: readonly Uint8Array[]) =>
    frames.map((frame) => decodeEsmStorePut(frame) ?? { key: '', record: new Uint8Array(0) });

  /** A plan by hand, no two fields alike, and what main (144322d75d) put on the wire for it. */
  const plain = (name: string, asyncContext: readonly [string, string] | undefined) => ({
    plan: {
      producers: [
        [{ start: 1, end: 2, text: 'a' }],
        [{ start: 3, end: 4, open: 'b', close: 'c' }],
        [{ start: 5, end: 6, open: 'd', close: 'e', value: true as const }],
        [{ start: 7, end: 8, text: 'f', read: 9 }],
        [{ start: 10, end: 11, text: 'g', read: 12, call: 13 }],
      ],
      staticImports: ['./h'],
      hasTopLevelAwait: true,
      asyncContext,
      linkedExports: {
        explicitNames: new Set([name]),
        localExports: [{ local: 'k', exported: 'l' }],
        importBindings: [{ specifier: 'm', imported: 'n', local: 'o' }],
        namedReexports: [{ specifier: 'p', imported: 'q', exported: 'r' }],
        namespaceReexports: [{ specifier: 's', exported: 't' }],
        starSpecifiers: ['u'],
      },
      instantiationBody: 'v',
      needsGeneratorInstantiation: false,
      helpers: {
        dynamicImport: 'h0',
        importStatic: 'h1',
        slots: 'h2',
        importMeta: 'h3',
        importMetaUrl: 'h4',
        metaDirname: 'h5',
        metaFilename: 'h6',
        metaMain: 'h7',
        assetPath: 'h8',
        metaResolve: 'h9',
        runtimeObject: 'h10',
        topLevelAwait: 'h11',
      },
    },
    functionHelper: 'w',
  });
  const plainJson = (name: string, asyncContext: string) =>
    `[[[[1,2,"a"]],[[3,4,"b","c"]],[[5,6,"d","e",1]],[[7,8,"f",9]],[[10,11,"g",12,13]]],["./h"],true,[["${name}"],[["k","l"]],[["m","n","o"]],[["p","q","r"]],[["s","t"]],["u"]],"v",false,["h0","h1","h2","h3","h4","h5","h6","h7","h8","h9","h10","h11"],"w",${asyncContext}]`;

  it('a record that with its key fits one frame, up to exactly 960 KiB, goes whole, byte for byte', async () => {
    const { client, frames } = await clients();
    const key = `1\n70000\n${sha512(SOURCE)}\ncode`;
    for (const [size, context, contextJson] of [
      [983_039, undefined, '[]'],
      [983_040, ['i', 'j'], '["i","j"]'],
    ] as const) {
      const name = 'x'.repeat(size - 4 - key.length - plainJson('', contextJson).length);
      // All of it from here, none from the code under test: u32 LE key length, key, the record's JSON.
      const expected = Buffer.from(`\0\0\0\0${key}${plainJson(name, contextJson)}`);
      expected.writeUInt32LE(key.length);
      expect(expected.length).toBe(size);
      const store = createOwnerEsmTransformStore();
      client(store).put('/m', SOURCE, true, plain(name, context));
      const [frame, ...more] = frames.splice(0) as [Uint8Array];
      expect(more.length).toBe(0);
      expect(Buffer.compare(frame, expected)).toBe(0);
      expect(client(store).get('/m', SOURCE, true)).toStrictEqual(plain(name, context));
    }
  }, 60_000);

  it('a record that with its key is one byte over a frame goes in parts', async () => {
    const { client, frames, sized } = await clients();
    expect(ESM_STORE_MAX_FRAME).toBe(983_040);
    const over = ESM_STORE_MAX_FRAME + 1 - 4 - `1\n70000\n${sha512(SOURCE)}\ncode`.length;
    const store = createOwnerEsmTransformStore();
    // Beside a whole record of another source, as long.
    const other = `y${SOURCE}`.slice(0, SOURCE.length);
    client(store).put('/m', other, true, sized(over - 1, 'b'));
    expect(frames.splice(0).length).toBe(1);
    client(store).put('/m', SOURCE, true, sized(over));
    expect(sent(frames).map(({ record }) => record.length)).toEqual([
      ESM_STORE_PART,
      over - ESM_STORE_PART,
      2 * 129 + 1,
    ]);
    expect(client(store).get('/m', SOURCE, true)).toStrictEqual(sized(over));
    expect(client(store).get('/m', other, true)).toStrictEqual(sized(over - 1, 'b'));
  }, 60_000);

  it('a record of exactly 7 MiB is stored; one byte more is never offered', async () => {
    const { client, frames, sized } = await clients();
    expect(ESM_STORE_MAX_RECORD).toBe(7_340_032);
    const store = createOwnerEsmTransformStore();
    client(store).put('/m', SOURCE, true, sized(ESM_STORE_MAX_RECORD + 1));
    expect(frames.length).toBe(0);
    expect(client(store).get('/m', SOURCE, true)).toBeUndefined();
    client(store).put('/m', SOURCE, true, sized(ESM_STORE_MAX_RECORD));
    expect(new Set(sent(frames).map(({ key }) => key)).size).toBe(9);
    expect(client(store).get('/m', SOURCE, true)).toStrictEqual(sized(ESM_STORE_MAX_RECORD));
  }, 60_000);

  it('a character cut by the end of a part comes back whole', async () => {
    const { client, frames, named } = await clients();
    // Two bytes each: the end of the first part cuts one, with or without the byte before them.
    for (const before of ['', 'x']) {
      const record = named(before + 'é'.repeat(ESM_STORE_MAX_FRAME / 2));
      const store = createOwnerEsmTransformStore();
      client(store).put('/m', SOURCE, true, record);
      expect(sent(frames.splice(0)).length).toBe(3);
      expect(client(store).get('/m', SOURCE, true)).toStrictEqual(record);
    }
  }, 60_000);

  it('a part’s name is never a record’s key', async () => {
    const { client, frames, sized } = await clients();
    const store = createOwnerEsmTransformStore();
    for (const tla of [true, false])
      client(store).put('/m', SOURCE, tla, sized(ESM_STORE_MAX_FRAME, tla ? 'a' : 'b'));
    const keys = sent(frames).map(({ key }) => key);
    expect(keys.map((key) => /^p[0-9a-f]{128}$/.test(key))).toEqual([
      ...[true, true, false],
      ...[true, true, false],
    ]);
    expect([keys[2]?.slice(0, 2), keys[5]?.slice(0, 2)]).toEqual(['1\n', '0\n']);
  }, 60_000);

  it('concurrent-same-key: two different records of one key, one put inside the other: never mixed', async () => {
    const { client, sized } = await clients();
    const [a, b] = [sized(ESM_STORE_MAX_FRAME, 'a'), sized(ESM_STORE_MAX_FRAME, 'b')];
    for (const inside of [1, 2, 3]) {
      const store = createOwnerEsmTransformStore();
      const seen: unknown[] = [];
      const reader = client(store);
      const inner = client(store, () => seen.push(reader.get('/m', SOURCE, true)));
      client(store, (at) => {
        if (at === inside) inner.put('/m', SOURCE, true, b);
      }).put('/m', SOURCE, true, a);
      expect(seen).toEqual([undefined, undefined, undefined]);
      expect(reader.get('/m', SOURCE, true)).toStrictEqual(b);
    }
  }, 60_000);

  it('corrupt-input: a part missing, too long or not its name’s, a list too long: a miss', async () => {
    const { client, frames, sized } = await clients();
    const record = sized(ESM_STORE_MAX_FRAME);
    client(createOwnerEsmTransformStore()).put('/m', SOURCE, true, record);
    const good = sent(frames);
    const read = (entries: readonly { key: string; record: Uint8Array }[]) => {
      const store = createOwnerEsmTransformStore();
      for (const entry of entries) store.admit(entry.key, entry.record);
      return client(store).get('/m', SOURCE, true);
    };
    expect(read(good)).toStrictEqual(record);
    // Another character in the name the record carries: it still decodes, to another plan.
    const [first, second, list] = good as [(typeof good)[0], (typeof good)[0], (typeof good)[0]];
    const lie = first.record.slice();
    lie[ESM_STORE_PART >> 1] = 0x62;
    expect(read([{ key: first.key, record: lie }, second, list])).toBeUndefined();
    expect(read([first, { key: second.key, record: first.record }, list])).toBeUndefined();
    // Each part its name's, together a record: what refuses these is the bound on a part, on a list.
    const listed = (...parts: Uint8Array[]) => {
      const named = parts.map((part) => ({ key: `p${sha512(part)}`, record: part }));
      const names = named.map((part) => part.key).join('\n');
      return [...named, { key: list.key, record: new TextEncoder().encode(names) }];
    };
    expect(read(listed(first.record, second.record))).toStrictEqual(record);
    expect(read(listed(Buffer.concat([first.record, second.record])))).toBeUndefined();
    frames.length = 0;
    const largest = sized(ESM_STORE_MAX_RECORD);
    client(createOwnerEsmTransformStore()).put('/m', SOURCE, true, largest);
    const eight = sent(frames)
      .slice(0, 8)
      .map((part) => part.record);
    expect(read(listed(...eight))).toStrictEqual(largest);
    // Without one part in the middle the rest is still JSON, of a shorter name.
    expect(read(listed(...eight).filter((_, i) => i !== 3))).toBeUndefined();
    // JSON takes a space after it.
    expect(read(listed(...eight, new TextEncoder().encode(' ')))).toBeUndefined();
  }, 60_000);

  it('quota: what killed putters leave stays inside the 16 MiB', async () => {
    const { client, sized } = await clients();
    const store = createOwnerEsmTransformStore();
    let most = 0;
    for (const fill of 'abcde')
      client(store, (at) => {
        most = Math.max(most, store.bytes);
        if (at === 9) throw new Error('killed');
      }).put('/m', SOURCE, true, sized(ESM_STORE_MAX_RECORD, fill));
    expect(most).toBeGreaterThan(2 * ESM_STORE_MAX_RECORD);
    expect(most).toBeLessThanOrEqual(ESM_STORE_MAX_BYTES);
    expect(client(store).get('/m', SOURCE, true)).toBeUndefined();
  }, 60_000);

  it('quota: a refill of a record whose list was evicted keeps the parts it found', async () => {
    const { client, sized } = await clients();
    const store = createOwnerEsmTransformStore();
    const record = sized(ESM_STORE_MAX_RECORD);
    client(store).put('/m', SOURCE, true, record);
    // Read: the list is the least recently used of the nine. One byte too many evicts it alone.
    expect(client(store).get('/m', SOURCE, true)).toStrictEqual(record);
    store.admit('', new Uint8Array(ESM_STORE_MAX_BYTES - store.bytes + 1));
    expect(client(store).get('/m', SOURCE, true)).toBeUndefined();
    client(store).put('/m', SOURCE, true, record);
    expect(client(store).get('/m', SOURCE, true)).toStrictEqual(record);
  }, 60_000);
});
