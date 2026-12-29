import type { Worker } from '@playwright/test';
import { repoPath } from './fixtures/repo-path.ts';
import { expect, test } from './fixtures/test.ts';

/**
 * ADR-0621 on a no-COI worker entry composed without `@riftydev/net` (fixture: its child realm). The
 * child links what Vite 7.3.6 links from `node:http` and `node:https`, the builtin lists name them,
 * a function member reads as one function by every way in (Node's `name`; `net.Stream` is
 * `net.Socket`, as in Node), and each use (a call, `new`, a data member's read) throws
 * `NotImplementedError` naming the module, the member and the capability. The
 * owner, composed without net too (ADR-0622: realms agree), reads `http.STATUS_CODES` as its absence.
 * Then the frontend-build set (`no-coi-frontend-build-worker.ts`), composed without vm, WASI and
 * net in its owner and its child: both realms take `node:vm`, `node:wasi`, `node:http`, `node:net`,
 * `node:https` and throw by name on use; with `vmEngine: 'quickjs'` too, where nothing of the
 * engine is fetched and a program that only imports them runs. Without net: `startBin` refuses by
 * name before it claims anything; with the project command (`no-coi-frontend-build-command-worker.ts`), a command drains with no
 * port to wait for, a listen throws by name, a child starts with the host's registry configured
 * (ADR-0622). The set without zlib (`no-coi-frontend-build-no-zlib-worker.ts`): both realms take `node:zlib` and
 * throw by name on a call and on a constants read. And without the shell: both realms exec a file
 * as stock and Node, and refuse `sh` by every way in and sh's commands by name (ADR-0622 row 5).
 * Without Node's fetch: both realms read its globals in Node's shape, each use fails by name, a
 * program that only feature-tests them runs. Without readline: both realms import `node:readline`
 * and `node:readline/promises` by every way, each use throws by name, `FileHandle.readLines` too.
 * Without web streams, with zlib and without: both realms link `node:stream/web` and its globals as
 * one stand-in each, and every way to a web stream throws by name (ADR-0621 amendment 2026-12-26).
 * The global WebSocket: the base's, both realms of the set as stock's; to a loopback address it names net.
 */
const root = process.cwd().replaceAll('\\', '/');

const parent = `
const http = require('node:http');
try {
  console.log('owner', http.STATUS_CODES[200]);
} catch (error) {
  console.log('owner', error.name, error.message);
}
const child = require('node:child_process').fork('./child.mjs', [], { silent: true });
child.stdout.on('data', (chunk) => process.stdout.write(chunk));
child.stderr.on('data', (chunk) => process.stderr.write(chunk));
child.on('close', (code) => console.log('child-close', code));
`;
const child = `
import http, { STATUS_CODES, createServer, get } from 'node:http';
import { createServer as createServer$1, get as get$1 } from 'node:https';
import * as ns from 'node:http';
import { builtinModules, createRequire, isBuiltin } from 'node:module';
import { promisify } from 'node:util';
const require = createRequire(import.meta.url);
const net = await import('node:net');
console.log('linked', typeof http, http === require('http'), net.default === require('node:net'));
console.log('read', typeof createServer, createServer.name, get === http.get, ns.get === get,
  get === require('http').get, net.Stream === net.Socket, net.createConnection.name, typeof promisify(get));
console.log('listed', ['net', 'http', 'https'].every((id) => isBuiltin(id) && builtinModules.includes(id)));
for (const use of [
  () => createServer(),
  () => STATUS_CODES[200],
  () => get$1('https://example.invalid/'),
  () => new net.Socket(),
  () => new http.Agent(),
  () => http.Agent.defaultMaxSockets,
  () => require('node:http').globalAgent,
]) {
  try {
    use();
    console.log('no throw');
  } catch (error) {
    console.log(error.name, error.message);
  }
}
`;

const absent = (member: string) => {
  const module = member.slice(0, member.indexOf('.'));
  return `NotImplementedError Not implemented: ${member} (node:${module} is not in this sandbox: add the 'net' capability)`;
};

test('an uncomposed module imports, links by name and throws by name on use', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root, parent, child }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: { workerUrl: `/@fs${root}/tests/no-coi/fixtures/no-coi-without-net-worker.ts` },
      });
      try {
        await sandbox.fs.writeFile('/absent/parent.cjs', parent);
        await sandbox.fs.writeFile('/absent/child.mjs', child);
        const done = await sandbox.project({ root: '/absent' }).run('node parent.cjs').completion;
        return { coi: crossOriginIsolated, ...done };
      } finally {
        sandbox.dispose();
      }
    },
    { root, parent, child },
  );
  expect(result.coi).toBe(false);
  expect(result, JSON.stringify(result)).toMatchObject({
    status: 'exited',
    exitCode: 0,
    stderr: '',
  });
  expect(result.stdout.split('\n')).toEqual([
    `owner ${absent('http.STATUS_CODES')}`,
    'linked object true true',
    'read function createServer true true true true connect function',
    'listed true',
    absent('http.createServer'),
    absent('http.STATUS_CODES'),
    absent('https.get'),
    absent('net.Socket'),
    absent('http.Agent'),
    absent('http.Agent.defaultMaxSockets'),
    absent('http.globalAgent'),
    'child-close 0',
    '',
  ]);
});

/** Both realms of the set: the owner runs it with `runBin`, the child is its `fork`. */
const probe = `
import vm, { Script } from 'node:vm';
import * as wasi from 'node:wasi';
import http from 'node:http';
import net from 'node:net';
import https from 'node:https';
import tls from 'node:tls';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const realm = process.argv[2];
const lines = [\`linked \${typeof vm} \${vm === require('node:vm')} \${Script === require('vm').Script} \${wasi.WASI === require('node:wasi').WASI}\`];
for (const use of [
  () => vm.runInNewContext('1'),
  () => new vm.Script('1'),
  () => new (require('node:wasi').WASI)({ version: 'preview1' }),
  () => http.createServer(),
  () => net.connect(80),
  () => https.request('https://example.invalid/'),
  () => tls.connect(443, 'example.invalid'),
]) {
  try {
    use();
    lines.push('no throw');
  } catch (error) {
    lines.push(\`\${error.name} \${error.message}\`);
  }
}
// Node's gives a promise: the refusal is its rejection, never a throw at the call (goal I5).
try {
  const said = (error) => \`\${error.name} \${error.message}\`;
  lines.push(await vm.measureMemory().then(() => 'resolved', (error) => \`rejects \${said(error)}\`));
} catch (error) {
  lines.push(\`throws \${error.name} \${error.message}\`);
}
writeFileSync(\`/absent/\${realm}.txt\`, lines.join('\\n'));
`;
const owner = `
import('./probe.mjs').then(() => {
  const child = require('node:child_process').fork('./probe.mjs', ['child'], { silent: true });
  child.stderr.on('data', (chunk) => process.stderr.write(chunk));
  child.on('close', (code) => { process.exitCode = code; });
});
`;
/** What each realm of the set writes: exact text. */
const realmLines = [
  'linked object true true true',
  "NotImplementedError Not implemented: vm.runInNewContext (node:vm is not in this sandbox: add the 'vm' capability)",
  "NotImplementedError Not implemented: vm.Script (node:vm is not in this sandbox: add the 'vm' capability)",
  "NotImplementedError Not implemented: wasi.WASI (node:wasi is not in this sandbox: add the 'wasi' capability)",
  absent('http.createServer'),
  absent('net.connect'),
  absent('https.request'),
  // Base's module, net's route: it names net too.
  "NotImplementedError Not implemented: tls.connect (node:net is not in this sandbox: add the 'net' capability)",
  "rejects NotImplementedError Not implemented: vm.measureMemory (node:vm is not in this sandbox: add the 'vm' capability)",
];
const SET_WORKER = 'tests/no-coi/fixtures/no-coi-frontend-build-worker.ts';
const SET_NO_ZLIB_WORKER = 'tests/no-coi/fixtures/no-coi-frontend-build-no-zlib-worker.ts';
const SET_COMMAND_WORKER = 'tests/no-coi/fixtures/no-coi-frontend-build-command-worker.ts';
/** vm's code bar the two base files every realm keeps (ADR-0616), QuickJS, WASI's code. */
const VM_OR_WASI =
  /quickjs|\/builtins\/vm\/(?!(?:callsite-projection|engine-name)\.ts)|\/builtins\/(?:groups\/(?:vm|wasi)|wasi)\.ts|\/runtime-wasi\/src\//u;
/** The QuickJS engine's code and WASM (`no-coi-vm-engine-load.spec.ts`): what `quickjs` loads. */
const QUICKJS_ENGINE =
  /quickjs-engine\.ts|\/membrane\.ts|quickjs-emscripten|quickjs-wasmfile|\.wasm/u;
for (const vmEngine of [undefined, 'quickjs'] as const) {
  test(`the frontend-build set without vm, WASI and net: owner and child throw by name on use (vmEngine ${vmEngine ?? 'default'})`, async ({
    page,
    context,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', "chromium lane: the owner's requests read through CDP");
    test.setTimeout(120_000);
    // Every realm's requests: the page's SDK from sources holds vm's and WASI's code, not the engine.
    const asked: string[] = [];
    context.on('request', (request) => asked.push(request.url()));
    const workers: Worker[] = [];
    page.on('worker', (worker) => {
      if (worker.url().endsWith(SET_WORKER)) workers.push(worker);
    });
    await page.goto('/no-coi-harness.html');
    const sandbox = await page.evaluateHandle(
      async ({ root, worker, vmEngine }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        return createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: { workerUrl: `/@fs${root}/${worker}` },
          ...(vmEngine === undefined ? {} : { vmEngine }),
        });
      },
      { root, worker: SET_WORKER, vmEngine },
    );
    const run = async () => {
      const result = await sandbox.evaluate(
        async (sandbox, { probe, owner }) => {
          const text = (path: string) =>
            sandbox.fs
              .readFile(path)
              .then((bytes: Uint8Array) => new TextDecoder().decode(bytes), String);
          const files = {
            'probe.mjs': probe,
            'owner.cjs': owner,
            'plain.cjs':
              "for (const id of ['http', 'net', 'https']) require(`node:${id}`);\nrequire('node:fs').writeFileSync('/absent/plain.txt', 'plain');",
            // The linker's launcher shims: each runs its import() target.
            'node_modules/.bin/plain': "import('../../plain.cjs');\n",
            'node_modules/.bin/probe': "import('../../owner.cjs');\n",
          };
          for (const [path, source] of Object.entries(files))
            await sandbox.fs.writeFile(`/absent/${path}`, source);
          const runBin = (name: string, args: string[]) =>
            sandbox.toolchain.runBin({
              cwd: '/absent',
              binPath: `/absent/node_modules/.bin/${name}`,
              args,
            });
          // A program that only imports what is absent first, then one that uses it in both realms.
          const plain = await runBin('plain', []);
          const probed = await runBin('probe', ['owner']);
          return {
            coi: crossOriginIsolated,
            plain: { ...plain, wrote: await text('/absent/plain.txt') },
            probed,
            owner: (await text('/absent/owner.txt')).split('\n'),
            child: (await text('/absent/child.txt')).split('\n'),
          };
        },
        { probe, owner },
      );
      // The owner's buffer, before dispose ends the owner (as the frontend-build set spec reads it).
      const ownerRequests = await workers[0]?.evaluate(() => {
        const { WorkerGlobalScope } = Reflect.get(globalThis, Symbol.for('rifty.realm.v1'))
          .browserGlobals as typeof globalThis;
        const native = Object.getOwnPropertyDescriptor(WorkerGlobalScope.prototype, 'performance');
        const timeline = native?.get?.call(globalThis) as Performance;
        return timeline.getEntriesByType('resource').map((entry) => entry.name);
      });
      return { result, ownerRequests: ownerRequests ?? [] };
    };
    const { result, ownerRequests } = await run().finally(() =>
      sandbox.evaluate((sandbox) => sandbox.dispose()),
    );
    expect(result.coi).toBe(false);
    expect(result, JSON.stringify(result)).toMatchObject({
      plain: { exitCode: 0, wrote: 'plain' },
      probed: { exitCode: 0 },
    });
    expect(result.owner).toEqual(realmLines);
    expect(result.child).toEqual(realmLines);
    // A child ran; the owner's buffer holds its core, its set's program and child modules.
    expect(workers.length).toBeGreaterThan(1);
    expect(ownerRequests.some((url) => url.includes('/workers/no-coi-owner-core.ts'))).toBe(true);
    expect(
      ownerRequests.some((url) => url.includes('/fixtures/no-coi-frontend-build-child.ts')),
    ).toBe(true);
    expect(ownerRequests.filter((url) => VM_OR_WASI.test(repoPath(url)))).toEqual([]);
    expect(asked.filter((url) => QUICKJS_ENGINE.test(repoPath(url)))).toEqual([]);
  });
}

/** What only net would start: a resident server, a port a project command would wait on. */
const server = `
require('node:fs').writeFileSync('/absent/started.txt', 'started');
require('node:http').createServer((q, r) => r.end('up')).listen(5197);
`;
const NO_NET = `Not implemented: sandbox.toolchain.startBin (the network is not in this sandbox: add the 'net' capability)`;

test('the frontend-build set without net: startBin refuses before it claims; a command drains with no port; listen throws by name', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'chromium lane: the set fixture is read through CDP');
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root, worker, commandWorker, server }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      // What a realm prints outside a command: a registry it cannot route is no error.
      const stderr: string[] = [];
      // A registry with an origin: the page hands it to the owner and the owner to each child.
      const open = async (entry: string) => {
        const opened = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: {
            workerUrl: `/@fs${root}/${entry}`,
            registryUrl: '/npm-registry',
            registryOrigin: 'https://registry.npmjs.org',
          },
        });
        opened.runtime.on((event: { type: string; chunk?: string }) => {
          if (event.type === 'stderr') stderr.push(String(event.chunk));
        });
        return opened;
      };
      let sandbox = await open(worker);
      try {
        const text = (path: string) =>
          sandbox.fs.readFile(path).then(
            (bytes: Uint8Array) => new TextDecoder().decode(bytes),
            () => 'missing',
          );
        const files = {
          'server.cjs': server,
          'node_modules/.bin/serve': "import('../../server.cjs');\n",
          'warm.cjs': '',
          'node_modules/.bin/warm': "import('../../warm.cjs');\n",
          'plain.cjs': "require('node:fs').writeFileSync('/absent/plain.txt', 'plain');",
          'node_modules/.bin/plain': "import('../../plain.cjs');\n",
          'drain.cjs':
            "const child = require('node:child_process').fork('./child.cjs');\nchild.on('close', (code) => setTimeout(() => console.log('drained', code), 20));\n",
          'child.cjs': "console.log('child');\n",
        };
        for (const [path, source] of Object.entries(files))
          await sandbox.fs.writeFile(`/absent/${path}`, source);
        const serve = () =>
          sandbox.toolchain
            .startBin({
              cwd: '/absent',
              binPath: '/absent/node_modules/.bin/serve',
              args: [],
              port: 5173,
            })
            .then(
              () => 'started',
              (error: Error) => ({ name: error.name, message: error.message }),
            );
        // After the program: a refusal settles within its message, before the next one's turn.
        await sandbox.toolchain.runBin({
          cwd: '/absent',
          binPath: '/absent/node_modules/.bin/warm',
          args: [],
        });
        // Two in one tick: each refused by name, its own error; neither closes the Worker.
        const together = await Promise.all([serve(), serve()]);
        // Nothing started or written; nothing claimed: the realm takes an eval and a runBin next.
        const started = await text('/absent/started.txt');
        const evaluated = await sandbox.runtime.eval(
          "require('node:fs').writeFileSync('/absent/eval.txt', 'eval')",
        );
        const plain = await sandbox.toolchain.runBin({
          cwd: '/absent',
          binPath: '/absent/node_modules/.bin/plain',
          args: [],
        });
        const wrote = {
          eval: await text('/absent/eval.txt'),
          plain: await text('/absent/plain.txt'),
        };
        // The set composes no project command (row 5): its runs take the set with it.
        sandbox.dispose();
        sandbox = await open(commandWorker);
        for (const [path, source] of Object.entries(files))
          await sandbox.fs.writeFile(`/absent/${path}`, source);
        const project = sandbox.project({ root: '/absent' });
        const drained = await project.run('node drain.cjs').completion;
        const listened = await project.run('node server.cjs').completion;
        // A declared gap: the next command runs.
        const after = await project.run('node plain.cjs').completion;
        return {
          stderr,
          together,
          started,
          evaluated: { ok: evaluated.ok, wrote: wrote.eval },
          plain: { ...plain, wrote: wrote.plain },
          drained: {
            status: drained.status,
            exitCode: drained.exitCode,
            stdout: drained.stdout,
            stderr: drained.stderr,
          },
          listened: { status: listened.status, exitCode: listened.exitCode, error: listened.error },
          after: { status: after.status, exitCode: after.exitCode, stderr: after.stderr },
        };
      } finally {
        sandbox.dispose();
      }
    },
    { root, worker: SET_WORKER, commandWorker: SET_COMMAND_WORKER, server },
  );
  expect(result.together).toEqual([
    { name: 'NotImplementedError', message: NO_NET },
    { name: 'NotImplementedError', message: NO_NET },
  ]);
  expect(result, JSON.stringify(result)).toMatchObject({
    stderr: [],
    started: 'missing',
    evaluated: { ok: true, wrote: 'eval' },
    plain: { exitCode: 0, wrote: 'plain' },
    drained: { status: 'exited', exitCode: 0, stdout: 'child\ndrained 0\n', stderr: '' },
    listened: {
      status: 'failed',
      exitCode: null,
      error: {
        name: 'NotImplementedError',
        message: absent('http.createServer').slice('NotImplementedError '.length),
      },
    },
    after: { status: 'exited', exitCode: 0, stderr: '' },
  });
});

/** The set's service worker: the stock one less preview routing (`no-coi-frontend-build-sw.ts`). */
const SET_SW = '/no-coi-frontend-build-sw.js';
const NO_PREVIEW_ROUTING = `Not implemented: sandbox.toolchain.startBin (the service worker's preview routing is not in this sandbox: add the 'net' capability)`;
/** What a page opens beside the set's service worker: a resident it would start, a fork child, the refusals. */
const besideSetSw = async (
  page: import('@playwright/test').Page,
  worker: string,
): Promise<Record<string, unknown>> => {
  await page.goto('/no-coi-harness.html');
  return await page.evaluate(
    async ({ root, worker, server, sw }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: sw,
        storage: { persistence: 'ephemeral' },
        toolchain: { workerUrl: `/@fs${root}/${worker}` },
      });
      try {
        const text = (path: string) =>
          sandbox.fs.readFile(path).then(
            (bytes: Uint8Array) => new TextDecoder().decode(bytes),
            () => 'missing',
          );
        const files = {
          'server.cjs': server,
          'node_modules/.bin/serve': "import('../../server.cjs');\n",
          'fork.cjs':
            "const fs = require('node:fs');\nrequire('node:child_process').fork('./child.cjs').on('close', (code) => fs.writeFileSync('/absent/closed.txt', String(code)));\n",
          'node_modules/.bin/fork': "import('../../fork.cjs');\n",
          'child.cjs': "require('node:fs').writeFileSync('/absent/child.txt', 'child');\n",
        };
        for (const [path, source] of Object.entries(files))
          await sandbox.fs.writeFile(`/absent/${path}`, source);
        const failed = (error: Error) => `${error.name}: ${error.message}`;
        const fork = () =>
          sandbox.toolchain
            .runBin({ cwd: '/absent', binPath: '/absent/node_modules/.bin/fork', args: [] })
            .then((outcome: { exitCode: number }) => outcome.exitCode, failed);
        const serve = () =>
          sandbox.toolchain
            .startBin({
              cwd: '/absent',
              binPath: '/absent/node_modules/.bin/serve',
              args: [],
              port: 5197,
            })
            .then(
              () => 'started',
              (error: Error) => ({ name: error.name, message: error.message }),
            );
        // A child reaches the owner's files through the sync-fs bridge.
        const exitCode = await fork();
        const together = await Promise.all([serve(), serve()]);
        const started = await text('/absent/started.txt');
        // Nothing claimed: the realm takes an eval and a runBin next.
        const evaluated = await sandbox.runtime
          .eval('1')
          .then((outcome: { ok: boolean }) => outcome.ok, failed);
        const after = await fork();
        return {
          swError: sandbox.swError ?? null,
          hmr: sandbox.capabilityReport.features.find(
            (row: { feature: string }) => row.feature === 'toolchain.dev-hmr',
          ),
          together,
          started,
          evaluated,
          after,
          forked: {
            exitCode,
            child: await text('/absent/child.txt'),
            closed: await text('/absent/closed.txt'),
          },
        };
      } finally {
        sandbox.dispose();
      }
    },
    { root, worker, server, sw: SET_SW },
  );
};
const refusedBesideSetSw = {
  swError: null,
  hmr: {
    feature: 'toolchain.dev-hmr',
    status: 'throwing',
    error: { name: 'NotImplementedError', feature: 'sandbox.toolchain.startBin' },
  },
  together: [
    { name: 'NotImplementedError', message: NO_PREVIEW_ROUTING },
    { name: 'NotImplementedError', message: NO_PREVIEW_ROUTING },
  ],
  started: 'missing',
  evaluated: true,
  after: 0,
  forked: { exitCode: 0, child: 'child', closed: '0' },
};

test("a composition with net beside a service worker without preview routing: the page's startBin refuses naming the part and 'net', dev-hmr reports it; children run", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const result = await besideSetSw(
    page,
    'packages/workbench/src/workers/no-coi-toolchain-worker.ts',
  );
  expect(result, JSON.stringify(result)).toEqual(refusedBesideSetSw);
});

test("the frontend-build set beside its service worker: the page's check of the SW's parts comes before the owner's net check; children run", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const result = await besideSetSw(page, SET_WORKER);
  // Without net in the composition the row names it, as the refusal does (ADR-0622 2026-12-28 row 2).
  const hmr = {
    ...refusedBesideSetSw.hmr,
    error: { ...refusedBesideSetSw.hmr.error, capability: 'net' },
  };
  expect(result, JSON.stringify(result)).toEqual({ ...refusedBesideSetSw, hmr });
});

test("[fault: observable-order] a restart after a service worker without preview routing took the page: the relaunch refuses as startBin does, the preview's src kept", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root, server, sw }) => {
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
        await sandbox.fs.writeFile('/absent/server.cjs', server);
        await sandbox.fs.writeFile(
          '/absent/node_modules/.bin/serve',
          "import('../../server.cjs');\n",
        );
        const said = (error: Error) => ({ name: error.name, message: error.message });
        const started = await sandbox.toolchain
          .startBin({
            cwd: '/absent',
            binPath: '/absent/node_modules/.bin/serve',
            args: [],
            port: 5197,
          })
          .then(() => 'started', said);
        const container = navigator.serviceWorker;
        // #1909: hung here twice, and nothing told in which step.
        const step = async <T>(name: string, done: Promise<T>): Promise<T> => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const late = new Promise<never>((_, reject) => {
            timer = setTimeout(async () => {
              const { installing, waiting, active } = (await container.getRegistration()) ?? {};
              const workers = { installing, waiting, active, controller: container.controller };
              const states = Object.entries(workers).map(
                ([at, worker]) => `${at}: ${worker ? `${worker.scriptURL} ${worker.state}` : '-'}`,
              );
              reject(new Error(`${name} took over 30 s; ${states.join(', ')}`));
            }, 30_000);
          });
          return await Promise.race([done, late]).finally(() => clearTimeout(timer));
        };
        // The same scope's registration takes the other script: it skips waiting and claims the page.
        const taken = new Promise<void>((resolve) =>
          container.addEventListener('controllerchange', () => {
            if (container.controller?.scriptURL.endsWith(sw)) resolve();
          }),
        );
        await step('register()', container.register(sw));
        await step('the change of the controller', taken);
        const preview = { src: 'kept' };
        const restarted = await step(
          'restart()',
          sandbox.restart({ preview }).then(() => 'relaunched', said),
        );
        return {
          started,
          restarted,
          src: preview.src,
          hmr: sandbox.capabilityReport.features.find(
            (row: { feature: string }) => row.feature === 'toolchain.dev-hmr',
          ),
        };
      } finally {
        sandbox.dispose();
      }
    },
    { root, server, sw: SET_SW },
  );
  expect(result, JSON.stringify(result)).toEqual({
    started: 'started',
    restarted: { name: 'NotImplementedError', message: NO_PREVIEW_ROUTING },
    src: 'kept',
    hmr: refusedBesideSetSw.hmr,
  });
});

/** `node:zlib` in both realms of the set without zlib: as `probe` above, a file per realm. */
const zlibProbe = `
import zlib, { gzipSync, createGzip } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const realm = process.argv[2];
const lines = [\`linked \${typeof zlib} \${zlib === require('node:zlib')} \${typeof gzipSync} \${createGzip === require('zlib').createGzip}\`];
for (const use of [() => gzipSync('x'), () => createGzip(), () => zlib.constants]) {
  try {
    use();
    lines.push('no throw');
  } catch (error) {
    lines.push(\`\${error.name} \${error.message}\`);
  }
}
writeFileSync(\`/absent/\${realm}.txt\`, lines.join('\\n'));
`;
const zlibAbsent = (member: string) =>
  `NotImplementedError Not implemented: ${member} (node:zlib is not in this sandbox: add the 'zlib' capability)`;

test('the frontend-build set without zlib: owner and child throw by name on use', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root, probe, owner }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/tests/no-coi/fixtures/no-coi-frontend-build-no-zlib-worker.ts`,
        },
      });
      try {
        const text = (path: string) =>
          sandbox.fs
            .readFile(path)
            .then((bytes: Uint8Array) => new TextDecoder().decode(bytes), String);
        const files = {
          'probe.mjs': probe,
          'owner.cjs': owner,
          'node_modules/.bin/probe': "import('../../owner.cjs');\n",
        };
        for (const [path, source] of Object.entries(files))
          await sandbox.fs.writeFile(`/absent/${path}`, source);
        const probed = await sandbox.toolchain.runBin({
          cwd: '/absent',
          binPath: '/absent/node_modules/.bin/probe',
          args: ['owner'],
        });
        return {
          coi: crossOriginIsolated,
          probed,
          owner: (await text('/absent/owner.txt')).split('\n'),
          child: (await text('/absent/child.txt')).split('\n'),
        };
      } finally {
        sandbox.dispose();
      }
    },
    { root, probe: zlibProbe, owner },
  );
  expect(result.coi).toBe(false);
  expect(result, JSON.stringify(result)).toMatchObject({ probed: { exitCode: 0 } });
  const lines = [
    'linked object true function true',
    zlibAbsent('zlib.gzipSync'),
    zlibAbsent('zlib.createGzip'),
    zlibAbsent('zlib.constants'),
  ];
  expect(result.owner).toEqual(lines);
  expect(result.child).toEqual(lines);
});

/**
 * Node's fetch globals in both realms of the set, which leaves Node's fetch out (cut U1): each read
 * as Node's shape (`typeof`, `name`, `length`, `in`, own attributes), called, constructed and its
 * `prototype` read, one line each; `fetch` fails in its promise, as Node's never throws at the call;
 * then the ways in that are not the globals. As `probe` above, a file per realm.
 */
const fetchProbe = `
import { writeFileSync } from 'node:fs';
const realm = process.argv[2];
const said = (error) => \`\${error.name} \${error.message}\`;
// At the call: a throw, or the promise it returns and what that settles to.
const use = async (run) => {
  let made;
  try {
    made = run();
  } catch (error) {
    return said(error);
  }
  return made instanceof Promise ? made.then(() => 'resolved', (error) => \`rejects \${said(error)}\`) : 'no throw';
};
const lines = [];
// Named, not \`globalThis[name]\`: rifty's loader refuses a call of a computed global read (Function ceiling).
for (const [name, g] of Object.entries({ Request, Response, Headers, FormData, fetch })) {
  const d = Object.getOwnPropertyDescriptor(globalThis, name);
  lines.push(\`\${name} \${typeof g} \${g.name} \${g.length} \${name in globalThis} \${d?.value === g} \${d?.writable} \${d?.enumerable} \${d?.configurable}\`);
  lines.push(\`  call: \${await use(() => g('https://example.invalid/'))}\`);
  lines.push(\`  new: \${await use(() => new g('https://example.invalid/'))}\`);
  lines.push(\`  prototype: \${await use(() => g.prototype)}\`);
}
lines.push(\`Response.json: \${await use(() => Response.json({}))}\`);
lines.push(\`detect: \${typeof Response} \${globalThis.fetch?.name} \${'Headers' in globalThis}\`);
let fellBack;
lines.push(\`fetch().catch: \${await use(() => { fellBack = fetch('https://example.invalid/').catch((error) => \`fallback \${said(error)}\`); })}\`);
lines.push(\`  \${await fellBack}\`);
try {
  await fetch('https://example.invalid/');
  lines.push('try await fetch(): resolved');
} catch (error) {
  lines.push(\`try await fetch(): caught \${said(error)}\`);
}
// A fallback that never uses fetch runs, as on Node: the source's rejection is the call's.
for (const [api, call] of Object.entries({
  compileStreaming: (source) => WebAssembly.compileStreaming(source),
  instantiateStreaming: (source) => WebAssembly.instantiateStreaming(source, {}),
})) {
  let fallback;
  try {
    await call(fetch('/m.wasm'));
    fallback = 'no fallback';
  } catch (error) {
    fallback = \`fallback after \${said(error)}\`;
  }
  lines.push(\`try \${api}(fetch()): \${fallback}\`);
}
lines.push(\`instantiateStreaming: \${await use(() => WebAssembly.instantiateStreaming(new Uint8Array()))}\`);
writeFileSync(\`/absent/fetch-\${realm}.txt\`, lines.join('\\n'));
`;
const fetchOwner = `
import('./fetch.mjs').then(() => {
  const child = require('node:child_process').fork('./fetch.mjs', ['child'], { silent: true });
  child.stderr.on('data', (chunk) => process.stderr.write(chunk));
  child.on('close', (code) => { process.exitCode = code; });
});
`;
/** A promise of `fetch` nobody handles: the process ends by its unhandled rejection, loudly. */
const fetchDropped = "fetch('https://example.invalid/');\n";
const fetchDroppedChild = `
const child = require('node:child_process').fork('./dropped.mjs', [], { silent: true });
child.stderr.on('data', (chunk) => process.stderr.write(chunk));
child.on('close', (code) => { process.exitCode = code; });
`;
const noFetchWhy =
  "Not implemented: fetch (Node's fetch is not in this sandbox: add the 'fetch' capability)";
const noFetch = (feature: string) =>
  `NotImplementedError Not implemented: ${feature} (Node's fetch is not in this sandbox: add the 'fetch' capability)`;
/** Each realm's lines on the set: Node's `typeof`, `name`, `length`, attributes; every use by name. */
const fetchLines = [
  ...(
    [
      ['Request', 1, false],
      ['Response', 0, false],
      ['Headers', 0, false],
      ['FormData', 0, false],
      ['fetch', 1, true],
    ] as const
  ).flatMap(([name, length, isFetch]) => [
    // Node 24.16's attributes: its classes not enumerable, `fetch` enumerable.
    `${name} function ${name} ${length} true true true ${isFetch} true`,
    `  call: ${isFetch ? 'rejects ' : ''}${noFetch(name)}`,
    `  new: ${isFetch ? 'rejects ' : ''}${noFetch(name)}`,
    `  prototype: ${noFetch(`${name}.prototype`)}`,
  ]),
  `Response.json: ${noFetch('Response.json')}`,
  'detect: function fetch true',
  'fetch().catch: no throw',
  `  fallback ${noFetch('fetch')}`,
  `try await fetch(): caught ${noFetch('fetch')}`,
  `try compileStreaming(fetch()): fallback after ${noFetch('fetch')}`,
  `try instantiateStreaming(fetch()): fallback after ${noFetch('fetch')}`,
  // The ceiling stays the base's for a source that resolves (ADR-0541).
  'instantiateStreaming: rejects NotImplementedError Not implemented: WebAssembly.instantiateStreaming',
];
/** Node's fetch's sources (`no-coi-frontend-build-set.spec.ts`'s pattern). */
const FETCH_SOURCE = /^packages\/runtime-js\/src\/builtins\/(?:fetch\/|fetch-keepalive\.ts$)/u;

test("the frontend-build set without Node's fetch: owner and child see its globals in Node's shape and throw by name on use", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', "chromium lane: the owner's requests read through CDP");
  test.setTimeout(120_000);
  const workers: Worker[] = [];
  page.on('worker', (worker) => {
    if (worker.url().endsWith(SET_WORKER)) workers.push(worker);
  });
  await page.goto('/no-coi-harness.html');
  const sandbox = await page.evaluateHandle(
    async ({ root, worker }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      return createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: { workerUrl: `/@fs${root}/${worker}` },
      });
    },
    { root, worker: SET_WORKER },
  );
  const run = async () => {
    const result = await sandbox.evaluate(
      async (sandbox, { probe, owner, dropped, droppedChild }) => {
        const text = (path: string) =>
          sandbox.fs
            .readFile(path)
            .then((bytes: Uint8Array) => new TextDecoder().decode(bytes), String);
        const files = {
          'fetch.mjs': probe,
          'fetch-owner.cjs': owner,
          // Feature detection only: no use, so it runs.
          'detect.cjs':
            "require('node:fs').writeFileSync('/absent/detect.txt', `${typeof fetch} ${typeof Request}`);",
          'node_modules/.bin/fetch-probe': "import('../../fetch-owner.cjs');\n",
          'node_modules/.bin/detect': "import('../../detect.cjs');\n",
          'dropped.mjs': dropped,
          'dropped-child.cjs': droppedChild,
          'node_modules/.bin/dropped': "import('../../dropped.mjs');\n",
          'node_modules/.bin/dropped-child': "import('../../dropped-child.cjs');\n",
        };
        for (const [path, source] of Object.entries(files))
          await sandbox.fs.writeFile(`/absent/${path}`, source);
        const runBin = (name: string, args: string[]) =>
          sandbox.toolchain.runBin({
            cwd: '/absent',
            binPath: `/absent/node_modules/.bin/${name}`,
            args,
          });
        const detect = await runBin('detect', []);
        const probed = await runBin('fetch-probe', ['owner']);
        // A dropped promise of `fetch`. In the owner, a fatal error rejects `runBin` (ADR-0445); in
        // the child, its exit code and stderr, which the owner passes on.
        const droppedOwner = await runBin('dropped', []).then(
          ({ exitCode }: { exitCode: number }) => ({ exitCode }),
          (error: Error) => ({ rejected: `${error.name}: ${error.message}` }),
        );
        const stderr: string[] = [];
        sandbox.runtime.on((event: { type: string; chunk?: string }) => {
          if (event.type === 'stderr') stderr.push(String(event.chunk));
        });
        const { exitCode } = await runBin('dropped-child', []);
        const droppedFork = { exitCode, stderr: stderr.join('') };
        return {
          coi: crossOriginIsolated,
          detect: { ...detect, wrote: await text('/absent/detect.txt') },
          probed,
          dropped: { owner: droppedOwner, child: droppedFork },
          owner: (await text('/absent/fetch-owner.txt')).split('\n'),
          child: (await text('/absent/fetch-child.txt')).split('\n'),
        };
      },
      {
        probe: fetchProbe,
        owner: fetchOwner,
        dropped: fetchDropped,
        droppedChild: fetchDroppedChild,
      },
    );
    const ownerRequests = await workers[0]?.evaluate(() => {
      const { WorkerGlobalScope } = Reflect.get(globalThis, Symbol.for('rifty.realm.v1'))
        .browserGlobals as typeof globalThis;
      const native = Object.getOwnPropertyDescriptor(WorkerGlobalScope.prototype, 'performance');
      const timeline = native?.get?.call(globalThis) as Performance;
      return timeline.getEntriesByType('resource').map((entry) => entry.name);
    });
    return { result, ownerRequests: ownerRequests ?? [] };
  };
  const { result, ownerRequests } = await run().finally(() =>
    sandbox.evaluate((sandbox) => sandbox.dispose()),
  );
  expect(result.coi).toBe(false);
  expect(result, JSON.stringify(result)).toMatchObject({
    detect: { exitCode: 0, wrote: 'function function' },
    probed: { exitCode: 0 },
  });
  expect(result.owner).toEqual(fetchLines);
  expect(result.child).toEqual(fetchLines);
  // A dropped promise of `fetch` ends the program loudly, named: as any fatal error there.
  expect(result.dropped.owner).toEqual({ rejected: `NotImplementedError: ${noFetchWhy}` });
  expect(result.dropped.child.exitCode, JSON.stringify(result.dropped)).toBe(1);
  expect(result.dropped.child.stderr).toContain(noFetchWhy);
  expect(workers.length).toBeGreaterThan(1);
  expect(ownerRequests.filter((url) => FETCH_SOURCE.test(repoPath(url)))).toEqual([]);
});

/**
 * Every way into the shell from a program, and exec of a file, one line each: `throw` (at the
 * call), `error <code>` (the child's `error`), `exit <code> <stdout>`. Both realms of the set, as
 * `probe` above. PATH holds the project's `.bin`, as a script runner's does.
 */
const shellProbe = `
import cp from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { promisify } from 'node:util';
const realm = process.argv[2];
const cwd = process.cwd();
const env = { ...process.env, PATH: \`\${cwd}/node_modules/.bin:\${process.env.PATH ?? '/usr/bin:/bin'}\` };
const opts = { cwd, env };
const started = (start) =>
  new Promise((resolve) => {
    let out = '';
    try {
      const child = start();
      child.stdout?.on('data', (chunk) => (out += chunk));
      child.on('error', (error) => resolve(\`error \${error.code}\`));
      child.on('close', (code) => resolve(\`exit \${code} \${out.trim()}\`));
    } catch (error) {
      resolve(\`throw \${error.name} \${error.message}\`);
    }
  });
const sync = (run) => {
  try {
    const result = run();
    return result.error ? \`error \${result.error.code}\` : \`exit \${result.status}\`;
  } catch (error) {
    return \`throw \${error.name} \${error.message}\`;
  }
};
const ways = {
  exec: () => cp.exec('echo hi', opts),
  'execFile sh': () => cp.execFile('sh', ['-c', 'echo hi'], opts),
  'spawn sh -c': () => cp.spawn('sh', ['-c', 'echo hi'], opts),
  'spawn /bin/sh': () => cp.spawn('/bin/sh', ['-c', 'echo hi'], opts),
  'spawn /usr/bin/sh': () => cp.spawn('/usr/bin/sh', ['-c', 'echo hi'], opts),
  'spawn shell: true': () => cp.spawn('echo', ['hi'], { ...opts, shell: true }),
  'spawn ls': () => cp.spawn('ls', ['-d', '.'], opts),
  'spawn npm': () => cp.spawn('npm', ['--version'], opts),
  'spawn npx': () => cp.spawn('npx', ['--version'], opts),
  '#!/bin/sh file': () => cp.spawn('./sh-file', [], opts),
  '#!/usr/bin/env sh file': () => cp.spawn('./env-sh', [], opts),
  'file without #!': () => cp.spawn('./plain-sh', [], opts),
  'sh shim on PATH': () => cp.spawn('shim', [], opts),
  'exec target': () => cp.spawn('./exec-target', [], opts),
  '#!/usr/bin/env node file': () => cp.spawn('./hello', [], opts),
  'its PATH name': () => cp.spawn('hello-bin', [], opts),
  node: () => cp.spawn('node', ['./hello'], opts),
  'missing name': () => cp.spawn('nothing-here', [], opts),
  directory: () => cp.spawn('./dir', [], opts),
};
const lines = [];
for (const [way, start] of Object.entries(ways)) lines.push(\`\${way}: \${await started(start)}\`);
lines.push(\`execSync: \${sync(() => ({ status: (cp.execSync('echo hi', opts), 0) }))}\`);
lines.push(\`spawnSync sh: \${sync(() => cp.spawnSync('sh', ['-c', 'echo hi'], opts))}\`);
lines.push(\`execFileSync sh: \${sync(() => ({ status: (cp.execFileSync('sh', ['-c', 'echo hi'], opts), 0) }))}\`);
lines.push(\`spawnSync node file: \${sync(() => cp.spawnSync('./hello', [], opts))}\`);
// Node's promisified forms give a promise: the refusal is its rejection (goal I5); \`child\`, which
// Node's forms always set, throws it on read.
for (const [way, run] of Object.entries({
  'promisify(execFile) sh': () => promisify(cp.execFile)('sh', ['-c', 'echo hi'], opts),
  'promisify(exec)': () => promisify(cp.exec)('echo hi', opts),
})) {
  let made;
  try {
    made = run();
  } catch (error) {
    lines.push(\`\${way}: throw \${error.name} \${error.message}\`);
    continue;
  }
  let child;
  try {
    child = typeof made.child;
  } catch (error) {
    child = \`throw \${error.name}\`;
  }
  const settled = await made.then(() => 'resolves', (error) => \`rejects \${error.name} \${error.message}\`);
  lines.push(\`\${way}: \${settled}; child \${child}\`);
}
writeFileSync(\`\${cwd}/shell-\${realm}.txt\`, lines.join('\\n'));
`;
const shellOwner = `
import('./shell.mjs').then(() => {
  const child = require('node:child_process').fork('./shell.mjs', ['child'], { silent: true });
  child.stderr.on('data', (chunk) => process.stderr.write(chunk));
  child.on('close', (code) => { process.exitCode = code; });
});
`;
/** What the probe's exec targets are: npm's own shapes (a cmd-shim sh shim, as pnpm writes on Linux). */
const shellFiles = {
  'shell.mjs': shellProbe,
  'shell-owner.cjs': shellOwner,
  'node_modules/.bin/shell-probe': "import('../../shell-owner.cjs');\n",
  hello: "#!/usr/bin/env node\nconsole.log('hi');\n",
  'node_modules/.bin/hello-bin': "#!/usr/bin/env node\nconsole.log('hi');\n",
  'sh-file': '#!/bin/sh\necho hi\n',
  'env-sh': '#!/usr/bin/env sh\necho hi\n',
  'plain-sh': 'echo hi\n',
  'node_modules/.bin/shim':
    '#!/bin/sh\nbasedir=$(dirname "$(echo "$0" | sed -e \'s,\\\\,/,g\')")\nexec node "$basedir/../../hello" "$@"\n',
  'exec-target': '#!/bin/sh\nexec ./hello\n',
  'dir/a': '',
};
const ABSENT = "the shell is not in this sandbox: add the 'shell' capability";
/** sh by any way in; that stock's own refusals (some invocations, a sh file off a COI Worker) stay, said too. */
const noSh = `throw NotImplementedError Not implemented: sh (${ABSENT} (with it, sh answers as in the stock sandbox, which refuses some sh invocations))`;
/** A command of sh: it runs with the shell. */
const noCommand = (name: string) =>
  `throw NotImplementedError Not implemented: child_process.spawn.shell-command ('${name}' is a command of rifty's sh, and ${ABSENT})`;
/** Each realm's lines on the set; the exec of a file as Node 24.16.0 gives it (probe run on Linux). */
const shellLines = [
  `exec: ${noSh}`,
  `execFile sh: ${noSh}`,
  `spawn sh -c: ${noSh}`,
  `spawn /bin/sh: ${noSh}`,
  `spawn /usr/bin/sh: ${noSh}`,
  `spawn shell: true: ${noSh}`,
  `spawn ls: ${noCommand('ls')}`,
  'spawn npm: error ENOENT',
  `spawn npx: ${noCommand('npx')}`,
  `#!/bin/sh file: ${noSh}`,
  `#!/usr/bin/env sh file: ${noSh}`,
  `file without #!: ${noSh}`,
  `sh shim on PATH: ${noSh}`,
  `exec target: ${noSh}`,
  '#!/usr/bin/env node file: exit 0 hi',
  'its PATH name: exit 0 hi',
  'node: exit 0 hi',
  'missing name: error ENOENT',
  'directory: error EACCES',
  // The sync forms look the command up first: sh is refused there, before stock's own sync refusal,
  // which the shell would not lift (ADR-0622 row 5); a file as on stock.
  `execSync: ${noSh}`,
  `spawnSync sh: ${noSh}`,
  `execFileSync sh: ${noSh}`,
  'spawnSync node file: throw NotImplementedError Not implemented: child_process.spawnSync (a program blocks on its child in a cross-origin isolated kernel Worker only; use the async form)',
  `promisify(execFile) sh: rejects ${noSh.slice('throw '.length)}; child throw NotImplementedError`,
  `promisify(exec): rejects ${noSh.slice('throw '.length)}; child throw NotImplementedError`,
];
/** The shell's sources bar exec lookup (`no-coi-frontend-build-set.spec.ts`'s pattern). */
const SHELL_SOURCE =
  /^packages\/shell\/src\/(?!(?:exec-commands(?:-part)?|executable-file|program-dirs|command-names)\.ts$)|\/no-coi-project-(?:command|shell)\.ts$/u;

test('the frontend-build set without the shell: owner and child exec a file as stock, refuse sh and its commands by name', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', "chromium lane: the owner's requests read through CDP");
  test.setTimeout(120_000);
  const workers: Worker[] = [];
  page.on('worker', (worker) => {
    if (worker.url().endsWith(SET_WORKER)) workers.push(worker);
  });
  await page.goto('/no-coi-harness.html');
  const sandbox = await page.evaluateHandle(
    async ({ root, worker }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      return createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: { workerUrl: `/@fs${root}/${worker}` },
      });
    },
    { root, worker: SET_WORKER },
  );
  const run = async () => {
    const result = await sandbox.evaluate(
      async (sandbox, { files }) => {
        const text = (path: string) =>
          sandbox.fs
            .readFile(path)
            .then((bytes: Uint8Array) => new TextDecoder().decode(bytes), String);
        for (const [path, source] of Object.entries(files))
          await sandbox.fs.writeFile(`/absent/${path}`, source);
        const probed = await sandbox.toolchain.runBin({
          cwd: '/absent',
          binPath: '/absent/node_modules/.bin/shell-probe',
          args: ['owner'],
        });
        const command = await sandbox.project({ root: '/absent' }).run('node shell.mjs').completion;
        return {
          coi: crossOriginIsolated,
          probed,
          command: { status: command.status, error: command.error?.message },
          owner: (await text('/absent/shell-owner.txt')).split('\n'),
          child: (await text('/absent/shell-child.txt')).split('\n'),
        };
      },
      { files: shellFiles },
    );
    const ownerRequests = await workers[0]?.evaluate(() => {
      const { WorkerGlobalScope } = Reflect.get(globalThis, Symbol.for('rifty.realm.v1'))
        .browserGlobals as typeof globalThis;
      const native = Object.getOwnPropertyDescriptor(WorkerGlobalScope.prototype, 'performance');
      const timeline = native?.get?.call(globalThis) as Performance;
      return timeline.getEntriesByType('resource').map((entry) => entry.name);
    });
    return { result, ownerRequests: ownerRequests ?? [] };
  };
  const { result, ownerRequests } = await run().finally(() =>
    sandbox.evaluate((sandbox) => sandbox.dispose()),
  );
  expect(result.coi).toBe(false);
  expect(result, JSON.stringify(result)).toMatchObject({ probed: { exitCode: 0 } });
  expect(result.owner).toEqual(shellLines);
  expect(result.child).toEqual(shellLines);
  // No project command either: `project.run` refuses naming the shell (ADR-0622).
  expect(result.command).toEqual({
    status: 'failed',
    error:
      "Not implemented: sandbox.project.run (the shell is not in this sandbox: add the 'shell' capability)",
  });
  expect(workers.length).toBeGreaterThan(1);
  expect(ownerRequests.some((url) => url.includes('/packages/shell/src/exec-commands.ts'))).toBe(
    true,
  );
  expect(ownerRequests.filter((url) => SHELL_SOURCE.test(repoPath(url)))).toEqual([]);
});

/**
 * `node:readline` and `node:readline/promises` in both realms of the set, which leaves readline out
 * (cut U3): every way in links Node's names, a function reads in Node's shape, each use throws by
 * name, and base's `FileHandle.readLines` (readline's route) refuses naming the capability. As
 * `probe` above, a file per realm.
 */
const readlineProbe = `
import readline, { createInterface, clearLine, cursorTo } from 'node:readline';
import * as promises from 'node:readline/promises';
import { promises as fsp, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const realm = process.argv[2];
const said = (error) => \`\${error.name} \${error.message}\`;
const dynamic = await import('node:readline');
const lines = [
  \`linked \${typeof readline} \${readline === require('node:readline')} \${dynamic.default === readline} \${createInterface === require('readline').createInterface} \${promises.createInterface === require('node:readline/promises').createInterface}\`,
  \`shape \${[clearLine, cursorTo, promises.createInterface].map((f) => \`\${typeof f} \${f.name} \${f.length}\`).join(', ')}\`,
];
for (const [way, use] of Object.entries({
  createInterface: () => createInterface({ input: process.stdin }),
  'readline.createInterface': () => readline.createInterface({ input: process.stdin }),
  'new Interface': () => new readline.Interface(process.stdin),
  'promises.createInterface': () => promises.createInterface({ input: process.stdin }),
  clearLine: () => clearLine(process.stdout, 0),
  cursorTo: () => cursorTo(process.stdout, 0, 0),
  'readline.promises': () => readline.promises,
})) {
  try {
    use();
    lines.push(\`\${way}: no throw\`);
  } catch (error) {
    lines.push(\`\${way}: \${said(error)}\`);
  }
}
const handle = await fsp.open('/absent/readline.mjs');
try {
  handle.readLines();
  lines.push('readLines: no throw');
} catch (error) {
  lines.push(\`readLines: \${said(error)}\`);
}
// The handle stays usable: open, read from 0.
lines.push(\`handle \${handle.fd >= 0} \${(await handle.read(Buffer.alloc(6), 0, 6, null)).bytesRead}\`);
await handle.close();
writeFileSync(\`/absent/readline-\${realm}.txt\`, lines.join('\\n'));
`;
const readlineOwner = `
import('./readline.mjs').then(() => {
  const child = require('node:child_process').fork('./readline.mjs', ['child'], { silent: true });
  child.stderr.on('data', (chunk) => process.stderr.write(chunk));
  child.on('close', (code) => { process.exitCode = code; });
});
`;
const noReadline = (member: string) => {
  const module = member.startsWith('readline/promises.') ? 'readline/promises' : 'readline';
  return `NotImplementedError Not implemented: ${member} (node:${module} is not in this sandbox: add the 'readline' capability)`;
};
/** Each realm's lines on the set; the shapes as Node 24.16.0's. */
const readlineLines = [
  'linked object true true true true',
  'shape function clearLine 3, function cursorTo 4, function createInterface 4',
  `createInterface: ${noReadline('readline.createInterface')}`,
  `readline.createInterface: ${noReadline('readline.createInterface')}`,
  `new Interface: ${noReadline('readline.Interface')}`,
  `promises.createInterface: ${noReadline('readline/promises.createInterface')}`,
  `clearLine: ${noReadline('readline.clearLine')}`,
  `cursorTo: ${noReadline('readline.cursorTo')}`,
  `readline.promises: ${noReadline('readline.promises')}`,
  `readLines: ${noReadline('FileHandle.readLines')}`,
  'handle true 6',
];
/** Node's readline (`no-coi-frontend-build-set.spec.ts`'s pattern). */
const READLINE_SOURCE =
  /^packages\/runtime-js\/src\/builtins\/(?:readline(?:\.ts$|\/)|groups\/readline\.ts$)/u;

test('the frontend-build set without readline: owner and child import it by every way, throw by name on use, refuse FileHandle.readLines by name', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', "chromium lane: the owner's requests read through CDP");
  test.setTimeout(120_000);
  const workers: Worker[] = [];
  page.on('worker', (worker) => {
    if (worker.url().endsWith(SET_WORKER)) workers.push(worker);
  });
  await page.goto('/no-coi-harness.html');
  const sandbox = await page.evaluateHandle(
    async ({ root, worker }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      return createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: { workerUrl: `/@fs${root}/${worker}` },
      });
    },
    { root, worker: SET_WORKER },
  );
  const run = async () => {
    const result = await sandbox.evaluate(
      async (sandbox, { probe, owner }) => {
        const text = (path: string) =>
          sandbox.fs
            .readFile(path)
            .then((bytes: Uint8Array) => new TextDecoder().decode(bytes), String);
        const files = {
          'readline.mjs': probe,
          'readline-owner.cjs': owner,
          // Imports only, as Vite's load: no use, so it runs.
          'plain.mjs':
            "import readline, { createInterface } from 'node:readline';\nimport * as promises from 'node:readline/promises';\nimport { writeFileSync } from 'node:fs';\nwriteFileSync('/absent/plain.txt', `${typeof readline} ${typeof createInterface} ${typeof promises.Interface}`);\n",
          'node_modules/.bin/readline-probe': "import('../../readline-owner.cjs');\n",
          'node_modules/.bin/plain': "import('../../plain.mjs');\n",
        };
        for (const [path, source] of Object.entries(files))
          await sandbox.fs.writeFile(`/absent/${path}`, source);
        const runBin = (name: string, args: string[]) =>
          sandbox.toolchain.runBin({
            cwd: '/absent',
            binPath: `/absent/node_modules/.bin/${name}`,
            args,
          });
        const plain = await runBin('plain', []);
        const probed = await runBin('readline-probe', ['owner']);
        return {
          coi: crossOriginIsolated,
          plain: { ...plain, wrote: await text('/absent/plain.txt') },
          probed,
          owner: (await text('/absent/readline-owner.txt')).split('\n'),
          child: (await text('/absent/readline-child.txt')).split('\n'),
        };
      },
      { probe: readlineProbe, owner: readlineOwner },
    );
    const ownerRequests = await workers[0]?.evaluate(() => {
      const { WorkerGlobalScope } = Reflect.get(globalThis, Symbol.for('rifty.realm.v1'))
        .browserGlobals as typeof globalThis;
      const native = Object.getOwnPropertyDescriptor(WorkerGlobalScope.prototype, 'performance');
      const timeline = native?.get?.call(globalThis) as Performance;
      return timeline.getEntriesByType('resource').map((entry) => entry.name);
    });
    return { result, ownerRequests: ownerRequests ?? [] };
  };
  const { result, ownerRequests } = await run().finally(() =>
    sandbox.evaluate((sandbox) => sandbox.dispose()),
  );
  expect(result.coi).toBe(false);
  expect(result, JSON.stringify(result)).toMatchObject({
    plain: { exitCode: 0, wrote: 'object function function' },
    probed: { exitCode: 0 },
  });
  expect(result.owner).toEqual(readlineLines);
  expect(result.child).toEqual(readlineLines);
  expect(workers.length).toBeGreaterThan(1);
  expect(ownerRequests.filter((url) => READLINE_SOURCE.test(repoPath(url)))).toEqual([]);
});

/**
 * Every way to a web stream in a realm of the set, which leaves web streams out: `node:stream/web`
 * and its globals (one stand-in each), the stream core's `toWeb`/`fromWeb`, Blob's `stream`, a
 * clone or transfer, stdio, compression; each throws by name. What needs no web stream works as
 * Node's (consumers, pipeline, a Blob's text). As `probe` above, a file per realm.
 */
const webStreamsProbe = `
import web, { ReadableStream as Imported } from 'node:stream/web';
import * as namespace from 'node:stream/web';
import { Readable, Writable, Duplex, Transform, PassThrough } from 'node:stream';
import { text } from 'node:stream/consumers';
import { pipeline } from 'node:stream/promises';
import { promises as fsp, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const realm = process.argv[2];
const said = (error) => \`\${error.name} \${error.message}\`;
const dynamic = await import('node:stream/web');
const names = Object.keys(require('node:stream/web'));
const statics = [Readable.toWeb, Readable.fromWeb, Writable.toWeb, Writable.fromWeb, Duplex.toWeb, Duplex.fromWeb];
const lines = [
  \`linked \${names.length} \${web === require('node:stream/web')} \${dynamic.default === web} \${Imported === require('stream/web').ReadableStream} \${namespace.ReadableStream === Imported}\`,
  \`globals \${names.every((name) => globalThis[name] === web[name])}\`,
  \`shape \${[web.ReadableStream, web.WritableStreamDefaultWriter, web.CompressionStream].map((f) => \`\${typeof f} \${f.name} \${f.length}\`).join(', ')}\`,
  \`statics \${statics.map((f) => \`\${typeof f} '\${f.name}' \${f.length}\`).join(', ')} \${Transform.toWeb === Duplex.toWeb} \${PassThrough.fromWeb === Duplex.fromWeb}\`,
  \`blob \${typeof Blob.prototype.stream} \${Blob.prototype.stream.name} \${Blob.prototype.stream.length} \${Object.hasOwn(File.prototype, 'stream')}\`,
  \`instanceof \${({}) instanceof ReadableStream} \${({}) instanceof web.WritableStream}\`,
];
const { port1 } = new MessageChannel();
for (const [way, use] of Object.entries({
  'new ReadableStream': () => new ReadableStream(),
  'ReadableStream()': () => ReadableStream(),
  'ReadableStream.from': () => ReadableStream.from(['a']),
  'ReadableStream.prototype': () => ReadableStream.prototype,
  'class extends': () => class extends ReadableStream {},
  'new web.WritableStream': () => new web.WritableStream(),
  'new TransformStream': () => new TransformStream(),
  'new TextEncoderStream': () => new TextEncoderStream(),
  'new TextDecoderStream': () => new TextDecoderStream(),
  'new CompressionStream': () => new CompressionStream('gzip'),
  'new DecompressionStream': () => new DecompressionStream('gzip'),
  'new ByteLengthQueuingStrategy': () => new ByteLengthQueuingStrategy({ highWaterMark: 1 }),
  'Readable.toWeb': () => Readable.toWeb(Readable.from(['a'])),
  'Readable.fromWeb': () => Readable.fromWeb({}),
  'Writable.toWeb': () => Writable.toWeb(new Writable()),
  'Writable.fromWeb': () => Writable.fromWeb({}),
  'Duplex.toWeb': () => Duplex.toWeb(new PassThrough()),
  'Duplex.fromWeb': () => Duplex.fromWeb({}),
  'stdin toWeb': () => Readable.toWeb(process.stdin),
  'Blob.stream': () => new Blob(['x']).stream(),
  'File.stream': () => new File(['x'], 'x').stream(),
  'Response.body': () => new Response('x').body,
  'structuredClone': () => structuredClone(ReadableStream),
  'transfer': () => structuredClone(undefined, { transfer: [ReadableStream] }),
  'postMessage': () => port1.postMessage(undefined, [ReadableStream]),
})) {
  try {
    use();
    lines.push(\`\${way}: no throw\`);
  } catch (error) {
    lines.push(\`\${way}: \${said(error)}\`);
  }
}
port1.close();
const handle = await fsp.open('/absent/web-streams.mjs');
try {
  handle.readableWebStream();
  lines.push('readableWebStream: no throw');
} catch (error) {
  lines.push(\`readableWebStream: \${said(error)}\`);
}
await handle.close();
const written = [];
await pipeline(Readable.from(['c', 'd']), new Writable({ write(chunk, _, done) { written.push(String(chunk)); done(); } }));
lines.push(\`works \${await text(Readable.from(['a', 'b']))} \${written.join('')} \${await new Blob(['x']).text()}\`);
writeFileSync(\`/absent/web-streams-\${realm}.txt\`, lines.join('\\n'));
// A browser global whose class derives from the browser's stream class: listed, not asserted (outside I5:
// the browser's surface, not Node's; goal.md Decisions, user 2026-12-26).
const derived = Object.getOwnPropertyNames(globalThis).filter((name) => {
  try {
    const own = globalThis[name];
    for (let up = typeof own === 'function' ? Object.getPrototypeOf(own) : null; up && up !== Function.prototype; up = Object.getPrototypeOf(up))
      if (names.includes(up.name) && up !== globalThis[up.name]) return true;
  } catch {}
  return false;
});
writeFileSync(\`/absent/web-streams-derived-\${realm}.txt\`, derived.join(' '));
`;
const webStreamsOwner = `
import('./web-streams.mjs').then(() => {
  const child = require('node:child_process').fork('./web-streams.mjs', ['child'], { silent: true });
  child.stderr.on('data', (chunk) => process.stderr.write(chunk));
  child.on('close', (code) => { process.exitCode = code; });
});
`;
const noWebStreams = (feature: string) =>
  `NotImplementedError Not implemented: ${feature} (node:stream/web is not in this sandbox: add the 'web-streams' capability)`;
/** Each realm's lines on the set; the shapes as Node 24.16.0's. */
const webStreamsLines = [
  'linked 17 true true true true',
  'globals true',
  'shape function ReadableStream 0, function WritableStreamDefaultWriter 1, function CompressionStream 1',
  "statics function '' 2, function '' 2, function '' 1, function '' 2, function '' 2, function '' 2 true true",
  'blob function stream 0 false',
  'instanceof false false',
  `new ReadableStream: ${noWebStreams('stream/web.ReadableStream')}`,
  `ReadableStream(): ${noWebStreams('stream/web.ReadableStream')}`,
  `ReadableStream.from: ${noWebStreams('stream/web.ReadableStream.from')}`,
  `ReadableStream.prototype: ${noWebStreams('stream/web.ReadableStream.prototype')}`,
  `class extends: ${noWebStreams('stream/web.ReadableStream.prototype')}`,
  `new web.WritableStream: ${noWebStreams('stream/web.WritableStream')}`,
  `new TransformStream: ${noWebStreams('stream/web.TransformStream')}`,
  `new TextEncoderStream: ${noWebStreams('stream/web.TextEncoderStream')}`,
  `new TextDecoderStream: ${noWebStreams('stream/web.TextDecoderStream')}`,
  `new CompressionStream: ${noWebStreams('stream/web.CompressionStream')}`,
  `new DecompressionStream: ${noWebStreams('stream/web.DecompressionStream')}`,
  `new ByteLengthQueuingStrategy: ${noWebStreams('stream/web.ByteLengthQueuingStrategy')}`,
  `Readable.toWeb: ${noWebStreams('stream.Readable.toWeb')}`,
  `Readable.fromWeb: ${noWebStreams('stream.Readable.fromWeb')}`,
  `Writable.toWeb: ${noWebStreams('stream.Writable.toWeb')}`,
  `Writable.fromWeb: ${noWebStreams('stream.Writable.fromWeb')}`,
  `Duplex.toWeb: ${noWebStreams('stream.Duplex.toWeb')}`,
  `Duplex.fromWeb: ${noWebStreams('stream.Duplex.fromWeb')}`,
  `stdin toWeb: ${noWebStreams('stream.Readable.toWeb')}`,
  `Blob.stream: ${noWebStreams('Blob.prototype.stream')}`,
  `File.stream: ${noWebStreams('Blob.prototype.stream')}`,
  // The set leaves Node's fetch out too: its absence's.
  `Response.body: ${noFetch('Response')}`,
  // No Node web stream can be made: a stand-in is a function, refused as any function (Node's
  // DataCloneError, in Chromium's wording).
  "structuredClone: DataCloneError Failed to execute 'structuredClone' on 'WorkerGlobalScope': function () { [native code] } could not be cloned.",
  "transfer: DataCloneError Failed to execute 'structuredClone' on 'WorkerGlobalScope': Value at index 0 does not have a transferable type.",
  "postMessage: DataCloneError Failed to execute 'postMessage' on 'MessagePort': Value at index 0 does not have a transferable type.",
  // A ceiling of the base's, composed or not.
  'readableWebStream: NotImplementedError Not implemented: fs.FileHandle.readableWebStream',
  'works ab cd x',
];
/** Node's web streams (`no-coi-frontend-build-set.spec.ts`'s pattern). */
const WEB_STREAMS_SOURCE =
  /^packages\/(?:io\/src\/streams\/(?:web-streams\.ts|node\/web\.ts|node\/generated\/node-webstreams\.js)|runtime-js\/src\/(?:internal\/web-stream-transfer\.ts|builtins\/(?:stream-web|groups\/web-streams)\.ts))$/u;

for (const setWorker of [SET_WORKER, SET_NO_ZLIB_WORKER])
  test(`the frontend-build set without web streams${setWorker === SET_NO_ZLIB_WORKER ? ' and zlib' : ''}: owner and child link node:stream/web and its globals as one stand-in, every way to a web stream throws by name`, async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', "chromium lane: the owner's requests read through CDP");
    test.setTimeout(120_000);
    const workers: Worker[] = [];
    page.on('worker', (worker) => {
      if (repoPath(worker.url()) === setWorker) workers.push(worker);
    });
    await page.goto('/no-coi-harness.html');
    const sandbox = await page.evaluateHandle(
      async ({ root, worker }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        return createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: { workerUrl: `/@fs${root}/${worker}` },
        });
      },
      { root, worker: setWorker },
    );
    const run = async () => {
      const result = await sandbox.evaluate(
        async (sandbox, { probe, owner }) => {
          const text = (path: string) =>
            sandbox.fs
              .readFile(path)
              .then((bytes: Uint8Array) => new TextDecoder().decode(bytes), String);
          const files = {
            'web-streams.mjs': probe,
            'web-streams-owner.cjs': owner,
            // Imports and feature tests only, as a bundler's load: no use, so it runs.
            'plain.mjs':
              "import { ReadableStream as R, TransformStream } from 'node:stream/web';\nimport { writeFileSync } from 'node:fs';\nwriteFileSync('/absent/plain.txt', `${typeof R} ${typeof TransformStream} ${typeof ReadableStream !== 'undefined'}`);\n",
            'node_modules/.bin/web-streams-probe': "import('../../web-streams-owner.cjs');\n",
            'node_modules/.bin/plain': "import('../../plain.mjs');\n",
          };
          for (const [path, source] of Object.entries(files))
            await sandbox.fs.writeFile(`/absent/${path}`, source);
          const runBin = (name: string, args: string[]) =>
            sandbox.toolchain.runBin({
              cwd: '/absent',
              binPath: `/absent/node_modules/.bin/${name}`,
              args,
            });
          const plain = await runBin('plain', []);
          const probed = await runBin('web-streams-probe', ['owner']);
          return {
            coi: crossOriginIsolated,
            plain: { ...plain, wrote: await text('/absent/plain.txt') },
            probed,
            owner: (await text('/absent/web-streams-owner.txt')).split('\n'),
            child: (await text('/absent/web-streams-child.txt')).split('\n'),
            derived: {
              owner: await text('/absent/web-streams-derived-owner.txt'),
              child: await text('/absent/web-streams-derived-child.txt'),
            },
          };
        },
        { probe: webStreamsProbe, owner: webStreamsOwner },
      );
      const ownerRequests = await workers[0]?.evaluate(() => {
        const { WorkerGlobalScope } = Reflect.get(globalThis, Symbol.for('rifty.realm.v1'))
          .browserGlobals as typeof globalThis;
        const native = Object.getOwnPropertyDescriptor(WorkerGlobalScope.prototype, 'performance');
        const timeline = native?.get?.call(globalThis) as Performance;
        return timeline.getEntriesByType('resource').map((entry) => entry.name);
      });
      return { result, ownerRequests: ownerRequests ?? [] };
    };
    const { result, ownerRequests } = await run().finally(() =>
      sandbox.evaluate((sandbox) => sandbox.dispose()),
    );
    await test.info().attach('derived-globals.json', {
      body: JSON.stringify(result.derived),
      contentType: 'application/json',
    });
    expect(result.coi).toBe(false);
    expect(result, JSON.stringify(result)).toMatchObject({
      plain: { exitCode: 0, wrote: 'function function true' },
      probed: { exitCode: 0 },
    });
    expect(result.owner).toEqual(webStreamsLines);
    expect(result.child).toEqual(webStreamsLines);
    expect(workers.length).toBeGreaterThan(1);
    expect(ownerRequests.filter((url) => WEB_STREAMS_SOURCE.test(repoPath(url)))).toEqual([]);
  });

/**
 * The global `WebSocket` (the keepalive's Proxy over the browser's class), `CloseEvent`, `MessageEvent`
 * are the base's: the no-COI owner and child boot install them whatever the groups (map item 7, probe
 * 2026-12-26). Stock is the reference, not Node: what the global is, and a socket to a non-local host
 * that fails; port 1 is refused before DNS. A loopback URL is net's: a set without net refuses it by name. The child ends at an unsettled
 * top-level await (13) unless the socket holds it, a race of a few ms the drain has won; the owner's
 * pending `import()` holds its shared realm (ADR-0594 §7), so its hold is not seen here. A hold
 * kept after close hangs either realm to the timeout.
 */
const wsProbe = `
import { writeFileSync } from 'node:fs';
const realm = process.argv[2];
const lines = ['WebSocket', 'CloseEvent', 'MessageEvent'].map((name) => {
  const value = globalThis[name];
  const d = Object.getOwnPropertyDescriptor(globalThis, name);
  return [name, typeof value, value.name, value.length, String(value), Reflect.ownKeys(value).map(String).join(' '),
    Object.getPrototypeOf(value).name, d.writable, d.enumerable, d.configurable].join(' | ');
});
lines.push(await new Promise((resolve) => {
  const seen = [];
  try {
    const socket = new WebSocket('ws://rifty.invalid:1/');
    const late = setTimeout(() => resolve([...seen, 'no close in 10 s'].join(' ')), 10_000);
    late.unref();
    socket.onerror = (event) => seen.push(event.type);
    socket.onclose = (event) => {
      clearTimeout(late);
      resolve([...seen, 'close', event.code, event.wasClean].join(' '));
    };
  } catch (error) {
    resolve(\`throws \${error.name} \${error.message}\`);
  }
}));
try {
  new WebSocket('ws://127.0.0.1:1/').onerror = (event) => event.preventDefault();
  lines.push('loopback made');
} catch (error) {
  lines.push(\`loopback \${error.name} \${error.message}\`);
}
writeFileSync(\`/absent/ws-\${realm}.txt\`, lines.join('\\n'));
if (lines.at(-2).endsWith('no close in 10 s')) process.exit(1);
`;
const wsOwner = `
import('./ws.mjs').then(() => {
  const child = require('node:child_process').fork('./ws.mjs', ['child'], { silent: true });
  child.stderr.on('data', (chunk) => process.stderr.write(chunk));
  child.on('close', (code) => { process.exitCode = code; });
});
`;

test("the frontend-build set's global WebSocket is stock's: the same classes, a failed socket errors, closes 1006 and lets the program end; a loopback one names net", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'chromium lane: the set fixture');
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  const realms = await page.evaluate(
    async ({ root, workers, files }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const read: Record<string, unknown> = {};
      for (const [name, worker] of Object.entries(workers)) {
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: { workerUrl: `/@fs${root}/${worker}` },
        });
        try {
          for (const [path, source] of Object.entries(files))
            await sandbox.fs.writeFile(`/absent/${path}`, source);
          const text = async (path: string) => {
            try {
              return new TextDecoder().decode(await sandbox.fs.readFile(path)).split('\n');
            } catch {
              return ['missing'];
            }
          };
          const probed = await sandbox.toolchain.runBin({
            cwd: '/absent',
            binPath: '/absent/node_modules/.bin/ws-probe',
            args: ['owner'],
          });
          read[name] = {
            exitCode: probed.exitCode,
            owner: await text('/absent/ws-owner.txt'),
            child: await text('/absent/ws-child.txt'),
          };
        } finally {
          sandbox.dispose();
        }
      }
      return { coi: crossOriginIsolated, ...read };
    },
    {
      root,
      workers: {
        stock: 'packages/workbench/src/workers/no-coi-toolchain-worker.ts',
        set: SET_WORKER,
      },
      files: {
        'ws.mjs': wsProbe,
        'ws-owner.cjs': wsOwner,
        'node_modules/.bin/ws-probe': "import('../../ws-owner.cjs');\n",
      },
    },
  );
  const { coi, stock, set } = realms as {
    coi: boolean;
    stock: { exitCode: number; owner: string[]; child: string[] };
    set: { exitCode: number; owner: string[]; child: string[] };
  };
  expect(coi).toBe(false);
  expect(stock.exitCode, JSON.stringify(realms)).toBe(0);
  expect(stock.child).toEqual(stock.owner);
  expect(stock.owner.slice(-2)).toEqual(['error close 1006 false', 'loopback made']);
  const refused =
    "loopback NotImplementedError Not implemented: WebSocket.loopback (node:net is not in this sandbox: add the 'net' capability)";
  for (const realm of ['owner', 'child'] as const)
    expect(set[realm]).toEqual([...stock[realm].slice(0, -1), refused]);
  expect(set.exitCode).toBe(0);
});
