import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Page, type Worker, expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import {
  collectLockTarballs,
  prefetchLockTarballs,
  readCached,
} from '../../tools/registry/src/lock-tarballs.ts';
import { registryUpstream, tarballCacheDir } from '../../tools/registry/src/registry-mode.ts';
import {
  bootOwner,
  closeOwner,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  sourceWorkerAssets,
} from './fixtures.ts';
import { blockExternalRequests } from './fixtures/npm-express/scenario.ts';
import { replay } from './fixtures/pnpm-express/registry.ts';

// ADR-0631: the second pnpm process of a session runs pnpm.mjs from the first one's plan.
// Observed at the owner's store methods: every guest's call ends there: a program's, its
// threads' and its children's at any depth (ADR-0666).
// Vite's graph: the owner's dispatcher is reachable.

const files = {
  'package.json': `${JSON.stringify({ name: 'app', private: true })}\n`,
  'pnpm-workspace.yaml': [
    'updateNotifier: false',
    'fetchMinSpeedKiBps: 0',
    'fetchWarnTimeoutMs: 3600000',
    '',
  ].join('\n'),
  'quiet.cjs': `require('node:fs').appendFileSync(require('node:path').join(require('node:os').homedir(), '.npmrc'), '\\nupdate-notifier=false\\n');`,
};

/**
 * Who calls the store, compared with live Node: a guest's `spawn`, `spawnSync` and `execSync`
 * children load big.mjs; a worker_thread loads wait-big.mjs (~5 MB, ~0.7 s to transform) while
 * its parent blocks in `Atomics.wait` on it from before the read (the round-4 review's hang).
 */
const guests = {
  'big.mjs': `export const pad = '${'b'.repeat(70_000)}';\nconsole.log('big=' + pad.length);\n`,
  'sync.cjs': [
    "const { spawnSync } = require('node:child_process');",
    "const r = spawnSync(process.execPath, ['big.mjs'], { stdio: 'inherit' });",
    "console.log('sync:' + r.status);",
    '',
  ].join('\n'),
  'async.cjs': [
    "const { spawn } = require('node:child_process');",
    "const c = spawn(process.execPath, ['big.mjs'], { stdio: ['ignore', 'pipe', 'inherit'] });",
    "let out = '';",
    "c.stdout.on('data', (d) => { out += d; });",
    "c.on('close', (code) => console.log('async:' + out.trim() + ' ' + code));",
    '',
  ].join('\n'),
  'exec.cjs':
    "process.stdout.write('exec:' + require('node:child_process').execSync('node big.mjs'));\n",
  'wait.mjs': [
    "import { Worker } from 'node:worker_threads';",
    "import { once } from 'node:events';",
    'const flag = new Int32Array(new SharedArrayBuffer(4));',
    "const w = new Worker(new URL('./wait-worker.mjs', import.meta.url), { workerData: flag });",
    "const exited = once(w, 'exit');",
    "await once(w, 'message');",
    "w.postMessage('go');",
    '// The Worker reads, transforms and wakes it; one that cannot finish leaves 0 after the bound.',
    'Atomics.wait(flag, 0, 0, 10_000);',
    "console.log('loaded=' + Atomics.load(flag, 0));",
    'await exited;',
    '',
  ].join('\n'),
  'wait-worker.mjs': [
    "import { parentPort, workerData as flag } from 'node:worker_threads';",
    "parentPort.once('message', async () => {",
    "  const { n } = await import('./wait-big.mjs');",
    '  Atomics.store(flag, 0, n % 7 === 0 ? 1 : 2);',
    '  Atomics.notify(flag, 0);',
    '});',
    "parentPort.postMessage('ready');",
    '',
  ].join('\n'),
  'wait-big.mjs': `export let n = 0;\n${Array.from({ length: 300_000 }, (_, i) => `n += ${i} % 7;\n`).join('')}`,
};

// pnpm 11.5.2's two ESM modules above the store's 64 KiB floor, by source length (UTF-16 units:
// the key's own count). `tests/node_modules/pnpm` is the same version (asserted).
const PNPM = new URL('../node_modules/pnpm/', import.meta.url);
const NAMES = new Map([
  ...['dist/pnpm.mjs', 'dist/worker.js'].map(
    (name) => [readFileSync(new URL(name, PNPM), 'utf8').length, name.slice(5)] as const,
  ),
  ...(['big.mjs', 'wait-big.mjs'] as const).map((name) => [guests[name].length, name] as const),
]);

type Event = readonly ['get', string, boolean] | readonly ['put', string];

async function countStore(page: Page): Promise<() => Promise<Event[]>> {
  const owners: Worker[] = [];
  for (const worker of page.workers()) {
    const installed = await worker
      .evaluate(
        async ({ url }) => {
          // The owner realm's own module instance (Vite serves each source module at one URL).
          const { getKernelHandlers } = await import(/* @vite-ignore */ url);
          const table = (
            getKernelHandlers() as { handlers: Map<string, { handler: (p: unknown) => unknown }> }
          ).handlers;
          const events: unknown[][] = [];
          (globalThis as { __esmStore?: unknown[][] }).__esmStore = events;
          // A part of a record over one ring frame has its content's name, no length.
          const length = (key: unknown) => String(key).split('\n')[1] ?? 'part';
          const get = table.get('esmStore.get');
          const put = table.get('esmStore.put');
          if (get === undefined || put === undefined) return false;
          const read = get.handler;
          get.handler = (payload) => {
            const reply = read(payload);
            events.push([
              'get',
              length((payload as { key: unknown }).key),
              Boolean((reply as Uint8Array).length),
            ]);
            return reply;
          };
          const admit = put.handler;
          put.handler = (frame) => {
            events.push(['put', length((frame as { key: unknown } | null)?.key)]);
            return admit(frame);
          };
          return true;
        },
        { url: `/@fs${process.cwd()}/packages/kernel/src/ipc/kernel-dispatcher.ts` },
      )
      .catch(() => false);
    if (installed) owners.push(worker);
  }
  expect(owners.length).toBe(1);
  const [owner] = owners as [Worker];
  return () =>
    owner.evaluate(() => {
      const events = (globalThis as { __esmStore?: Event[] }).__esmStore ?? [];
      return events.splice(0) as Event[];
    });
}

interface StoreRow {
  hits: number;
  misses: number;
  puts: number;
}

/** Per module: gets answered with a plan, gets missed, puts. */
function tally(events: readonly Event[]) {
  const rows: Record<string, StoreRow> = {};
  for (const event of events) {
    const name =
      event[1] === 'part' ? 'part' : (NAMES.get(Number(event[1])) ?? `other(${event[1]})`);
    const row = rows[name] ?? { hits: 0, misses: 0, puts: 0 };
    rows[name] = row;
    if (event[0] === 'put') row.puts++;
    else if (event[2]) row.hits++;
    else row.misses++;
  }
  return rows;
}

test('the second pnpm command of a session runs pnpm.mjs from the store and prints the same', async ({
  page,
}) => {
  test.setTimeout(360_000);
  expect(JSON.parse(readFileSync(new URL('package.json', PNPM), 'utf8')).version).toBe('11.5.2');
  const dir = mkdtempSync(join(tmpdir(), 'pnpm-esm-store-'));
  const nodeDir = mkdtempSync(join(tmpdir(), 'esm-store-guests-'));
  for (const [name, text] of Object.entries(guests)) writeFileSync(join(nodeDir, name), text);
  const registry = await replay(dir);
  try {
    const upstream = registryUpstream({});
    const locks = collectLockTarballs(
      ['tests/registry-locks/bu-pnpm', 'tests/registry-locks/bu-pnpm-latest-11'],
      upstream,
    );
    await prefetchLockTarballs(locks, upstream, tarballCacheDir(process.env));
    for (const version of ['11.5.2', '11.29.1']) {
      const lock = locks.get(`/pnpm/-/pnpm-${version}.tgz`);
      const tarball = lock && readCached(tarballCacheDir(process.env), lock);
      if (!lock || !tarball) throw Error('Missing verified pnpm tarball');
      registry.entries.set(`GET ${lock.path}`, Buffer.from(tarball));
      if (version === '11.5.2') continue;
      for (const name of ['pnpm.mjs', 'worker.js']) {
        const args = ['-xzOf', '-', `package/dist/${name}`];
        const text = execFileSync('tar', args, { input: tarball, maxBuffer: 2 ** 26 });
        NAMES.set(text.toString().length, `${name}@${version}`);
      }
    }
    const external = await blockExternalRequests(page);
    await gotoHarness(page);
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
    const image = buildNpmImage();
    await page
      .context()
      .route('**/assets/npm.bin', (route) =>
        route.fulfill({ body: image, contentType: 'application/octet-stream' }),
      );
    await bootOwner(page, {
      workspaceId: 'pnpm-esm-store',
      template: 'hidden-empty',
      persistence: 'required',
      namespace: 'pnpm-esm-store',
      npmImageUrl: '/assets/npm.bin',
      registryOrigin: registry.origin,
      registryUrl: registry.registryUrl,
      // Counts inside the running owner, reached through its module's URL.
      workerAssets: await sourceWorkerAssets(page),
    });
    try {
      const take = await countStore(page);
      const terminal = await page.evaluateHandle(
        async ({ url, app }) => {
          const f = await import(/* @vite-ignore */ url);
          for (const [name, text] of Object.entries(app))
            await f.writeProjectText(`/scratch/app/${name}`, text);
          return f.currentProject().terminals.open();
        },
        { url: sealedWorkbenchFixtureUrl, app: { ...files, ...guests } },
      );
      const run = async (line: string) => {
        const result = await terminal.evaluate(async (t, line) => {
          const output = { stdout: '', stderr: '' };
          const detach = t.attach((s: string, stream: 'stdout' | 'stderr') => {
            output[stream] += s;
          });
          try {
            const command = t.run(line);
            const exit = await command.exited;
            await command.close();
            return { ...output, code: exit.code };
          } finally {
            detach();
          }
        }, line);
        expect(result.code, result.stderr + result.stdout).toBe(0);
        const store = tally(await take());
        return { stdout: result.stdout, stderr: result.stderr, store };
      };
      await run('cd app');
      // Whoever loads big.mjs first misses, everyone after hits.
      const node = Object.fromEntries(
        ['sync.cjs', 'async.cjs', 'big.mjs', 'exec.cjs', 'wait.mjs'].map((script) => [
          script,
          execFileSync(process.execPath, [script], { cwd: nodeDir, encoding: 'utf8' }),
        ]),
      );
      const guestRuns: [string, Awaited<ReturnType<typeof run>>][] = [];
      for (const script of [
        'async.cjs',
        'big.mjs',
        'big.mjs',
        'async.cjs',
        'sync.cjs',
        'exec.cjs',
        'wait.mjs',
        'wait.mjs',
      ])
        guestRuns.push([script, await run(`node ${script}`)]);
      expect(
        guestRuns.map(([script, { stdout, store }]) => [
          script,
          stdout.replaceAll('\r', ''),
          store,
        ]),
      ).toEqual([
        ['async.cjs', node['async.cjs'], { 'big.mjs': { hits: 0, misses: 1, puts: 1 } }],
        ['big.mjs', node['big.mjs'], { 'big.mjs': { hits: 1, misses: 0, puts: 0 } }],
        ['big.mjs', node['big.mjs'], { 'big.mjs': { hits: 1, misses: 0, puts: 0 } }],
        ['async.cjs', node['async.cjs'], { 'big.mjs': { hits: 1, misses: 0, puts: 0 } }],
        ['sync.cjs', node['sync.cjs'], { 'big.mjs': { hits: 1, misses: 0, puts: 0 } }],
        ['exec.cjs', node['exec.cjs'], { 'big.mjs': { hits: 1, misses: 0, puts: 0 } }],
        // The thread's parent blocks in Atomics.wait on it while it loads wait-big.mjs.
        ['wait.mjs', node['wait.mjs'], { 'wait-big.mjs': { hits: 0, misses: 1, puts: 1 } }],
        ['wait.mjs', node['wait.mjs'], { 'wait-big.mjs': { hits: 1, misses: 0, puts: 0 } }],
      ]);
      await run('node quiet.cjs');
      await run('npm install -g pnpm@11.5.2');
      const commands: [string, Awaited<ReturnType<typeof run>>][] = [];
      for (const line of [
        'pnpm --version',
        'pnpm --version',
        'pnpm add express',
        'pnpm add express',
        'rm -rf node_modules',
        'pnpm install --frozen-lockfile',
        'rm -rf node_modules',
        'pnpm install --frozen-lockfile',
      ])
        commands.push([line, await run(line)]);
      // latest-11: the plan of its pnpm.mjs is over one ring frame, two parts.
      await run('npm install -g pnpm@11.29.1');
      const large = [];
      for (let i = 0; i < 3; i++) large.push(await run('pnpm --version'));
      await terminal.dispose();
      // The PR's per-command table (ADR-0631 §Proof).
      console.log(JSON.stringify(commands.map(([line, { store }]) => [line, store])));
      console.log(JSON.stringify(large.map(({ store }) => store)));
      expect(large.map(({ stdout }) => stdout.trim())).toEqual(Array(3).fill('11.29.1'));
      const reused = {
        'pnpm.mjs@11.29.1': { hits: 1, misses: 0, puts: 0 },
        part: { hits: 2, misses: 0, puts: 0 },
      };
      expect(large.map(({ store }) => store)).toEqual([
        {
          'pnpm.mjs@11.29.1': { hits: 0, misses: 1, puts: 1 },
          part: { hits: 0, misses: 0, puts: 2 },
        },
        reused,
        reused,
      ]);

      const [first, second] = [commands[0]?.[1], commands[1]?.[1]];
      // The first process transforms pnpm.mjs and offers its plan; the second runs that plan.
      expect(first?.store['pnpm.mjs']).toEqual({ hits: 0, misses: 1, puts: 1 });
      expect(second?.store['pnpm.mjs']).toEqual({ hits: 1, misses: 0, puts: 0 });
      expect(second?.stdout).toMatch(/^11\.5\.2\r?\n$/);
      expect({ stdout: second?.stdout, stderr: second?.stderr }).toEqual({
        stdout: first?.stdout,
        stderr: first?.stderr,
      });
      // Every pnpm process after the first: pnpm.mjs from the store, never transformed again.
      for (const [line, { store }] of commands.slice(1))
        if (line.startsWith('pnpm '))
          expect(store['pnpm.mjs']).toEqual({ hits: 1, misses: 0, puts: 0 });
      // pnpm's worker_threads: the first command's miss (its
      // threads race: how many do is not the contract), every later command's all hit.
      const threads = commands.flatMap(([, { store }]) => store['worker.js'] ?? []);
      expect(threads.length).toBe(4);
      expect(threads[0]?.puts).toBeGreaterThan(0);
      for (const row of threads.slice(1)) {
        expect(row.hits).toBeGreaterThan(0);
        expect([row.misses, row.puts]).toEqual([0, 0]);
      }
      expect(
        commands.flatMap(([, { store }]) =>
          Object.keys(store).filter((n) => n !== 'pnpm.mjs' && n !== 'worker.js'),
        ),
      ).toEqual([]);
      expect(external).toEqual([]);
    } finally {
      await closeOwner(page);
    }
  } finally {
    registry.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(nodeDir, { recursive: true, force: true });
  }
});
