// ADR-0629: a Workbench guest sees min(host logical cores, maxCpus), default 4, in every
// realm: the program, its worker_threads Worker, its child and the child's Worker.
import { type Page, expect, test } from '@playwright/test';
import { THREAD, THREAD_CHILD, THREAD_PROBE } from '../fixtures/guest-cpu-count.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

async function readings(page: Page, maxCpus: number | undefined) {
  await bootOwner(page, {
    workspaceId: 'guest-cpu-count',
    template: 'hidden-empty',
    persistence: 'ephemeral',
    ...(maxCpus === undefined ? {} : { maxCpus }),
  });
  try {
    await writeOwnerFile(page, '/scratch/probe.cjs', THREAD_PROBE);
    await writeOwnerFile(page, '/scratch/thread.cjs', THREAD);
    await writeOwnerFile(page, '/scratch/thread-child.cjs', THREAD_CHILD);
    const line = await execLine(page, `node -p "require('os').availableParallelism()"`);
    expect(line.exit, line.out).toBe(0);
    const probe = await execLine(page, 'node probe.cjs');
    expect(probe.exit, probe.out).toBe(0);
    return { line: line.out, ...JSON.parse(probe.out) };
  } finally {
    await closeOwner(page);
  }
}

// The page's own reading is the host's: rifty never changes the embedder's navigator.
const host = (page: Page) => page.evaluate(() => navigator.hardwareConcurrency);

for (const row of [
  { name: 'default', cap: (_: number) => undefined, seen: (h: number) => Math.min(h, 4) },
  { name: 'maxCpus 2', cap: (_: number) => 2, seen: (h: number) => Math.min(h, 2) },
  { name: 'maxCpus above the host', cap: (h: number) => h + 3, seen: (h: number) => h },
]) {
  test(`Workbench guest CPU count: ${row.name}`, async ({ page }) => {
    await gotoHarness(page);
    const cores = await host(page);
    const n = row.seen(cores);
    const three = [n, n, n];
    expect(await readings(page, row.cap(cores))).toEqual({
      // A terminal is a TTY: Node's -p prints the number in inspect's color.
      line: `\u001b[33m${n}\u001b[39m\n`,
      main: three,
      thread: three,
      child: { main: three, thread: three },
    });
    expect(await host(page)).toBe(cores);
  });
}
