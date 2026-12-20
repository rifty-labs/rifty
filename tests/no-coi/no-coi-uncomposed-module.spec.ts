import type { Worker } from '@playwright/test';
import { repoPath } from './fixtures/repo-path.ts';
import { expect, test } from './fixtures/test.ts';

/**
 * ADR-0621 on a no-COI worker entry composed without `@riftydev/net` (fixture: its child realm). The
 * child links what Vite 7.3.6 links from `node:http` and `node:https`, the builtin lists name them,
 * a function member reads as one function by every way in (Node's `name`; `net.Stream` is
 * `net.Socket`, as in Node), and each use (a call, `new`, a data member's read) throws
 * `NotImplementedError` naming the module, the member and the capability. The
 * stock owner beside it still has `node:http`.
 * Then the frontend-build set (`no-coi-frontend-build-worker.ts`), composed without vm, WASI and
 * net in its owner and its child: both realms take `node:vm`, `node:wasi`, `node:http`, `node:net`,
 * `node:https` and throw by name on use; with `vmEngine: 'quickjs'` too, where nothing of the
 * engine is fetched and a program that only imports them runs. Without net: `startBin` refuses by
 * name before it claims anything, a project command drains with no port to wait for, a listen throws
 * by name, a child starts with the host's registry configured (ADR-0622). The set without zlib
 * (that worker's `?zlib=none`): both realms take `node:zlib` and throw by name on a call and on a
 * constants read.
 */
const root = process.cwd().replaceAll('\\', '/');

const parent = `
const http = require('node:http');
console.log('owner', http.STATUS_CODES[200]);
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
    'owner OK',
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
];
const SET_WORKER = 'tests/no-coi/fixtures/no-coi-frontend-build-worker.ts';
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
        const native = Object.getOwnPropertyDescriptor(WorkerGlobalScope.prototype, 'performance');
        const timeline = native?.get?.call(self) as Performance;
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
    async ({ root, worker, server }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      // A registry with an origin: the page hands it to the owner and the owner to each child.
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/${worker}`,
          registryUrl: '/npm-registry',
          registryOrigin: 'https://registry.npmjs.org',
        },
      });
      // What the realm prints outside a command: a registry it cannot route is no error.
      const stderr: string[] = [];
      sandbox.runtime.on((event: { type: string; chunk?: string }) => {
        if (event.type === 'stderr') stderr.push(String(event.chunk));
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
        const project = sandbox.project({ root: '/absent' });
        const drained = await project.run('node drain.cjs').completion;
        const listened = await project.run('node server.cjs').completion;
        // A declared gap: the next command runs.
        const after = await project.run('node plain.cjs').completion;
        return {
          stderr,
          together,
          started,
          evaluated: { ok: evaluated.ok, wrote: await text('/absent/eval.txt') },
          plain: { ...plain, wrote: await text('/absent/plain.txt') },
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
    { root, worker: SET_WORKER, server },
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
          workerUrl: `/@fs${root}/tests/no-coi/fixtures/no-coi-frontend-build-worker.ts?zlib=none`,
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
