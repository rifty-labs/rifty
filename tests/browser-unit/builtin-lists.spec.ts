import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Page, expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

interface Lists {
  readonly builtins: readonly string[];
  /** Every name a program can read off its global, a Worker's prototypes included. */
  readonly globals: readonly string[];
  /** Those not its own: jest's environments and fake timers take own names only. */
  readonly inherited: readonly string[];
  /** Node's global inherits it from `Object.prototype`. */
  readonly plainConstructor: boolean;
  /** `node:buffer` keeps its own `atob` and `btoa`, the global's, whatever the program puts there. */
  readonly base64: readonly unknown[];
}
const names = `(() => {
  const globals = new Set();
  for (let o = globalThis; o && o !== Object.prototype; o = Object.getPrototypeOf(o))
    for (const key of Reflect.ownKeys(o)) if (key !== 'constructor') globals.add(String(key));
  return [...globals].sort();
})()`;
const print = `{
  const { builtinModules: builtins } = require('node:module');
  const kept = { atob, btoa };
  globalThis.atob = (text) => 'own ' + require('buffer').atob(text);
  globalThis.btoa = (text) => 'own ' + require('buffer').btoa(text);
  const base64 = [atob('dGV4dA=='), btoa('text')];
  Object.assign(globalThis, kept);
  base64.push(require('buffer').atob === atob, require('buffer').btoa === btoa);
  process.stdout.write(JSON.stringify({ builtins, globals: ${names}, inherited: ${names}.filter((name) => name in globalThis && !Object.hasOwn(globalThis, name)), plainConstructor: globalThis.constructor === Object, base64 }) + '\\n');
}`;
/** The usual call, `this` being the module, where the global stays the embedder's. */
const base64Calls = `(() => {
  const buffer = require('node:buffer');
  const { atob, btoa } = buffer;
  return JSON.stringify([buffer.atob('dGV4dA=='), buffer.btoa('text'), atob('dGV4dA=='), [atob, btoa].map(({ name, length }) => [name, length])]);
})()`;

// Declared (compat process.md, "Global names"): what a program has and Node's does not. The whole set
// is compared, so a name a later Chromium adds, or a new one of rifty's, is red here.
const EXTRA_GLOBALS = [
  'DOMMatrix',
  'PERSISTENT',
  'Symbol(rifty.realm.v1)',
  'TEMPORARY',
  'addEventListener',
  'dispatchEvent',
  'removeEventListener',
  'ª',
];
/** What importing rifty adds to a page or a Worker of the embedder's. */
const IMPORT_GLOBALS = ['Symbol(rifty.realm.v1)', 'ª'];
/** What Node has and a browser's Worker lacks: `runtime.eval` needs them there. */
const NODE_ONLY_GLOBALS = ['Buffer', 'clearImmediate', 'global', 'process', 'setImmediate'];
/** Of `runtime.eval`, the host's console. */
const CONSOLE_GLOBALS = ['__riftyImport', 'require'];
const TOOLCHAIN_GLOBALS = ['Symbol(rifty.runtime-js.sandbox-toolchain.v1)'];
const workspacePath = process.cwd().replaceAll('\\', '/');
/** Live Node's, of a file: `-e` and stdin put `require`, `module`, … on the global. */
let nodeGlobals: readonly string[];
let nodeBuiltins: readonly string[];
let nodeBase64: readonly unknown[];
let nodeCalls: string;
test.beforeAll(() => {
  const root = mkdtempSync(join(tmpdir(), 'rifty-global-names-'));
  writeFileSync(join(root, 'list.cjs'), print);
  const out = execFileSync(process.execPath, ['list.cjs'], { cwd: root }).toString();
  nodeCalls = execFileSync(process.execPath, ['-p', base64Calls]).toString().trim();
  rmSync(root, { recursive: true });
  ({ globals: nodeGlobals, builtins: nodeBuiltins, base64: nodeBase64 } = JSON.parse(out) as Lists);
});
/** Those listed with `node:`, the only name they have: a bare `sqlite` or `test` is a package's. */
const schemeOnly = (builtins: readonly string[]): readonly string[] =>
  builtins.filter((name) => name.startsWith('node:')).sort();
const expectGlobals = (
  { globals, inherited, plainConstructor, base64 }: Lists,
  extra: readonly string[],
  missing: readonly string[],
): void =>
  expect({
    extra: globals.filter((name) => !nodeGlobals.includes(name)),
    missing: nodeGlobals.filter((name) => !globals.includes(name)),
    inherited,
    plainConstructor,
    base64,
  }).toEqual({
    extra: [...EXTRA_GLOBALS, ...extra].sort(),
    missing,
    inherited: ['PERSISTENT', 'TEMPORARY'],
    plainConstructor: true,
    base64: nodeBase64,
  });

/** A realm of the embedder's: rifty takes no name off its global, and adds the declared ones only. */
const expectKept = (
  before: readonly string[],
  after: readonly string[],
  added: readonly string[],
): void =>
  expect({
    added: after.filter((name) => !before.includes(name)),
    gone: before.filter((name) => !after.includes(name)),
  }).toEqual({ added: [...added].sort(), gone: [] });

/** The global names of a Worker of this page before rifty. */
const plainWorker = (page: Page): Promise<string[]> =>
  page.evaluate(
    (names) =>
      new Promise<string[]>((resolve, reject) => {
        const url = URL.createObjectURL(
          new Blob([`postMessage(${names})`], { type: 'text/javascript' }),
        );
        const worker = new Worker(url, { type: 'module' });
        worker.onerror = () => reject(new Error('plain Worker did not start'));
        worker.onmessage = ({ data }) => {
          worker.terminate();
          URL.revokeObjectURL(url);
          resolve(data);
        };
      }),
    names,
  );

/**
 * Each realm a program runs in is its own worker with its own entry, so its own list of builtins:
 * a child is not missing a module its parent has.
 */
test('every Node realm of a project carries the same builtins, and the global names of Node', async ({
  page,
}) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'builtin-lists',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    await writeOwnerFile(page, '/scratch/list.cjs', print);
    await writeOwnerFile(
      page,
      '/scratch/realms.cjs',
      `${print}
const { execSync, fork, spawn } = require('node:child_process');
process.stdout.write(execSync('node list.cjs'));
const next = (start) => new Promise((done) => start().on('exit', done));
next(() => spawn('node', ['list.cjs'], { stdio: 'inherit' }))
  .then(() => next(() => fork('./list.cjs')))
  .then(() => next(() => new (require('node:worker_threads').Worker)('./list.cjs')));`,
    );
    const { exit, out } = await execLine(page, 'node realms.cjs');
    expect(exit, out).toBe(0);
    const lists = out
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Lists);
    expect(lists).toHaveLength(5);
    for (const list of lists) expect(list).toEqual(lists[0]);
    for (const name of ['child_process', 'worker_threads', 'vm', 'wasi', 'net', 'http', 'https'])
      expect(lists[0]?.builtins).toContain(name);
    // Declared absent (compat modules.md): `node:sea`.
    expect([...schemeOnly(lists[0]?.builtins ?? []), 'node:sea'].sort()).toEqual(
      schemeOnly(nodeBuiltins),
    );
    for (const list of lists) expectGlobals(list, [], ['Navigator']);
  } finally {
    await closeOwner(page);
  }
});

test("importing rifty's public entries leaves the page its global names", async ({ page }) => {
  await gotoHarness(page);
  const { before, after } = await page.evaluate(
    async ({ entries, names }) => {
      const read = new Function(`return ${names}`) as () => string[];
      const before = read();
      for (const entry of entries) await import(entry);
      return { before, after: read() };
    },
    {
      names,
      entries: [
        ...['git', 'io', 'kernel', 'net', 'npm-client', 'rifty', 'runtime-js', 'runtime-wasi'],
        ...['service-worker', 'shell', 'terminal', 'ts-language-service', 'vfs', 'workbench'],
      ].map((name) => `/@fs${workspacePath}/packages/${name}/src/index.ts`),
    },
  );
  expectKept(before, after, IMPORT_GLOBALS);
});

test("the embedder's Worker keeps its global names under runtime.eval", async ({ page }) => {
  await gotoHarness(page);
  const globals = await page.evaluate(
    async ({ root, names }) => {
      const { spawnRuntime } = await import(`/@fs${root}/packages/runtime-js/src/index.ts`);
      const runtime = spawnRuntime({
        workerUrl: `/@fs${root}/packages/runtime-js/src/worker-entry.ts`,
      });
      try {
        let out = '';
        runtime.on((event: { type: string; chunk: string }) => {
          if (event.type === 'stdout') out += event.chunk;
        });
        const result = await runtime.eval(
          `process.stdout.write(JSON.stringify(${names}) + '\\n'); undefined`,
        );
        if (!result.ok) throw new Error(JSON.stringify(result));
        return JSON.parse(out) as string[];
      } finally {
        runtime.dispose();
      }
    },
    { root: workspacePath, names },
  );
  expectKept(await plainWorker(page), globals, [
    ...IMPORT_GLOBALS,
    ...NODE_ONLY_GLOBALS,
    ...CONSOLE_GLOBALS,
  ]);
});

test("node:buffer's atob and btoa work in the embedder's page and Worker", async ({ page }) => {
  await gotoHarness(page);
  const calls = await page.evaluate(
    async ({ root, source }) => {
      const src = `/@fs${root}/packages/runtime-js/src`;
      const { createModuleLoader } = await import(`${src}/module-loader/index.ts`);
      const { spawnRuntime } = await import(`${src}/index.ts`);
      const { MemoryFsSync } = await import(`/@fs${root}/packages/vfs/src/internal/index.ts`);
      const fs = new MemoryFsSync();
      fs.loadFixture({ '/calls.cjs': `module.exports = ${source}` });
      const inPage = createModuleLoader(fs).require('/calls.cjs') as string;
      const runtime = spawnRuntime({ workerUrl: `${src}/worker-entry.ts` });
      try {
        let inWorker = '';
        runtime.on((event: { type: string; chunk: string }) => {
          if (event.type === 'stdout') inWorker += event.chunk;
        });
        const result = await runtime.eval(`process.stdout.write(${source}); undefined`);
        return { inPage, inWorker: result.ok ? inWorker.trim() : result.error.message };
      } finally {
        runtime.dispose();
      }
    },
    { root: workspacePath, source: base64Calls },
  );
  expect(calls).toEqual({ inPage: nodeCalls, inWorker: nodeCalls });
});

test("an AsyncLocalStorage keeps its store in the embedder's page and Worker", async ({ page }) => {
  await gotoHarness(page);
  const stores = await page.evaluate(
    async ({ root, source }) => {
      const src = `/@fs${root}/packages/runtime-js/src`;
      const { createModuleLoader } = await import(`${src}/module-loader/index.ts`);
      const { spawnRuntime } = await import(`${src}/index.ts`);
      const { MemoryFsSync } = await import(`/@fs${root}/packages/vfs/src/internal/index.ts`);
      const fs = new MemoryFsSync();
      fs.loadFixture({ '/store.cjs': `module.exports = ${source}` });
      const inPage = await (createModuleLoader(fs).require('/store.cjs') as Promise<string>);
      const runtime = spawnRuntime({ workerUrl: `${src}/worker-entry.ts` });
      try {
        const inWorker = new Promise((resolve) =>
          runtime.on((event: { type: string; chunk: string }) => {
            if (event.type === 'stdout') resolve(event.chunk.trim());
          }),
        );
        const result = await runtime.eval(
          `${source}.then((stores) => process.stdout.write(stores)); undefined`,
        );
        return { inPage, inWorker: result.ok ? await inWorker : result.error.message };
      } finally {
        runtime.dispose();
      }
    },
    {
      root: workspacePath,
      source: `(() => {
        const als = new (require('node:async_hooks').AsyncLocalStorage)();
        const seen = [];
        const see = () => seen.push(als.getStore());
        return als.run('kept', () => Promise.resolve().then(see)
          .then(() => new Promise((done) => queueMicrotask(() => { see(); done(); })))
          .then(() => seen.join()));
      })()`,
    },
  );
  expect(stores).toEqual({ inPage: 'kept,kept', inWorker: 'kept,kept' });
});

const noCoiRealms = `${print}
const { exec, fork, spawn } = require('node:child_process');
const next = (start) => new Promise((done) => start().on('exit', done));
exec('node list.cjs', (error, out) => {
  if (error) throw new Error(error.message + ' ' + error.stderr);
  process.stdout.write(out);
  next(() => spawn('node', ['list.cjs'], { stdio: 'inherit' })).then(() => next(() => fork('./list.cjs')));
});`;

/** The no-COI toolchain's realms: the program's, then exec, spawn, fork. */
async function noCoiLists(page: Page): Promise<{ coi: boolean; lists: Lists[] }> {
  return await page.evaluate(
    async ({ root, list, realms }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        await sandbox.fs.mkdir('/lists', { recursive: true });
        await sandbox.fs.writeFile('/lists/list.cjs', list);
        await sandbox.fs.writeFile('/lists/realms.cjs', realms);
        const done = await sandbox.project({ root: '/lists' }).run('node realms.cjs').completion;
        if (done.exitCode !== 0)
          throw new Error(`${done.status} ${done.exitCode} ${done.error?.message} ${done.stderr}`);
        const lists = done.stdout
          .trim()
          .split('\n')
          .map((line: string) => JSON.parse(line) as Lists);
        return { coi: crossOriginIsolated, lists };
      } finally {
        sandbox.dispose();
      }
    },
    { root: workspacePath, list: print, realms: noCoiRealms },
  );
}

/**
 * Its lists name the same groups in the same order, so a no-COI program sees the COI order
 * without `node:sqlite`, which no-COI does not carry. A program can read the order:
 * `module.builtinModules`.
 */
test('the no-COI toolchain carries the builtins of a COI project in the same order; its program and its children have the global names of Node', async ({
  page,
  context,
}) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'builtin-lists-order',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  let coiList: readonly string[];
  try {
    await writeOwnerFile(page, '/scratch/list.cjs', print);
    const { exit, out } = await execLine(page, 'node list.cjs');
    expect(exit, out).toBe(0);
    coiList = (JSON.parse(out.trim()) as Lists).builtins;
  } finally {
    await closeOwner(page);
  }
  expect(coiList).toContain('node:sqlite');
  const expected = coiList.filter((name) => name !== 'node:sqlite');

  const onCoiHost = await noCoiLists(page);
  expect(onCoiHost.coi).toBe(true);

  const headerless = await context.newPage();
  await headerless.route(/\/unit-harness\.html\?no-coi=1$/, async (route) => {
    const upstream = await route.fetch();
    const headers = Object.fromEntries(
      Object.entries(upstream.headers()).filter(
        ([name]) =>
          name !== 'cross-origin-opener-policy' && name !== 'cross-origin-embedder-policy',
      ),
    );
    await route.fulfill({ response: upstream, headers });
  });
  await headerless.goto('/unit-harness.html?no-coi=1');
  const onNoCoiHost = await noCoiLists(headerless);
  expect(onNoCoiHost.coi).toBe(false);

  for (const { lists } of [onCoiHost, onNoCoiHost]) {
    expect(lists).toHaveLength(4);
    for (const list of lists) {
      expect(list.builtins).toEqual(expected);
      expectGlobals(list, TOOLCHAIN_GLOBALS, ['Navigator']);
    }
  }
});
