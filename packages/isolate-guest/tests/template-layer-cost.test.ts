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

/** Blocks `run` runs, all together, and the most-run block of each function. */
async function cost(run: () => void) {
  await session.post('Profiler.takePreciseCoverage');
  run();
  const { result } = await session.post('Profiler.takePreciseCoverage');
  const hottest: Record<string, number> = {};
  let blocks = 0;
  for (const { url, functions } of result)
    if (/\/packages\/(isolate-guest|vfs)\/src\//.test(url))
      for (const { functionName, ranges } of functions)
        for (const { count } of ranges) {
          blocks += count;
          hottest[functionName] = Math.max(hottest[functionName] ?? 0, count);
        }
  return { blocks, hottest };
}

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
    return (e as { code?: string }).code ?? String(e);
  }
  return 'accepted';
};

describe('the cost of a layered state, in blocks of code run', () => {
  it('rows stop at the cap, counted as what they stand for', async () => {
    const index = wideIndex();
    const rows = rawRows(Array.from({ length: ROWS }, (_, i) => [1, `/r${i}`, wide(i)] as const));
    const state = stateOf(new vfs.LayeredFsSync(index), ROWS, rows);
    let answer = '';
    const stopped = await cost(() => {
      answer = read(index, state, { maxBytes: 1 << 20 });
    });
    expect(answer).toBe('ERR_FS_SNAPSHOT_TOO_LARGE');
    const whole = await cost(() => {
      answer = read(index, state);
    });
    expect(answer).toBe('accepted');
    // The count sees the loops over the rows, in the reader and in the vfs.
    expect(whole.hottest.readLayeredState).toBeGreaterThanOrEqual(ROWS);
    expect(whole.hottest.fromWire).toBeGreaterThanOrEqual(ROWS);
    // Seen: 184 139 to the cap (1 row in 10), 2.3 to 2.4 M for all rows.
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
    const { blocks } = await cost(() => {
      answer = read(index, state, { maxBytes: 64 << 20 });
    });
    expect(answer).toBe('ERR_FS_SNAPSHOT_CORRUPT');
    expect(blocks).toBeLessThan(400); // seen: 121 to 168
  });

  it('a wide hostile state is read in time linear in it: 20 000 rows under a directory of 20 000 files', async () => {
    const index = wideIndex();
    const fs = new vfs.LayeredFsSync(index);
    fs.mkdirSync('/workspace', {});
    for (let i = 0; i < ROWS; i++) fs.writeFileSync(`/workspace/f${i}`, new Uint8Array(0));
    const rows = Array.from({ length: ROWS }, (_, i) => [1, `/workspace/r${i}`, wide(i)] as const);
    const state = stateOf(fs, ROWS, rawRows(rows));
    let answer = '';
    const { blocks } = await cost(() => {
      answer = read(index, state);
    });
    expect(answer).toBe('accepted');
    // Seen: 10.9 to 12.1 M. A stat of the parent per row counts its 20 000 files each time: 400 M.
    expect(blocks).toBeLessThan(25_000_000);
  });

  it('a tree of 12 000 levels is renamed and removed at the cost of one call, with no stack', async () => {
    const fs = new vfs.LayeredFsSync(wideIndex());
    fs.mkdirSync('/workspace', {});
    // Made top down by moving: each level's path stays short.
    fs.mkdirSync('/workspace/t', {});
    for (let i = 0; i < 12_000; i++) {
      fs.mkdirSync('/workspace/n', {});
      fs.renameSync('/workspace/t', '/workspace/n/t');
      fs.renameSync('/workspace/n', '/workspace/t');
    }
    const renamed = await cost(() => fs.renameSync('/workspace/t', '/workspace/u'));
    expect(() => layer.writeLayeredState(fs, { maxBytes: 64 << 20 })).toThrow(
      expect.objectContaining({ code: 'ERR_FS_SNAPSHOT_TOO_LARGE' }),
    );
    const removed = await cost(() => fs.rmSync('/workspace/u', { recursive: true }));
    expect(renamed.blocks).toBeLessThan(600); // seen: 258
    expect(removed.blocks).toBeLessThan(200); // seen: 88
  });
});
