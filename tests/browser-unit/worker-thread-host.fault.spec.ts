import { stripVTControlCharacters } from 'node:util';
import { type Page, type Worker, expect, test } from '@playwright/test';
import { registryLock } from '../registry-locks/locks.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  execLineKeys,
  execLineUntil,
  gotoHarness,
  writeOwnerFile,
} from './fixtures.ts';

// `worker_threads` Workers are the host's (ADR-0647), so the host must end every one of them: each
// way a thread or its process ends, counted over the page's real Workers.

const THREADS = 200;

const MANY = `const { Worker, isMainThread, parentPort } = require('node:worker_threads');
if (!isMainThread) {
  parentPort.once('message', (how) => { if (how === 'exit') process.exit(3); });
  parentPort.postMessage('up');
} else {
  const codes = {};
  const one = (i) => new Promise((done) => {
    const thread = new Worker(__filename);
    thread.on('exit', (code) => { codes[code] = (codes[code] ?? 0) + 1; done(); });
    thread.on('message', () => {
      if (i % 3 === 0) thread.terminate();
      else thread.postMessage(i % 3 === 1 ? 'exit' : 'return');
    });
  });
  let next = 0;
  const lane = async () => { while (next < ${THREADS}) await one(next++); };
  Promise.all(Array.from({ length: 8 }, lane)).then(() => console.log(JSON.stringify(codes)));
}
`;

// Threads that never end: idle, spinning, with a thread of their own, and one still starting.
const LIVE = `const { Worker, isMainThread, workerData, parentPort } = require('node:worker_threads');
const start = (role) => new Worker(__filename, { workerData: role });
if (!isMainThread) {
  if (workerData === 'parent') start('idle').on('message', () => parentPort.postMessage('up'));
  else parentPort.postMessage('up');
  if (workerData === 'spin') for (;;);
  setInterval(() => {}, 1e6);
} else {
  let up = 0;
  const threads = [];
  for (const role of ['idle', 'spin', 'parent']) threads.push(start(role).on('message', () => {
    if (++up < 3) return;
    start('idle');
    console.log('up');
    if (process.argv[2] === 'terminate') for (const thread of threads) thread.terminate();
    if (process.argv[2] !== 'throw' && process.argv[2]) process.exit(4);
    if (process.argv[2] === 'throw') throw new Error('boom');
  }));
}
`;

const extra = (page: Page, baseline: readonly Worker[]): number =>
  page.workers().filter((worker) => !baseline.includes(worker)).length;

test('the host keeps no Worker of a thread, however the thread or its process ends', async ({
  page,
}) => {
  test.setTimeout(420_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-worker-thread-host',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    await writeOwnerFile(page, '/scratch/many.cjs', MANY);
    await writeOwnerFile(page, '/scratch/live.cjs', LIVE);
    const baseline = page.workers();
    const gone = (what: string) =>
      expect.poll(() => extra(page, baseline), { message: what, timeout: 30_000 }).toBe(0);

    const many = await execLine(page, 'node many.cjs');
    // Node 24.16.0: a third each terminated (1), exited (3) and returned (0).
    expect(stripVTControlCharacters(many.out)).toContain('{"0":66,"1":67,"3":67}');
    expect(many.exit, many.out).toBe(0);
    await gone(`${String(THREADS)} threads`);

    for (const [how, exit] of [
      ['exit', 4],
      // Nested in the process, each of these kept its realm (compat process.md, ADR-0548).
      ['terminate', 4],
      ['terminate', 4],
      ['terminate', 4],
      ['throw', 1],
    ] as const) {
      const run = await execLine(page, `node live.cjs ${how}`);
      expect(run.out).toContain('up');
      expect(run.exit, run.out).toBe(exit);
      await gone(how);
    }
    const interrupted = await execLineKeys(page, 'node live.cjs', [{ after: 'up', key: '\x03' }]);
    // Which signal a Ctrl-C reports is the terminal's own contract, not this test's.
    expect(interrupted.exit.code, interrupted.out).toBeNull();
    await gone('Ctrl-C');
    const stopped = await execLineUntil(page, 'node live.cjs', 'up');
    expect(stopped.out).toContain('up');
    await gone('stopped');
  } finally {
    await closeOwner(page);
  }
});

test('@tailwindcss/oxide scans a tree of 30 directories (its pool waits in Atomics.wait)', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-tailwind-oxide',
    persistence: 'ephemeral',
    hiddenEmptyBoot: true,
  });
  try {
    await writeOwnerFile(
      page,
      '/scratch/package.json',
      '{\n  "name": "bu-tailwind-oxide",\n  "private": true,\n  "dependencies": {\n    "@tailwindcss/oxide": "4.3.5"\n  }\n}\n',
    );
    // Lock mode (ADR-0586): the install replays the committed lock; live (nightly) resolves fresh.
    const lock = registryLock('bu-tailwind-oxide');
    if (lock !== undefined) await writeOwnerFile(page, '/scratch/package-lock.json', lock);
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    await writeOwnerFile(
      page,
      '/scratch/scan.mjs',
      `import { mkdirSync, writeFileSync } from 'node:fs';
import { Scanner } from '@tailwindcss/oxide';
for (let i = 0; i < 30; i++) {
  mkdirSync('src/d' + i, { recursive: true });
  for (let j = 0; j < 4; j++) writeFileSync('src/d' + i + '/f' + j + '.html', '<p class="p-' + i + ' text-red-' + (j + 1) * 100 + ' mt-[' + i + 'px]">');
}
const scanner = new Scanner({ sources: [{ base: process.cwd() + '/src', pattern: '**/*', negated: false }] });
const found = scanner.scan();
console.log(found.length, found.filter((name) => /^(p-|mt-)/.test(name)).length, scanner.files.length);
`,
    );
    const run = await execLine(page, 'node scan.mjs');
    // Live Node 24.16.0, same package version (2026-12-23).
    expect(stripVTControlCharacters(run.out).trim()).toBe('65 60 120');
    expect(run.exit, run.out).toBe(0);
  } finally {
    await closeOwner(page);
  }
});
