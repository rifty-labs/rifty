import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// Full Chromium: the headless shell has no site isolation, so it refuses to measure a tab.
test.use({ channel: 'chromium' });

const MiB = 2 ** 20;
const HELD = 400 * MiB;
const KEYS = ['rss', 'heapTotal', 'heapUsed', 'external', 'arrayBuffers'];

const HOLD = `
const { spawn } = require('node:child_process');
const usage = () => { const u = process.memoryUsage(); return { ...u, keys: Object.keys(u), external: String(u.external), arrayBuffers: String(u.arrayBuffers) }; };
const first = usage();
globalThis.held = new Uint8Array(${HELD}).fill(1);
const rss = process.memoryUsage.rss();
const poll = setInterval(() => {
  const measured = usage();
  // The page's own heap has spare room; the tab's measurement reports live bytes only.
  if (measured.heapTotal !== measured.heapUsed) return;
  clearInterval(poll);
  const child = spawn(process.execPath, ['-p', 'process.memoryUsage().rss']);
  let second = '';
  child.stdout.on('data', (chunk) => { second += chunk; });
  child.on('close', () => console.log(JSON.stringify({ first, rss, measured, second: Number(second), held: held.length })));
}, 100);
`;

test('process.memoryUsage() grows by what the program holds once the page measured the tab', async ({
  page,
}) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'memory-usage',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    await writeOwnerFile(page, '/scratch/hold.cjs', HOLD);
    const { exit, out } = await execLine(page, 'node hold.cjs');
    expect(exit, out).toBe(0);
    const { first, rss, measured, second } = JSON.parse(out);
    expect(rss).toBeGreaterThan(0);
    for (const usage of [first, measured]) {
      expect(usage.keys).toEqual(KEYS);
      // The browser does not tell buffers from the heap.
      expect([usage.external, usage.arrayBuffers]).toEqual(['NaN', 'NaN']);
      expect(usage.heapUsed).toBeGreaterThan(0);
    }
    // physical: observed 547560397 bytes, margin 2.6× (419430400 held; Chromium 148 linux-x64, 2 runs, 2026-12-23)
    expect(measured.rss - first.rss).toBeGreaterThanOrEqual(209_715_200);
    // The last measurement is the tab's: another process has it at its first call.
    // physical: observed 577597484 bytes, margin 2.7× (the same runs)
    expect(second).toBeGreaterThanOrEqual(209_715_200);
  } finally {
    await closeOwner(page);
  }
});

test('winston logs an uncaught exception with its memory usage', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'memory-usage-winston',
    persistence: 'ephemeral',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: 'winston',
      templateId: 'browser-unit:winston',
      files: {
        '/package.json': '{"name":"bu-winston","private":true}\n',
        '/main.cjs': `
const winston = require('winston');
winston.createLogger({ transports: [new winston.transports.Console({ handleExceptions: true })] });
setTimeout(() => { throw new Error('boom'); }, 1);
`,
        ...registryLockFile('/package-lock.json', 'bu-winston'),
      },
      dependencies: { winston: '3.19.0' },
      firstMaterialization: { kind: 'install' },
      entryPath: '/main.cjs',
    },
  });
  try {
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    const { exit, out } = await execLine(page, 'node main.cjs');
    expect(exit, out).toBe(1);
    const line = JSON.parse(out);
    expect(line.message).toContain('uncaughtException: boom');
    expect(line.process.memoryUsage).toEqual({
      rss: expect.any(Number),
      heapTotal: expect.any(Number),
      heapUsed: expect.any(Number),
      external: null,
      arrayBuffers: null,
    });
  } finally {
    await closeOwner(page);
  }
});
