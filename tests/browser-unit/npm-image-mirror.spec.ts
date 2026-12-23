import { type Page, type Worker, expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// ADR-0628: guests answer metadata under the npm image's owned root from the owner's mirror.
// Observed at the owner: its fs handlers count the metadata requests that reach it per path.
const npmImageUrl = '/assets/npm.bin';
const registryOrigin = new URL(registryUpstream({})).origin;
const ROOT = '/guest/usr/local/lib/node_modules/npm/';
// Outside the mirror root: the owner still answers it, which proves the counter counts.
const BIN = '/guest/usr/local/bin/npm';
const METHODS = [
  'fs.exists',
  'fs.stat',
  'fs.statOrNull',
  'fs.lstat',
  'fs.readdir',
  'fs.readlink',
  'fs.realpath',
];

/** Every realm serving fs requests (the owner; a Node realm relaying its worker_threads): zero is zero in each. */
type Counts = { under: number; bin: number; all: number };

async function countOwnerRequests(page: Page): Promise<() => Promise<Counts>> {
  const counters: Worker[] = [];
  for (const worker of page.workers()) {
    const installed = await worker
      .evaluate(
        async ({ methods, root, bin, url }) => {
          // The realm's own module instance (vite serves each source module at one URL).
          const { getKernelHandlers } = await import(/* @vite-ignore */ url);
          const table = (
            getKernelHandlers() as { handlers: Map<string, { handler: (p: unknown) => unknown }> }
          ).handlers;
          const state = { under: 0, bin: 0, all: 0 };
          (globalThis as { __mirrorProof?: typeof state }).__mirrorProof = state;
          for (const method of methods) {
            const registration = table.get(method);
            if (registration === undefined) return false;
            const handler = registration.handler;
            registration.handler = (payload: unknown) => {
              const path = (payload as { path?: unknown } | null)?.path;
              state.all++;
              if (typeof path === 'string' && `${path}/`.includes(root)) state.under++;
              if (typeof path === 'string' && path.endsWith(bin)) state.bin++;
              return handler(payload);
            };
          }
          return true;
        },
        {
          methods: METHODS,
          root: ROOT,
          bin: BIN,
          url: `/@fs${process.cwd()}/packages/kernel/src/ipc/kernel-dispatcher.ts`,
        },
      )
      .catch(() => false);
    if (installed) counters.push(worker);
  }
  expect(counters.length).toBeGreaterThan(0);
  return async () => {
    const total: Counts = { under: 0, bin: 0, all: 0 };
    for (const worker of counters) {
      const state = await worker.evaluate(() => {
        const s = (globalThis as { __mirrorProof?: Counts }).__mirrorProof;
        const out = { under: s?.under ?? 0, bin: s?.bin ?? 0, all: s?.all ?? 0 };
        if (s) Object.assign(s, { under: 0, bin: 0, all: 0 });
        return out;
      });
      total.under += state.under;
      total.bin += state.bin;
      total.all += state.all;
    }
    return total;
  };
}

test('npm, its script children and worker_threads read the npm image from the mirror', async ({
  page,
}) => {
  await gotoHarness(page);
  const image = buildNpmImage();
  await page
    .context()
    .route('**/assets/npm.bin', (route) =>
      route.fulfill({ body: image, contentType: 'application/octet-stream' }),
    );
  await page
    .context()
    .route('**/npm-registry/npm', (route) => route.fulfill({ status: 404, body: '{}' }));
  await bootOwner(page, {
    workspaceId: 'npm-mirror',
    template: 'hidden-empty',
    registryOrigin,
    npmImageUrl,
  });
  try {
    const probe = `const fs = require('node:fs');
let n = 0;
for (const name of fs.readdirSync('/usr/local/lib/node_modules/npm/lib')) {
  fs.statSync('/usr/local/lib/node_modules/npm/lib/' + name);
  fs.existsSync('/usr/local/lib/node_modules/npm/lib/' + name + '.missing');
  n++;
}
console.log(n > 10 ? 'ok' : 'few ' + n);`;
    await writeOwnerFile(page, '/scratch/probe.cjs', probe);
    await writeOwnerFile(
      page,
      '/scratch/thread.cjs',
      `const { Worker } = require('node:worker_threads');
const w = new Worker('./probe.cjs');
w.on('exit', (code) => process.exit(code));`,
    );
    await writeOwnerFile(
      page,
      '/scratch/package.json',
      JSON.stringify({ name: 'app', scripts: { probe: 'node probe.cjs' } }),
    );
    await writeOwnerFile(
      page,
      '/scratch/exists.cjs',
      `const fs = require('node:fs');
let n = 0;
for (let i = 0; i < 50; i++) if (fs.existsSync('/usr/local/lib/node_modules/npm/package.json')) n++;
for (let i = 0; i < 50; i++) fs.lstatSync('/usr/local/bin/npm');
console.log(String(n));`,
    );
    const take = await countOwnerRequests(page);
    // Every shell line mounts the image first (prepareShell); before-mount answers: guest-vfs-mirror.test.ts.
    const first = await execLine(page, 'node exists.cjs');
    expect(first).toEqual({ exit: 0, out: '50\n' });
    const control = await take();
    expect(
      control.bin,
      'the counter sees the owner answer lstat outside the root',
    ).toBeGreaterThanOrEqual(50);
    expect(control.under, 'exists under the root, counted').toBe(0);
    for (const line of [
      'node exists.cjs',
      'node probe.cjs',
      'node thread.cjs',
      'npm --version',
      'npm run probe',
    ]) {
      const run = await execLine(page, line);
      expect(run.exit, `${line}: ${run.out}`).toBe(0);
      if (line === 'npm --version') expect(run.out).toContain('11.21.3');
      const counts = await take();
      expect(counts.under, `${line}: owner requests under the image root (of ${counts.all})`).toBe(
        0,
      );
      expect(counts.all, `${line}: the counter saw this command`).toBeGreaterThan(0);
    }
  } finally {
    await closeOwner(page);
  }
});
