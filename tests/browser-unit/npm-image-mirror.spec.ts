import { gunzipSync } from 'node:zlib';
import { type Page, type Worker, expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  sourceWorkerAssets,
  writeOwnerFile,
} from './fixtures.ts';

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

/** `lib`'s entries in the image, as the probe prints them: name, kind, size (files). */
function imageListing(image: Buffer): string {
  const bytes = gunzipSync(image);
  const rows = JSON.parse(bytes.subarray(0, bytes.indexOf(10)).toString()) as [
    string,
    number,
    string | number,
  ][];
  const lib = '/usr/local/lib/node_modules/npm/lib/';
  const entries = new Map<string, [string, string, number]>();
  for (const [path, , value] of rows) {
    if (!path.startsWith(lib)) continue;
    const [name, ...rest] = path.slice(lib.length).split('/');
    if (name === undefined) continue;
    if (rest.length > 0) entries.set(name, [name, 'd', 0]);
    else entries.set(name, [name, typeof value === 'string' ? 'l' : 'f', Number(value)]);
  }
  return JSON.stringify([...entries.keys()].sort().map((name) => entries.get(name)));
}

// Every object a guest reaches from its globals, `fs`, `process` and `require`, getters run
// (inherited ones on the instance), Map and Set entries: the paths holding a SharedArrayBuffer or a view over one.
const REACH = `const roots = [['globalThis', globalThis], ['fs', require('node:fs')], ['process', process],
  ['require', require], ['module', module]];
if (process.argv[2] === 'plant') {
  class Box { get inner() { return [new Int32Array(new SharedArrayBuffer(8))]; } }
  globalThis.planted = { box: new Box() };
}
const seen = new Set();
const found = [];
const queue = roots.map(([path, value]) => [path, value, 0]);
while (queue.length > 0 && seen.size < 400000) {
  const [path, value, depth] = queue.shift();
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null) continue;
  if (seen.has(value)) continue;
  seen.add(value);
  let shared = value instanceof SharedArrayBuffer;
  try { shared ||= ArrayBuffer.isView(value) && value.buffer instanceof SharedArrayBuffer; } catch {}
  if (shared) { found.push(path); continue; }
  // Elements of a binary view are numbers.
  if (depth >= 12 || ArrayBuffer.isView(value) || value instanceof ArrayBuffer) continue;
  try {
    if (value instanceof Map) for (const [k, v] of value) queue.push([path + '<k>', k, depth + 1], [path + '<v>', v, depth + 1]);
    if (value instanceof Set) for (const v of value) queue.push([path + '<v>', v, depth + 1]);
  } catch {}
  const keys = new Set();
  try {
    for (let at = value; at !== null && at !== Object.prototype && at !== Function.prototype;
      at = Object.getPrototypeOf(at)) for (const key of Reflect.ownKeys(at)) keys.add(key);
    queue.push([path + '.__proto__', Object.getPrototypeOf(value), depth + 1]);
  } catch {}
  for (const key of keys) {
    let child;
    try { child = value[key]; } catch { continue; }
    queue.push([path + '.' + String(key), child, depth + 1]);
  }
}
console.log(JSON.stringify({ found: found.slice(0, 5), walked: seen.size > 1000 }));
process.exit(0);`;

/** The owner's fs handlers: every guest's metadata request ends there (a worker_threads child's through its parent's relay). */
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
    // Counts inside the running owner, reached through its module's URL.
    workerAssets: await sourceWorkerAssets(page),
  });
  try {
    const probe = `const fs = require('node:fs');
const lib = '/usr/local/lib/node_modules/npm/lib/';
const out = [];
for (const name of fs.readdirSync(lib).sort()) {
  const stat = fs.lstatSync(lib + name);
  const kind = stat.isDirectory() ? 'd' : stat.isSymbolicLink() ? 'l' : 'f';
  out.push([name, kind, kind === 'f' ? fs.statSync(lib + name).size : 0]);
  if (fs.existsSync(lib + name + '.missing')) out.push('found ' + name + '.missing');
}
console.log(JSON.stringify(out));`;
    const listing = imageListing(image);
    expect(JSON.parse(listing).length, 'the image has a lib directory').toBeGreaterThan(5);
    await writeOwnerFile(page, '/scratch/reach.cjs', REACH);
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
      if (/probe|thread/.test(line))
        expect(run.out, `${line}: lib as the image`).toContain(listing);
      const counts = await take();
      expect(counts.under, `${line}: owner requests under the image root (of ${counts.all})`).toBe(
        0,
      );
      expect(counts.all, `${line}: the counter saw this command`).toBeGreaterThan(0);
    }
    // No SharedArrayBuffer reachable from the guest, the mirror's included; the walk finds a planted one.
    const reach = await execLine(page, 'node reach.cjs');
    expect(reach.exit, reach.out).toBe(0);
    expect(JSON.parse(reach.out)).toEqual({ found: [], walked: true });
    const planted = await execLine(page, 'node reach.cjs plant');
    expect(JSON.parse(planted.out).found).toContain('globalThis.planted.box.inner.0');
    // The next project in this owner covers again: the closed one uncovered the buffer.
    const reopened = await page.evaluate(
      async ({ url }) => {
        const fixture = await import(/* @vite-ignore */ url);
        await fixture.currentProject().close();
        const workbench = fixture.currentWorkbench();
        const definition = workbench.playground.define(
          await fixture.projectPlan({ workspaceId: 'npm-mirror-next', template: 'hidden-empty' }),
        );
        // Another project: the scratch reset to another starter, opened in this owner.
        await workbench.playground.catalog.reset({ target: { kind: 'scratch' }, definition });
        const project = await workbench.openProject(definition);
        try {
          const terminal = project.terminals.open();
          let out = '';
          terminal.attach((chunk: string) => {
            out += chunk;
          });
          const run = terminal.run('npm --version');
          const exit = await run.exited;
          await run.close();
          await terminal.close();
          return { code: exit.code, out };
        } finally {
          await project.close();
        }
      },
      { url: sealedWorkbenchFixtureUrl },
    );
    expect(reopened.code, reopened.out).toBe(0);
    expect(reopened.out).toContain('11.21.3');
    const next = await take();
    expect(next.under, `next project: owner requests under the image root (of ${next.all})`).toBe(
      0,
    );
    expect(next.all, 'the counter saw the next project').toBeGreaterThan(0);
  } finally {
    await closeOwner(page);
  }
});
