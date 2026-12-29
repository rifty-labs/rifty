import { getHeapStatistics } from 'node:v8';
import { type Page, expect } from '@playwright/test';

export const HEAP_FIELDS = `
const stats = require('node:v8').getHeapStatistics();
const fields = Object.keys(stats).map(key => {
  try { return [key, stats[key]]; }
  catch (error) { return [key, error.name, error.feature]; }
});
const [first] = fields.find(field => field.length === 3);
for (const copy of [() => ({ ...stats }), () => JSON.stringify(stats)]) {
  try { copy(); throw Error('expected an unavailable field'); }
  catch (error) {
    if (error.name !== 'NotImplementedError' || error.feature !== 'v8.getHeapStatistics.' + first) throw error;
  }
}
module.exports = fields;
`;

export const HEAP_GUEST = `${HEAP_FIELDS}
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

/**
 * `heap`: the realm reads heap sizes too (a page its own, a cross-origin isolated page's Worker the tab's); else they
 * are `none`: `NaN`, which JSON has as `null`.
 */
export function expectedFields(
  limit: number | undefined,
  heap: boolean,
  none: number | null = null,
) {
  return Object.keys(getHeapStatistics()).map((key) => {
    if (key === 'heap_size_limit' && limit !== undefined) return [key, limit];
    if (key === 'total_heap_size' || key === 'used_heap_size')
      return [key, heap && limit !== undefined ? expect.any(Number) : none];
    return [key, 'NotImplementedError', `v8.getHeapStatistics.${key}`];
  });
}

export function expectWorkerHeaps(output: string, limit: number | undefined, heap: boolean): void {
  const fields = expectedFields(limit, heap);
  expect(
    output
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line)),
  ).toEqual([fields, fields, fields]);
}
