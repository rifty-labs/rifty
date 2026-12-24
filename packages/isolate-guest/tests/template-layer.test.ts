/**
 * The layered state's reader (ADR-0572 §5): state bytes taken after guest code ran are the
 * guest's, so nothing a writer promises is assumed. Each refusal is the codec's named code, and
 * a refused state builds nothing.
 */
import { LayeredFsSync, MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it, vi } from 'vitest';
import { crc32 } from '../src/snapshot-encode.ts';
import { snapshotBudget, snapshotFs } from '../src/snapshot.ts';
import { readUtf16 } from '../src/template-layer-encode.ts';
import {
  type DescribedNode,
  decodeLayeredState,
  layeredStateBudget,
  packTemplate,
  readLayeredState,
  templateIndex,
  writeLayeredState,
} from '../src/template-layer.ts';

const T0 = 1_600_000_000_000;
const TIMES = { mtimeMs: T0, atimeMs: T0, ctimeMs: T0, birthtimeMs: T0 };
const enc = new TextEncoder();
const dec = new TextDecoder();
const PACK = packTemplate([
  { path: '/', dir: true, times: TIMES },
  { path: '/node_modules', dir: true, times: TIMES },
  { path: '/node_modules/a', dir: true, times: TIMES },
  { path: '/node_modules/a/index.js', dir: false, bytes: enc.encode('a'), times: TIMES },
  { path: '/workspace', dir: true, times: TIMES },
]);
const INDEX = templateIndex(PACK);
const BIG = { maxBytes: 1 << 30 };
const CLASSES = { LayeredFsSync, MemoryFsSync };

/** A state with the rows `edit` gives it: rewritten from a real one's rows over its blob. */
function withRows(
  edit: (rows: { kind: number; path: string; origin: string; times: number[] }[]) => void,
): Uint8Array {
  const fs = new LayeredFsSync(INDEX);
  fs.writeFileSync('/workspace/w.js', enc.encode('w'));
  const bytes = writeLayeredState(fs, BIG);
  const view = new DataView(bytes.buffer);
  const blob = view.getUint32(12, true);
  const { rows } = readLayeredState(CLASSES, INDEX, bytes, BIG);
  const plain = rows.map((r) => ({
    kind: r.kind === 'lazy' ? 1 : 2,
    path: r.path,
    origin: r.origin,
    times: [r.times.mtimeMs, r.times.atimeMs, r.times.ctimeMs, r.times.birthtimeMs],
  }));
  edit(plain);
  const parts: number[] = [];
  const u32 = (n: number) => parts.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24);
  const str = (s: string) => {
    u32(s.length);
    for (let i = 0; i < s.length; i++) parts.push(s.charCodeAt(i) & 255, s.charCodeAt(i) >>> 8);
  };
  u32(plain.length);
  for (const r of plain) {
    parts.push(r.kind);
    str(r.path);
    str(r.origin);
    for (const t of r.times) {
      const f = new DataView(new ArrayBuffer(8));
      f.setFloat64(0, t, true);
      parts.push(...new Uint8Array(f.buffer));
    }
  }
  const out = new Uint8Array(16 + blob + parts.length);
  out.set(bytes.subarray(0, 16 + blob));
  out.set(parts, 16 + blob);
  return out;
}
const refused = (bytes: Uint8Array, options = BIG, index = INDEX) => {
  try {
    decodeLayeredState(CLASSES, index, bytes, options);
  } catch (e) {
    return (e as { code?: string }).code;
  }
  return 'accepted';
};

/** 20 000 directories and 1 000 files beside each other: a row of its own for each. */
const wide = (i: number) => `/node_modules/d${i}`;
const wideFile = (i: number) => `/node_modules/f${i}`;
const WIDE = templateIndex(
  packTemplate([
    { path: '/', dir: true, times: TIMES },
    { path: '/node_modules', dir: true, times: TIMES },
    ...Array.from({ length: 20_000 }, (_, i) => ({ path: wide(i), dir: true, times: TIMES })),
    ...Array.from({ length: 1_000 }, (_, i) => ({
      path: wideFile(i),
      dir: false,
      bytes: enc.encode('f'),
      times: TIMES,
    })),
  ]),
);
/** Raw rows: [kind 1 directory | 2 file, path, origin]. */
function rawRows(rows: Iterable<readonly [number, string, string]>): Uint8Array {
  const out: number[] = [];
  const u32 = (n: number) => out.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24);
  const f = new DataView(new ArrayBuffer(32));
  for (let k = 0; k < 4; k++) f.setFloat64(8 * k, T0, true);
  const times = new Uint8Array(f.buffer);
  for (const [kind, path, origin] of rows) {
    out.push(kind);
    for (const t of [path, origin]) {
      u32(t.length);
      for (let i = 0; i < t.length; i++) out.push(t.charCodeAt(i) & 255, t.charCodeAt(i) >>> 8);
    }
    for (const b of times) out.push(b);
  }
  return Uint8Array.from(out);
}
/** A state of this blob and these raw rows. */
function rawState(blob: Uint8Array, count: number, rows: Uint8Array): Uint8Array {
  const out = new Uint8Array(16 + blob.byteLength + 4 + rows.byteLength);
  const view = new DataView(out.buffer);
  out.set(writeLayeredState(new LayeredFsSync(INDEX), BIG).subarray(0, 12));
  view.setUint32(12, blob.byteLength, true);
  out.set(blob, 16);
  view.setUint32(16 + blob.byteLength, count, true);
  out.set(rows, 20 + blob.byteLength);
  return out;
}
const EMPTY_BLOB = snapshotFs(new MemoryFsSync(), { template: null, maxBytes: 1 << 20 });

describe('the reader decodes nothing it has not counted (a guest authors these bytes)', () => {
  const MAX = { maxBytes: 64 << 20 };
  const UNITS = 30 << 20;
  const row = (path: number, origin: number, body: number): Uint8Array => {
    const out = new Uint8Array(body);
    const view = new DataView(out.buffer);
    out[0] = 1;
    view.setUint32(1, path, true);
    view.setUint32(5, 0x78_002f, true); // `/x`, in as many units as `path` says
    if (5 + 2 * path + 4 <= body) view.setUint32(5 + 2 * path, origin, true);
    return out;
  };
  const blobOf = (path: number, size: number, body: number): Uint8Array => {
    const out = new Uint8Array(body);
    // Header 13 B, root record 41 B (v2: its mode); then a file: kind, path length, path, times, mode, size.
    out.set(EMPTY_BLOB.subarray(0, 13 + 41));
    const view = new DataView(out.buffer);
    out[54] = 2;
    view.setUint32(55, path, true);
    view.setUint32(59, 0x78_002f, true); // `/x`, in as many units as `path` says
    if (59 + 2 * path + 42 <= body) view.setFloat64(59 + 2 * path + 34, size, true);
    // A blob with a wrong checksum is refused before its records are read.
    view.setUint32(body - 4, crc32(out, body - 4), true);
    return out;
  };
  // Past the end by one byte (the file size: by 1 TiB, 0 in its low 32 bits): no other check refuses.
  const fields: [string, () => Uint8Array][] = [
    ['a row path of 60 MiB', () => rawState(EMPTY_BLOB, 1, row(UNITS, 1, 5 + 2 * UNITS + 200))],
    ['an origin of 60 MiB', () => rawState(EMPTY_BLOB, 1, row(2, UNITS, 9 + 4 + 2 * UNITS + 40))],
    ['a row path past the end', () => rawState(EMPTY_BLOB, 1, row(30, 1, 64))],
    ['an origin past the end', () => rawState(EMPTY_BLOB, 1, row(2, 13, 38))],
    ['a row count past the end', () => rawState(EMPTY_BLOB, 0xffffffff, new Uint8Array(0))],
    [
      'a blob path of 60 MiB',
      () => rawState(blobOf(UNITS, 0, 2 * UNITS + 200), 0, new Uint8Array(0)),
    ],
    [
      'a blob file size past the end',
      () => rawState(blobOf(2, 2 ** 40, 110), 0, new Uint8Array(0)),
    ],
    [
      'a blob length past the end',
      () => {
        const s = rawState(EMPTY_BLOB, 0, new Uint8Array(0));
        new DataView(s.buffer).setUint32(12, 0xffffffff, true);
        return s;
      },
    ],
  ];
  /** What the reader answers to `bytes`, and the code units of text it made. */
  const reading = async (bytes: Uint8Array): Promise<{ answer: string; made: number }> => {
    let made = 0;
    const real = String.fromCharCode;
    String.fromCharCode = (...units: number[]) => {
      made += units.length;
      return real(...units);
    };
    try {
      // Loaded anew: the row decoder calls the `fromCharCode` it captured at module load.
      vi.resetModules();
      const layer = await import('../src/template-layer.ts');
      const index = layer.templateIndex(PACK);
      made = 0;
      try {
        layer.decodeLayeredState(CLASSES, index, bytes, MAX);
        return { answer: 'accepted', made };
      } catch (e) {
        return { answer: (e as { code?: string }).code ?? String(e), made };
      }
    } finally {
      String.fromCharCode = real;
      vi.resetModules();
    }
  };
  for (const [name, make] of fields)
    it(`${name}: refused, under 8 192 code units of text made`, async () => {
      const { answer, made } = await reading(make());
      expect(answer).toMatch(/^ERR_FS_SNAPSHOT_(CORRUPT|TOO_LARGE)$/);
      expect(made).toBeLessThan(8192);
    });

  it("the count above sees the blob's paths and a row's path and origin", async () => {
    const bytes = rawState(EMPTY_BLOB, 1, rawRows([[1, '/x', '/node_modules']]));
    const made = '/'.length + '/x'.length + '/node_modules'.length;
    expect(await reading(bytes)).toEqual({ answer: 'accepted', made });
  });

  it('rows stop at the cap, counted as what they stand for', () => {
    const rows = rawRows(Array.from({ length: 20_000 }, (_, i) => [1, `/r${i}`, wide(i)] as const));
    const started = performance.now();
    const state = rawState(EMPTY_BLOB, 20_000, rows);
    expect(refused(state, { maxBytes: 8 << 20 }, WIDE)).toBe('ERR_FS_SNAPSHOT_TOO_LARGE');
    expect(refused(state, BIG, WIDE)).toBe('accepted');
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it('rows in their hundreds of thousands stop at the second of one template entry', () => {
    const one = rawRows([[1, '/x', '/node_modules']]);
    const rows = new Uint8Array(one.byteLength * 400_000);
    for (let i = 0; i < 400_000; i++) rows.set(one, i * one.byteLength);
    const started = performance.now();
    expect(refused(rawState(EMPTY_BLOB, 400_000, rows), { maxBytes: 64 << 20 })).toBe(
      'ERR_FS_SNAPSHOT_CORRUPT',
    );
    expect(performance.now() - started).toBeLessThan(300);
  });

  it('no path longer than V8 hashes by content keys a Map or a Set', async () => {
    // V8 hashes a string over 16 383 units by its length alone: as keys, equal-length paths are each
    // compared with all before them. The keys are counted, not the ms: #1415.
    const dir = `/workspace/${'d'.repeat(10_000)}/${'d'.repeat(10_000)}`;
    const files = Array.from({ length: 8 }, (_, i) => `/f${i}`);
    const pack = packTemplate([
      { path: '/', dir: true, times: TIMES },
      ...files.map((path) => ({ path, dir: false, bytes: enc.encode('f'), times: TIMES })),
    ]);
    const fs = new LayeredFsSync(templateIndex(pack));
    fs.mkdirSync(dir, { recursive: true });
    const base = writeLayeredState(fs, BIG);
    const blob = base.subarray(16, 16 + new DataView(base.buffer).getUint32(12, true));
    const rows = rawRows(files.map((origin, i) => [2, `${dir}/e${i}`, origin] as const));
    const bytes = rawState(blob, files.length, rows);

    type Method = (...args: unknown[]) => unknown;
    let keys: [of: string, key: string][] | null = null;
    const real: [object, string, Method][] = [
      ...['get', 'has', 'set', 'delete'].map((name) => [Map.prototype, name] as const),
      ...['add', 'has', 'delete'].map((name) => [Set.prototype, name] as const),
    ].map(([proto, name]) => [proto, name, Reflect.get(proto, name) as Method]);
    for (const [proto, name, method] of real)
      Reflect.set(proto, name, function (this: unknown, ...args: unknown[]) {
        if (typeof args[0] === 'string')
          keys?.push([proto === Map.prototype ? 'Map' : 'Set', args[0]]);
        return method.apply(this, args);
      });
    try {
      // Loaded anew: the layer calls the methods it captured at module load.
      vi.resetModules();
      const classes = await import('@riftydev/vfs/internal');
      const layer = await import('../src/template-layer.ts');
      const index = layer.templateIndex(pack);
      keys = [];
      layer.decodeLayeredState(classes, index, bytes, BIG);
    } finally {
      for (const [proto, name, method] of real) Reflect.set(proto, name, method);
      vi.resetModules();
    }
    // Both kinds and both modules are seen: the reader's origins, the tree's names.
    expect(keys).toEqual(
      expect.arrayContaining([
        ['Set', '/f7'],
        ['Map', 'e7'],
      ]),
    );
    expect(keys.map(([, key]) => key.length).filter((n) => n > 16_383)).toEqual([]);
  });
});

describe('the UTF-16 decoder of paths and link targets (ADR-0626)', () => {
  it('reads every code unit as Node does in a realm whose intrinsics were replaced after load', () => {
    // Every unit once (lone surrogates too), then lengths around a chunk of 4 096, at an odd offset.
    const text = Buffer.alloc(1 + 2 * 0x1_0000);
    for (let i = 0; i < 0x1_0000; i++) text.writeUInt16LE(i, 1 + 2 * i);
    const view = new DataView(text.buffer, text.byteOffset, text.byteLength);
    const lengths = [0, 1, 2, 4095, 4096, 4097, 8192, 12_289, 0x1_0000];
    const got = lengths.map(() => 'not read');

    const value = () => {
      throw new Error('a replaced intrinsic ran');
    };
    const slot = { get: value, set: value, configurable: true };
    const replaced: { on: object; key: PropertyKey; to: PropertyDescriptor }[] = [
      ...[0, 1, 4095].map((key) => ({ on: Array.prototype, key, to: slot })),
      { on: Object.prototype, key: 2, to: slot },
      ...['push', 'join', Symbol.iterator].map((key) => ({
        on: Array.prototype,
        key,
        to: { value },
      })),
      { on: DataView.prototype, key: 'getUint16', to: { value } },
      { on: String, key: 'fromCharCode', to: { value } },
      { on: Reflect, key: 'apply', to: { value } },
      { on: Object, key: 'setPrototypeOf', to: { value } },
      { on: Function.prototype, key: 'call', to: { value } },
      { on: Function.prototype, key: 'apply', to: { value } },
    ];
    const { defineProperty, getOwnPropertyDescriptor } = Object;
    const { length } = Array.prototype; // index 4095 grows it
    const was = replaced.map(({ on, key }) => getOwnPropertyDescriptor(on, key));
    // Between the two loops nothing but the decoder runs: no iterator, no call through a prototype.
    try {
      for (let i = 0; i < replaced.length; i++) {
        const { on, key, to } = replaced[i] as (typeof replaced)[number];
        defineProperty(on, key, to);
      }
      for (let i = 0; i < lengths.length; i++) got[i] = readUtf16(view, 1, lengths[i] as number);
    } finally {
      for (let i = 0; i < replaced.length; i++) {
        const { on, key } = replaced[i] as (typeof replaced)[number];
        const old = was[i];
        if (old === undefined) delete (on as Record<PropertyKey, unknown>)[key];
        else defineProperty(on, key, old);
      }
      Array.prototype.length = length;
    }
    expect(Array.prototype).toHaveLength(0);
    for (const [i, units] of lengths.entries())
      expect(got[i] === text.toString('utf16le', 1, 1 + 2 * units), `${units} units`).toBe(true);
  });
});

describe('the layered state reader (ADR-0572 §5)', () => {
  it('round-trips a sandbox: rows for untouched template nodes, the rest explicit', () => {
    const fs = new LayeredFsSync(INDEX);
    fs.writeFileSync('/workspace/w.js', enc.encode('w'));
    const { rows } = readLayeredState(CLASSES, INDEX, writeLayeredState(fs, BIG), BIG);
    expect(rows.map((r) => [r.kind, r.path, r.origin])).toEqual([
      ['lazy', '/node_modules', '/node_modules'],
    ]);
    const back = decodeLayeredState(CLASSES, INDEX, writeLayeredState(fs, BIG), BIG);
    expect(new TextDecoder().decode(back.readFileBytesSync('/node_modules/a/index.js'))).toBe('a');
    expect(writeLayeredState(back, BIG)).toEqual(writeLayeredState(fs, BIG));
  });

  it('accepts the rows as written (the editor below changes nothing by itself)', () => {
    expect(refused(withRows(() => {}))).toBe('accepted');
  });

  type Row = { kind: number; path: string; origin: string; times: number[] };
  /** The one row of the state above (`/node_modules`) with `fields` in place of its own. */
  const first =
    (fields: (r: Row) => Partial<Row>) =>
    (rows: Row[]): void => {
      Object.assign(rows[0] as Row, fields(rows[0] as Row));
    };
  const cases: [string, (rows: Row[]) => void][] = [
    ['a non-canonical path', first(() => ({ path: '/node_modules/../x' }))],
    ['a row twice', (rows) => rows.push({ ...(rows[0] as Row) })],
    ['a row at a path the blob holds', first(() => ({ path: '/workspace' }))],
    ['a row outside an explicit directory', first(() => ({ path: '/nope/x' }))],
    [
      'a row under another row',
      (rows) => rows.push({ ...(rows[0] as Row), path: '/node_modules/q' }),
    ],
    ['a lazy row naming no template entry', first(() => ({ origin: '/node_modules/zz' }))],
    ['a lazy row naming a template file', first(() => ({ origin: '/node_modules/a/index.js' }))],
    ['a ref row naming a template directory', first(() => ({ kind: 2 }))],
    [
      'a row with other times than its entry',
      first((r) => ({ times: [T0 + 1, ...r.times.slice(1)] })),
    ],
    ['a time outside the Date range', first((r) => ({ times: [T0, 9e15, ...r.times.slice(2)] }))],
    ['an unknown row kind', first(() => ({ kind: 3 }))],
  ];
  for (const [name, edit] of cases)
    it(`refuses ${name}: ERR_FS_SNAPSHOT_CORRUPT`, () => {
      expect(refused(withRows(edit))).toBe('ERR_FS_SNAPSHOT_CORRUPT');
    });

  it('refuses bytes after the rows, and a truncated row', () => {
    const ok = withRows(() => {});
    expect(refused(Uint8Array.from([...ok, 0]))).toBe('ERR_FS_SNAPSHOT_CORRUPT');
    expect(refused(ok.subarray(0, ok.byteLength - 3))).toBe('ERR_FS_SNAPSHOT_CORRUPT');
  });

  it('counts a row as what it stands for: one below the budget of the same tree without a template is TOO_LARGE', () => {
    const fs = new LayeredFsSync(INDEX);
    fs.writeFileSync('/workspace/w.js', enc.encode('w'));
    const plain = new MemoryFsSync();
    for (const d of ['/node_modules', '/node_modules/a', '/workspace']) plain.mkdirSync(d, {});
    plain.writeFileSync('/node_modules/a/index.js', enc.encode('a'));
    plain.writeFileSync('/workspace/w.js', enc.encode('w'));
    const budget = layeredStateBudget(fs, INDEX);
    expect(budget).toBe(snapshotBudget(plain));
    const bytes = writeLayeredState(fs, BIG);
    expect(refused(bytes, { maxBytes: budget })).toBe('accepted');
    expect(refused(bytes, { maxBytes: budget - 1 })).toBe('ERR_FS_SNAPSHOT_TOO_LARGE');
    // The writer's own bound: the wire's bytes and a charge per node and row, within the count + slack.
    expect(writeLayeredState(fs, { maxBytes: budget + INDEX.slack }).byteLength).toBeGreaterThan(0);
    expect(() => writeLayeredState(fs, { maxBytes: bytes.byteLength })).toThrow(
      expect.objectContaining({ code: 'ERR_FS_SNAPSHOT_TOO_LARGE' }),
    );
  });

  it('reads a wide hostile state in time linear in it: 20 000 rows under a directory of 20 000 files', () => {
    const fs = new LayeredFsSync(WIDE);
    fs.mkdirSync('/workspace', {});
    for (let i = 0; i < 20_000; i++) fs.writeFileSync(`/workspace/f${i}`, new Uint8Array(0));
    const base = writeLayeredState(fs, BIG);
    const blob = base.subarray(16, 16 + new DataView(base.buffer).getUint32(12, true));
    const rows = Array.from(
      { length: 20_000 },
      (_, i) => [1, `/workspace/r${i}`, wide(i)] as const,
    );
    const bytes = rawState(blob, 20_000, rawRows(rows));
    const started = performance.now();
    expect(readLayeredState(CLASSES, WIDE, bytes, BIG).rows).toHaveLength(20_000);
    expect(refused(bytes, BIG, WIDE)).toBe('accepted');
    // Linear: tens of ms; a stat of the parent per row (20 000 children counted each) takes seconds.
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it('removes and renames a directory of 200 000 entries (no argument-count limit)', () => {
    const fs = new LayeredFsSync(INDEX);
    fs.mkdirSync('/workspace/wide/sub', { recursive: true });
    for (let i = 0; i < 200_000; i++)
      fs.writeFileSync(`/workspace/wide/sub/f${i}`, new Uint8Array(0));
    fs.renameSync('/workspace/wide', '/workspace/moved');
    fs.rmSync('/workspace/moved', { recursive: true });
    expect(fs.existsSync('/workspace/moved')).toBe(false);
  });

  it('renames and removes a tree of 1 000 levels at the cost of one call, and 12 000 levels with no stack', () => {
    const fs = new LayeredFsSync(INDEX);
    const deep = (n: number, root: string) => {
      let p = root;
      for (let i = 0; i < n; i++) {
        fs.mkdirSync(p, {});
        p += '/d';
      }
    };
    deep(1_000, '/workspace/deep');
    const started = performance.now();
    fs.renameSync('/workspace/deep', '/workspace/moved');
    fs.rmSync('/workspace/moved', { recursive: true });
    expect(performance.now() - started).toBeLessThan(20);
    // Made top down by moving: each level's path stays short.
    fs.mkdirSync('/workspace/t', {});
    for (let i = 0; i < 12_000; i++) {
      fs.mkdirSync('/workspace/n', {});
      fs.renameSync('/workspace/t', '/workspace/n/t');
      fs.renameSync('/workspace/n', '/workspace/t');
    }
    fs.renameSync('/workspace/t', '/workspace/u');
    expect(() => writeLayeredState(fs, { maxBytes: 64 << 20 })).toThrow(
      expect.objectContaining({ code: 'ERR_FS_SNAPSHOT_TOO_LARGE' }),
    );
    fs.rmSync('/workspace/u', { recursive: true });
  });

  it('holds a template file by reference: one copy of its bytes, the index’s', () => {
    const fs = new LayeredFsSync(INDEX);
    const p = '/node_modules/a/index.js';
    expect(fs.readFileBytesSync(p)).toBe(INDEX.get(p)?.bytes);
    const back = decodeLayeredState(CLASSES, INDEX, writeLayeredState(fs, BIG), BIG);
    expect(back.readFileBytesSync(p)).toBe(INDEX.get(p)?.bytes);
    back.renameSync('/node_modules/a', '/workspace/a');
    expect(back.readFileBytesSync('/workspace/a/index.js')).toBe(INDEX.get(p)?.bytes);
  });

  it('lists a template directory sorted whatever order its entries were given in (the pack is written in path order)', () => {
    const index = templateIndex(
      packTemplate([
        { path: '/', dir: true, times: TIMES },
        { path: '/d', dir: true, times: TIMES },
        { path: '/d/b', dir: true, times: TIMES },
        { path: '/d/b/z.js', dir: false, bytes: enc.encode('z'), times: TIMES },
        { path: '/d/a-b', dir: false, bytes: enc.encode('ab'), times: TIMES },
        { path: '/d/a', dir: false, bytes: enc.encode('a'), times: TIMES },
        { path: '/d/B', dir: false, bytes: enc.encode('B'), times: TIMES },
      ]),
    );
    expect(index.children('/d')).toEqual(['B', 'a', 'a-b', 'b']);
    expect(new LayeredFsSync(index).readdirSync('/d').map((e) => e.name)).toEqual([
      'B',
      'a',
      'a-b',
      'b',
    ]);
    expect(dec.decode(index.get('/d/a-b')?.bytes)).toBe('ab');
    expect(dec.decode(index.get('/d/b/z.js')?.bytes)).toBe('z');
  });

  it('what the reader accepts the writer writes: an origin has one row, a second is refused', () => {
    const fs = new LayeredFsSync(INDEX);
    const p = '/node_modules/a/index.js';
    for (let i = 0; i < 300; i++) {
      fs.writeFileSync(`/workspace/c${i}`, fs.readFileBytesSync(p));
      fs.restoreStatSync(`/workspace/c${i}`, TIMES);
    }
    const cap = layeredStateBudget(fs, INDEX);
    const bytes = writeLayeredState(fs, { maxBytes: cap + INDEX.slack });
    const back = decodeLayeredState(CLASSES, INDEX, bytes, { maxBytes: cap });
    expect(layeredStateBudget(back, INDEX)).toBe(cap);
    expect(writeLayeredState(back, { maxBytes: cap + INDEX.slack }).byteLength).toBe(
      bytes.byteLength,
    );
    const { rows } = readLayeredState(CLASSES, INDEX, bytes, BIG);
    expect(new Set(rows.map((r) => r.origin)).size).toBe(rows.length);
    expect(
      refused(
        withRows((r) => {
          r.push({ ...(r[0] as (typeof r)[number]), path: '/workspace/again' });
        }),
      ),
    ).toBe('ERR_FS_SNAPSHOT_CORRUPT');
  });

  it('the writer refuses what the reader would: a name, a time; and an allocation the memory refuses', () => {
    const write = (edit: (fs: LayeredFsSync) => void) => {
      const fs = new LayeredFsSync(INDEX);
      edit(fs);
      try {
        writeLayeredState(fs, { maxBytes: 1 << 24 });
      } catch (e) {
        return (e as { code?: string }).code;
      }
      return 'written';
    };
    const long = 'n'.repeat(16_384);
    const bad = 'ERR_FS_SNAPSHOT_UNREPRESENTABLE';
    expect(write((fs) => fs.mkdirSync(`/${long.slice(1)}`, {}))).toBe('written');
    expect(write((fs) => fs.mkdirSync(`/${long}`, {}))).toBe(bad);
    // An untouched template directory under a name too long: a row.
    expect(write((fs) => fs.renameSync('/node_modules/a', `/${long}`))).toBe(bad);
    expect(write((fs) => fs.utimes('/workspace', 9e15, 0))).toBe(bad);
    // u32 header overflow guard: 257 entries referencing one 16 MiB Uint8Array exceed 4 GiB
    // (`blobSize > 0xffff_ffff`), refused BEFORE `new Uint8Array(size)` is ever called.
    // The sentinel immediately after the loop ensures a regression fails fast here instead of
    // attempting a >4 GiB host allocation.
    const chunk = new Uint8Array(1 << 24);
    const overU32 = {
      describe(visit: (n: DescribedNode, depth: number) => void) {
        visit({ kind: 'dir', path: '/', times: TIMES, mode: 0o755 }, 0);
        for (let i = 0; i < 257; i++) {
          visit({ kind: 'file', path: `/f${i}`, times: TIMES, mode: 0o644, bytes: chunk }, 1);
        }
        throw new Error('SENTINEL_U32_GUARD_MISSED');
      },
    };
    expect(() => writeLayeredState(overU32, { maxBytes: Number.MAX_SAFE_INTEGER })).toThrow(
      expect.objectContaining({ code: 'ERR_FS_SNAPSHOT_TOO_LARGE' }),
    );
    // Consistent maxBytes option validation: refuses missing/invalid maxBytes, while preserving
    // ordinary host-side property access (own and inherited class/prototype getters).
    const small = new LayeredFsSync(INDEX);
    expect(() => writeLayeredState(small, null as unknown as { maxBytes: number })).toThrow(
      TypeError,
    );
    expect(() => writeLayeredState(small, {} as { maxBytes: number })).toThrow(TypeError);
    expect(() => writeLayeredState(small, { maxBytes: Number.NaN })).toThrow(TypeError);
    expect(() => writeLayeredState(small, { maxBytes: 0 })).toThrow(TypeError);
    class HostOptions {
      get maxBytes(): number {
        return 1 << 20;
      }
    }
    expect(writeLayeredState(small, new HostOptions()).byteLength).toBeGreaterThan(0);
    const ownGetter = {
      get maxBytes() {
        return 1 << 20;
      },
    };
    expect(writeLayeredState(small, ownGetter).byteLength).toBeGreaterThan(0);
  });

  it('LayeredFsSync.describe() releases ADR-0576 #room so a later range write never mutates handed-out bytes', () => {
    const fs = new LayeredFsSync(INDEX);
    fs.writeFileSync('/workspace/r.bin', new Uint8Array([1, 2]));
    fs.writeFileRangeSync('/workspace/r.bin', new Uint8Array([3]), null);
    let handed: Uint8Array | undefined;
    fs.describe((node) => {
      if (node.kind === 'file' && node.path === '/workspace/r.bin') handed = node.bytes;
    });
    expect(Array.from(handed ?? [])).toEqual([1, 2, 3]);
    fs.writeFileRangeSync('/workspace/r.bin', new Uint8Array([88]), 0);
    expect(Array.from(handed ?? [])).toEqual([1, 2, 3]);
    expect(Array.from(fs.readFileBytesSync('/workspace/r.bin'))).toEqual([88, 2, 3]);
  });

  it('a template of 12 000 levels: a failed call at its bottom, the count, a run boundary, no stack', () => {
    const entries = [{ path: '/', dir: true, times: TIMES }];
    let p = '';
    for (let i = 0; i < 12_000; i++) {
      p += '/d';
      entries.push({ path: p, dir: true, times: TIMES });
    }
    const index = templateIndex(packTemplate(entries));
    const fs = new LayeredFsSync(index);
    const fresh = layeredStateBudget(fs, index);
    expect(() => fs.rmSync(`${p}/none`, {})).toThrow(expect.objectContaining({ code: 'ENOENT' }));
    expect(layeredStateBudget(fs, index)).toBe(fresh);
    fs.forgetReads();
    expect(layeredStateBudget(fs, index)).toBe(fresh);
    expect(() => writeLayeredState(fs, { maxBytes: 64 << 20 }).byteLength).not.toThrow();
  }, 60_000);

  it('lets go, at a run boundary, of what was only read: a template directory is read from the index again', () => {
    let asked = 0;
    const fs = new LayeredFsSync({
      get: INDEX.get,
      children: (p) => {
        asked++;
        return INDEX.children(p);
      },
    });
    fs.readdirSync('/node_modules/a');
    fs.writeFileSync('/workspace/w.js', enc.encode('w'));
    const state = writeLayeredState(fs, BIG);
    fs.forgetReads();
    expect(writeLayeredState(fs, BIG)).toEqual(state);
    asked = 0;
    expect(fs.readdirSync('/node_modules/a').map((d) => d.name)).toEqual(['index.js']);
    // /node_modules and /node_modules/a were let go; `/` and /workspace hold a change.
    expect(asked).toBe(2);
  });
});

describe('modes and links in the pack and the state (ADR-0596)', () => {
  const LINKED = templateIndex(
    packTemplate([
      { path: '/', dir: true, times: TIMES },
      { path: '/node_modules', dir: true, times: TIMES },
      { path: '/node_modules/.bin', dir: true, times: TIMES, mode: 0o700 },
      { path: '/node_modules/.bin/x', dir: false, link: '../x/cli.js', times: TIMES },
      { path: '/node_modules/x', dir: true, times: TIMES },
      {
        path: '/node_modules/x/cli.js',
        dir: false,
        bytes: enc.encode('cli'),
        times: TIMES,
        mode: 0o755,
      },
      { path: '/workspace', dir: true, times: TIMES },
    ]),
  );
  /** The tree as a store lists it, links not followed. */
  const listing = (fs: LayeredFsSync | MemoryFsSync) => {
    const out: unknown[] = [];
    const walk = (p: string): void => {
      const s = fs.lstatSync(p);
      out.push([p, s.mode, s.isSymbolicLink ? fs.readlinkSync(p) : null]);
      if (s.isDirectory)
        for (const d of fs.readdirSync(p)) walk(p === '/' ? `/${d.name}` : `${p}/${d.name}`);
    };
    walk('/');
    return out;
  };

  it('the pack carries each mode and each link', () => {
    expect(LINKED.get('/node_modules/.bin/x')).toMatchObject({
      dir: false,
      link: '../x/cli.js',
      mode: 0o777,
    });
    expect(LINKED.get('/node_modules/x/cli.js')?.mode).toBe(0o755);
    expect(LINKED.get('/node_modules/.bin')?.mode).toBe(0o700);
    // A create's mode where the entry names none.
    expect(LINKED.get('/workspace')?.mode).toBe(0o755);
    const fs = new LayeredFsSync(LINKED);
    expect(fs.lstatSync('/node_modules/.bin/x').isSymbolicLink).toBe(true);
    expect(fs.readlinkSync('/node_modules/.bin/x')).toBe('../x/cli.js');
  });

  it('a state round-trips links and modes, untouched template ones by row, the rest explicit', () => {
    const fs = new LayeredFsSync(LINKED);
    fs.symlinkSync('/node_modules/.bin/x', '/workspace/run');
    fs.symlinkSync('nowhere', '/workspace/dangling');
    fs.writeFileSync('/workspace/w.sh', enc.encode('w'), 0o750);
    fs.mkdirSync('/workspace/private', { mode: 0o700 });
    const bytes = writeLayeredState(fs, BIG);
    const { rows } = readLayeredState(CLASSES, LINKED, bytes, BIG);
    expect(rows.map((r) => [r.kind, r.path])).toEqual([['lazy', '/node_modules']]);
    const back = decodeLayeredState(CLASSES, LINKED, bytes, BIG);
    expect(listing(back)).toEqual(listing(fs));
    expect(writeLayeredState(back, BIG)).toEqual(bytes);
    // A chmod of a template file makes it explicit, its mode kept.
    back.chmodSync('/node_modules/x/cli.js', 0o700);
    const again = decodeLayeredState(CLASSES, LINKED, writeLayeredState(back, BIG), BIG);
    expect(again.statSync('/node_modules/x/cli.js').mode).toBe(0o700);
    expect(listing(again)).toEqual(listing(back));
  });

  it('counts a link as the plain tree does: the budget of the same tree without a template', () => {
    const fs = new LayeredFsSync(LINKED);
    fs.symlinkSync('t'.repeat(500), '/workspace/l');
    const plain = new MemoryFsSync();
    for (const d of ['/node_modules', '/node_modules/.bin', '/node_modules/x', '/workspace'])
      plain.mkdirSync(d, {});
    plain.symlinkSync('../x/cli.js', '/node_modules/.bin/x');
    plain.writeFileSync('/node_modules/x/cli.js', enc.encode('cli'));
    plain.symlinkSync('t'.repeat(500), '/workspace/l');
    expect(layeredStateBudget(fs, LINKED)).toBe(snapshotBudget(plain));
  });

  it('refuses a row naming a template link, and a state of another version', () => {
    const fs = new LayeredFsSync(LINKED);
    fs.writeFileSync('/workspace/w.js', enc.encode('w'));
    const bytes = writeLayeredState(fs, BIG);
    const blob = new DataView(bytes.buffer).getUint32(12, true);
    const linkRow = rawState(
      bytes.subarray(16, 16 + blob),
      1,
      rawRows([[2, '/workspace/x', '/node_modules/.bin/x']]),
    );
    expect(refused(linkRow, BIG, LINKED)).toBe('ERR_FS_SNAPSHOT_CORRUPT');
    const v1 = bytes.slice();
    new DataView(v1.buffer).setUint32(8, 1, true);
    expect(refused(v1, BIG, LINKED)).toBe('ERR_FS_SNAPSHOT_VERSION');
  });
});

// `readUtf16` decodes through one scratch it reuses: a path or link target past a chunk (4 096
// units) and past the scratch's first size, read before short ones, leaves them no stale tail;
// lone surrogates and astral names come back unit for unit.
describe('templateIndex reads each path and link target as packed', () => {
  const long = (c: string, n: number) => c.repeat(n);
  const deep = Array.from({ length: 24 }, (_, i) => `/${long(String.fromCharCode(0x61 + i), 250)}`);
  const dirs = deep.map((_, i) => deep.slice(0, i + 1).join(''));
  const odd = ['\ud800', '\udc00x', '\ud83d\ude00', 'é', '\uffff'];
  const target = long('t', 9_000);
  const entries = [
    { path: '/', dir: true, times: TIMES },
    ...dirs.map((path) => ({ path, dir: true, times: TIMES })),
    { path: `${dirs.at(-1)}/f.js`, dir: false, bytes: enc.encode('deep'), times: TIMES },
    { path: '/l', dir: false, link: target, times: TIMES },
    { path: '/m', dir: false, link: 'm', times: TIMES },
    ...odd.map((name) => ({ path: `/${name}`, dir: false, bytes: enc.encode(name), times: TIMES })),
    { path: '/z', dir: false, bytes: enc.encode('z'), times: TIMES },
  ];

  it('every entry, in any order of lengths, by its exact path', () => {
    const index = templateIndex(packTemplate(entries));
    expect(dirs.at(-1)?.length).toBeGreaterThan(4096 + 1024);
    for (const e of entries) {
      const got = index.get(e.path);
      expect(got, JSON.stringify(e.path.slice(0, 40))).toBeDefined();
      if (e.link !== undefined) expect(got?.link).toBe(e.link);
      if (e.bytes !== undefined) expect(dec.decode(got?.bytes)).toBe(dec.decode(e.bytes));
    }
    const names = [long('a', 250), 'l', 'm', 'z', ...odd];
    expect([...index.children('/')]).toEqual(names.sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)));
  });

  it('a realm whose Array.prototype and Object.prototype have index setters: none runs, the index answers the same', () => {
    const pack = packTemplate(entries);
    const want = templateIndex(pack);
    const ran: string[] = [];
    const slot = (key: string) => ({
      get: () => ran.push(`get ${key}`),
      set: () => ran.push(`set ${key}`),
      configurable: true,
    });
    const keys = ['0', '1', '2', '24'];
    const { length } = Array.prototype;
    let got: ReturnType<typeof templateIndex> | undefined;
    try {
      for (const key of keys) {
        Object.defineProperty(Array.prototype, key, slot(key));
        Object.defineProperty(Object.prototype, key, slot(key));
      }
      got = templateIndex(pack);
    } finally {
      for (const key of keys) {
        delete (Array.prototype as unknown as Record<string, unknown>)[key];
        delete (Object.prototype as unknown as Record<string, unknown>)[key];
      }
      Array.prototype.length = length;
    }
    expect(ran).toEqual([]);
    for (const d of ['/', ...dirs])
      expect([...(got?.children(d) ?? [])]).toEqual([...want.children(d)]);
    for (const e of entries) expect(got?.get(e.path)?.link).toBe(want.get(e.path)?.link);
  });

  it('a state row of a long path and a short one after it', () => {
    const index = templateIndex(packTemplate(entries));
    const fs = new LayeredFsSync(index);
    const from = `${dirs.at(-1)}/f.js`;
    fs.renameSync(dirs[0] as string, '/moved');
    fs.renameSync('/z', '/y');
    const back = decodeLayeredState(CLASSES, index, writeLayeredState(fs, BIG), BIG);
    expect(
      dec.decode(back.readFileBytesSync(`/moved${from.slice((dirs[0] as string).length)}`)),
    ).toBe('deep');
    expect(dec.decode(back.readFileBytesSync('/y'))).toBe('z');
    expect(back.existsSync('/z')).toBe(false);
  });
});

describe('the UTF-16 decoder reads bytes of its view only', () => {
  const units = [0x2f, 0xd800, 0x61, 0xdc00, 0xffff, 0xe9];
  const at = (pad: number) => {
    const bytes = new Uint8Array(pad + 2 * units.length + 6).fill(0x41);
    for (const [i, u] of units.entries()) {
      bytes[pad + 2 * i] = u & 0xff;
      bytes[pad + 2 * i + 1] = u >> 8;
    }
    return bytes;
  };
  const want = String.fromCharCode(...units);

  it('a view inside a larger buffer: its offset counts, a read past its end throws as getUint16 does', () => {
    const bytes = at(7);
    const view = new DataView(bytes.buffer, 5, 2 + 2 * units.length);
    expect(readUtf16(view, 2, units.length)).toBe(want);
    expect(readUtf16(view, 2, 0)).toBe('');
    // The buffer holds bytes past the view: they are not the view's.
    expect(() => readUtf16(view, 2, units.length + 1)).toThrow(RangeError);
    expect(() => readUtf16(view, -2, 2)).toThrow(RangeError);
  });

  // A count past the view (a corrupt pack's length field) throws before the scratch grows to it: no 2·units bytes held.
  it('a count past its view allocates nothing', () => {
    const view = new DataView(new ArrayBuffer(8));
    const before = process.memoryUsage().arrayBuffers;
    // A known 1 MiB in the window: the reading is live, not 0 by a dead counter.
    const reference = new Uint8Array(1_048_576);
    expect(() => readUtf16(view, 0, 67_108_864)).toThrow(/outside the bounds of the DataView/);
    const held = process.memoryUsage().arrayBuffers - before;
    expect(reference.length).toBe(1_048_576);
    // physical: observed 1048576 bytes, margin 4× (the reference alone; scratch grown first: +128 MiB; linux-x64, 2026-12-24)
    expect(held).toBeLessThan(4_194_304);
  });

  it("a guest's replaced DataView and typed-array accessors and constructors change nothing", () => {
    const view = new DataView(at(3).buffer, 1);
    const value = () => {
      throw new Error('a replaced intrinsic ran');
    };
    const taProto = Object.getPrototypeOf(Uint8Array.prototype) as object;
    const replaced: [object, PropertyKey][] = [
      [DataView.prototype, 'buffer'],
      [DataView.prototype, 'byteOffset'],
      [DataView.prototype, 'byteLength'],
      [taProto, 'buffer'],
      [taProto, 'byteOffset'],
      [taProto, 'length'],
      [globalThis, 'Uint8Array'],
      [globalThis, 'Uint16Array'],
    ];
    const was = replaced.map(([on, key]) => Object.getOwnPropertyDescriptor(on, key));
    let got = 'not read';
    try {
      for (const [on, key] of replaced)
        Object.defineProperty(on, key, { get: value, set: value, configurable: true });
      got = readUtf16(view, 2, units.length);
    } finally {
      for (const [i, [on, key]] of replaced.entries())
        Object.defineProperty(on, key, was[i] as PropertyDescriptor);
    }
    expect(got).toBe(want);
  });
});
