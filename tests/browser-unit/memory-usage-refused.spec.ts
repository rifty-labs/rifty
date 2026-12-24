import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// The lane's headless shell has no site isolation, so it refuses to measure the tab. A program must
// not lose its own error handling to a throw Node never makes: vitest's vmThreads pool hung on it.
const ASK = `
const { spawn } = require('node:child_process');
const seen = [];
const poll = setInterval(() => {
  try { seen.push(process.memoryUsage().rss, process.memoryUsage.rss()); } catch (e) { seen.push(e.message); }
  if (seen.length < 40) return;
  clearInterval(poll);
  const child = spawn(process.execPath, ['-p', 'process.memoryUsage().rss']);
  let out = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { out += chunk; });
  child.on('close', () => console.log(JSON.stringify([...seen, Number(out)])));
}, 100);
`;

test('process.memoryUsage() goes on answering where the browser refuses to measure the tab', async ({
  page,
}) => {
  await gotoHarness(page);
  await page.evaluate(async () => {
    const { measureUserAgentSpecificMemory: measure } = performance as unknown as {
      measureUserAgentSpecificMemory(): Promise<unknown>;
    };
    const refused = await measure.call(performance).then(
      () => false,
      (error: Error) => error.name === 'SecurityError',
    );
    if (!refused) throw new Error('this browser measures the tab: the row needs one that refuses');
  });
  await bootOwner(page, {
    workspaceId: 'memory-usage-refused',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    await writeOwnerFile(page, '/scratch/ask.cjs', ASK);
    const { exit, out } = await execLine(page, 'node ask.cjs');
    expect(exit, out).toBe(0);
    const seen = JSON.parse(out);
    expect(seen).toHaveLength(41);
    expect(seen.filter((value: unknown) => typeof value !== 'number' || !(value > 0))).toEqual([]);
  } finally {
    await closeOwner(page);
  }
});
