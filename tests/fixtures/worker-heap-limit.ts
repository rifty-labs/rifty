import { getHeapStatistics } from 'node:v8';
import { type Page, expect } from '@playwright/test';

export const HEAP_GUEST = `
const stats = require('node:v8').getHeapStatistics();
const fields = Object.keys(stats).map(key => {
  try { return [key, stats[key]]; }
  catch (error) { return [key, error.name, error.feature]; }
});
console.log(JSON.stringify(fields));
const depth = Number(process.argv[2] || 0);
if (depth < 2) {
  const child = require('node:child_process').spawn(process.execPath, ['heap.cjs', String(depth + 1)]);
  child.stdout.pipe(process.stdout, { end: false });
  child.stderr.pipe(process.stderr, { end: false });
  child.on('close', code => { process.exitCode = code; });
}
`;

export async function pageLimit(
  page: Page,
  absent: boolean,
  chromium = true,
): Promise<number | undefined> {
  const limit = await page.evaluate((absent) => {
    if (absent) Object.defineProperty(performance, 'memory', { value: undefined });
    return (performance as Performance & { memory?: { jsHeapSizeLimit: number } }).memory
      ?.jsHeapSizeLimit;
  }, absent);
  if (absent || !chromium) expect(limit).toBeUndefined();
  else expect(limit).toBeGreaterThan(0);
  return limit;
}

export function expectWorkerHeaps(output: string, limit: number | undefined): void {
  const fields = Object.keys(getHeapStatistics()).map((key) =>
    key === 'heap_size_limit' && limit !== undefined
      ? [key, limit]
      : [key, 'NotImplementedError', `v8.getHeapStatistics.${key}`],
  );
  expect(
    output
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line)),
  ).toEqual([fields, fields, fields]);
}
