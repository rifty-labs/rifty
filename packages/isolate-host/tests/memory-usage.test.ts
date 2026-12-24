/**
 * `process.memoryUsage()` in a run is its isolate's own memory, read at the call (ADR-0639): never
 * the worker process's, which other runs share.
 */
import { expect, it } from 'vitest';
import { runCode } from '../src/index.ts';

const MiB = 2 ** 20;
const KEYS = ['rss', 'heapTotal', 'heapUsed', 'external', 'arrayBuffers'];

it('counts what the program just allocated, buffers and heap apart, in the same turn', async () => {
  const { stdout, stderr } = await runCode(`
    const before = process.memoryUsage();
    globalThis.buffer = new Uint8Array(50 * 2 ** 20).fill(1);
    const buffers = process.memoryUsage();
    globalThis.heap = Array.from({ length: 4e6 }, (_, i) => i + 0.5);
    const heap = process.memoryUsage();
    console.log(JSON.stringify({ before, buffers, heap, rss: process.memoryUsage.rss() }));
  `);
  expect(stderr).toBe('');
  const { before, buffers, heap, rss } = JSON.parse(stdout);
  for (const usage of [before, buffers, heap]) {
    expect(Object.keys(usage)).toEqual(KEYS);
    expect(Object.values(usage).every((v) => Number.isInteger(v) && (v as number) >= 0)).toBe(true);
  }
  const grown = (of: string, from: Record<string, number>, to: Record<string, number>) =>
    (to[of] ?? 0) - (from[of] ?? 0);
  // physical: observed 52428840 bytes, margin 2.0× (50 MiB of buffer; linux-x64, 2026-12-24)
  for (const of of ['arrayBuffers', 'external', 'rss'])
    expect(grown(of, before, buffers), of).toBeGreaterThanOrEqual(25 * MiB);
  // physical: observed 38640592 and 59029699 bytes, margin 2.4× (32 MB of doubles; the same run)
  for (const of of ['heapUsed', 'rss'])
    expect(grown(of, buffers, heap), of).toBeGreaterThanOrEqual(16_000_000);
  // physical: observed 111458603 bytes, margin 2.7× (both held; linux-x64, 3 runs, 2026-12-23)
  expect(rss - before.rss).toBeGreaterThanOrEqual(40_000_000);
});
