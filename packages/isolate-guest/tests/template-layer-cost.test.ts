/**
 * What reading and changing a layered state costs (ADR-0572 §5), without a clock (#1415): V8 counts
 * every block of the reader's and the vfs's own code (precise coverage). It counts loops only in code
 * first compiled with the count on, so this file loads both after that, once, and imports neither.
 * A load on the machine never raises the count. Not seen: a scan inside the engine (`indexOf`, a copy).
 */
import { Session } from 'node:inspector/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TIMES, blobOf, rawRows, withRaw } from './layer-state.ts';

const session = new Session();
let vfs: typeof import('@riftydev/vfs/internal');
let layer: typeof import('../src/template-layer.ts');
beforeAll(async () => {
  session.connect();
  await session.post('Profiler.enable');
  await session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  vfs = await import('@riftydev/vfs/internal');
  layer = await import('../src/template-layer.ts');
});
afterAll(() => session.disconnect());

/**
 * Blocks `run` runs, all together, and the most-run block of each function. V8 must report blocks in
 * each of `sources`, the files under test, and in every function that ran: one compiled before the
 * count was on hides its loops, and a small count would say nothing.
 */
async function cost(sources: readonly string[], run: () => void) {
  await session.post('Profiler.takePreciseCoverage');
  run();
  const { result } = await session.post('Profiler.takePreciseCoverage');
  const hottest: Record<string, number> = {};
  let blocks = 0;
  const seen = new Set<string>();
  const blind: string[] = [];
  for (const { url, functions } of result)
    if (/\/packages\/(isolate-guest|vfs)\/src\//.test(url))
      for (const { functionName, ranges, isBlockCoverage } of functions) {
        if (isBlockCoverage) seen.add(url.slice(url.lastIndexOf('/') + 1));
        else if (ranges.some(({ count }) => count > 0)) blind.push(functionName);
        for (const { count } of ranges) {
          blocks += count;
          hottest[functionName] = Math.max(hottest[functionName] ?? 0, count);
        }
      }
  expect(blind).toEqual([]);
  expect([...seen]).toEqual(expect.arrayContaining([...sources]));
  return { blocks, hottest };
}

const READER = ['template-layer.ts'];
const TREE = ['layered-fs-sync.ts', 'memory-backend.ts'];
const BIG = { maxBytes: 1 << 30 };
const ROWS = 20_000;
/** `ROWS` directories beside each other: a template entry for each row. */
const wide = (i: number) => `/node_modules/d${i}`;
const wideIndex = () =>
  layer.templateIndex(
    layer.packTemplate([
      { path: '/', dir: true, times: TIMES },
      { path: '/node_modules', dir: true, times: TIMES },
      ...Array.from({ length: ROWS }, (_, i) => ({ path: wide(i), dir: true, times: TIMES })),
    ]),
  );
type Index = ReturnType<typeof wideIndex>;
/** `fs`'s explicit nodes with these raw rows. */
const stateOf = (
  fs: InstanceType<typeof vfs.LayeredFsSync>,
  count: number,
  rows: Uint8Array,
): Uint8Array => {
  const state = layer.writeLayeredState(fs, BIG);
  return withRaw(state, blobOf(state), count, rows);
};
const read = (index: Index, bytes: Uint8Array, options = BIG): string => {
  try {
    layer.decodeLayeredState(vfs, index, bytes, options);
  } catch (e) {
    const { code, message } = e as { code?: string; message: string };
    return code === 'ERR_FS_SNAPSHOT_CORRUPT' ? message : (code ?? String(e));
  }
  return 'accepted';
};

/** `/workspace/t`, 12 000 levels, made top down by moving: each level's path stays short. */
const deepTree = () => {
  const fs = new vfs.LayeredFsSync(wideIndex());
  fs.mkdirSync('/workspace', {});
  fs.mkdirSync('/workspace/t', {});
  for (let i = 0; i < 12_000; i++) {
    fs.mkdirSync('/workspace/n', {});
    fs.renameSync('/workspace/t', '/workspace/n/t');
    fs.renameSync('/workspace/n', '/workspace/t');
  }
  return fs;
};

describe('the cost of a layered state, in blocks of code run', () => {
  it('rows stop at the cap, counted as what they stand for', async () => {
    const index = wideIndex();
    const rows = rawRows(Array.from({ length: ROWS }, (_, i) => [1, `/r${i}`, wide(i)] as const));
    const state = stateOf(new vfs.LayeredFsSync(index), ROWS, rows);
    let answer = '';
    const stopped = await cost(READER, () => {
      answer = read(index, state, { maxBytes: 1 << 20 });
    });
    expect(answer).toBe('ERR_FS_SNAPSHOT_TOO_LARGE');
    const whole = await cost(READER, () => {
      answer = read(index, state);
    });
    expect(answer).toBe('accepted');
    // The count sees the loops over the rows, in the reader and in the vfs.
    expect(whole.hottest.readLayeredState).toBeGreaterThanOrEqual(ROWS);
    expect(whole.hottest.fromWire).toBeGreaterThanOrEqual(ROWS);
    // It stopped at the cap, among the rows (7 528 blocks in the loop), not before them.
    expect(stopped.hottest.readLayeredState).toBeGreaterThan(1000);
    // Seen: 137 086 to 184 139 up to the cap, 1.4 to 2.4 M for all rows.
    expect(stopped.blocks).toBeLessThan(400_000);
    expect(whole.blocks).toBeLessThan(5_000_000);
  });

  it('rows in their hundreds of thousands stop at the second of one template entry', async () => {
    const index = wideIndex();
    const one = rawRows([[1, '/x', '/node_modules']]);
    const rows = new Uint8Array(one.byteLength * 400_000);
    for (let i = 0; i < 400_000; i++) rows.set(one, i * one.byteLength);
    const state = stateOf(new vfs.LayeredFsSync(index), 400_000, rows);
    let answer = '';
    const { blocks } = await cost(READER, () => {
      answer = read(index, state, { maxBytes: 64 << 20 });
    });
    // Read as far as the second row, and refused there.
    const second = state.byteLength - 399_999 * one.byteLength;
    expect(answer).toBe(
      `ERR_FS_SNAPSHOT_CORRUPT: a second row of one template entry at byte ${second}`,
    );
    expect(blocks).toBeLessThan(400); // seen: 119 to 168
  });

  it('a wide hostile state is read in time linear in it: 20 000 rows under a directory of 20 000 files', async () => {
    const index = wideIndex();
    const fs = new vfs.LayeredFsSync(index);
    fs.mkdirSync('/workspace', {});
    for (let i = 0; i < ROWS; i++) fs.writeFileSync(`/workspace/f${i}`, new Uint8Array(0));
    const rows = Array.from({ length: ROWS }, (_, i) => [1, `/workspace/r${i}`, wide(i)] as const);
    const state = stateOf(fs, ROWS, rawRows(rows));
    let answer = '';
    const { blocks } = await cost(READER, () => {
      answer = read(index, state);
    });
    expect(answer).toBe('accepted');
    expect(layer.readLayeredState(vfs, index, state, BIG).rows).toHaveLength(ROWS);
    // Seen: 10.9 to 12.1 M. A stat of the parent per row counts its 20 000 files each time: 400 M.
    expect(blocks).toBeLessThan(25_000_000);
  });

  it('a tree of 12 000 levels is renamed and removed at the cost of one call, with no stack', async () => {
    const fs = deepTree();
    const renamed = await cost(TREE, () => fs.renameSync('/workspace/t', '/workspace/u'));
    expect(() => layer.writeLayeredState(fs, { maxBytes: 64 << 20 })).toThrow(
      expect.objectContaining({ code: 'ERR_FS_SNAPSHOT_TOO_LARGE' }),
    );
    const removed = await cost(TREE, () => fs.rmSync('/workspace/u', { recursive: true }));
    expect(renamed.blocks).toBeLessThan(600); // seen: 258
    expect(removed.blocks).toBeLessThan(200); // seen: 88
  });

  it.each([
    ['beside it', '/workspace/f', '/workspace/f'],
    ['in it', '/workspace/t/f', null],
  ])('so is one with a file open %s (ADR-0645)', async (_where, path, left) => {
    const fs = deepTree();
    fs.writeFileSync(path, new Uint8Array([1]));
    const file = fs.openFileSync(path);
    const renamed = await cost(TREE, () => fs.renameSync('/workspace/t', '/workspace/u'));
    expect(file.pathSync()).toBe(left ?? '/workspace/u/f');
    const removed = await cost(TREE, () => fs.rmSync('/workspace/u', { recursive: true }));
    expect(file.pathSync()).toBe(left);
    expect(file.readRangeSync(0, 1)).toEqual(new Uint8Array([1]));
    expect(renamed.blocks).toBeLessThan(600); // as with none open
    expect(removed.blocks).toBeLessThan(200);
  });
});
