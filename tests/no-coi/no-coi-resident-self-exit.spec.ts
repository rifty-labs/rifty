import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ToolchainSandbox } from '../../packages/rifty/src/index.ts';
import { nativeReplicaProbeSource } from './fixtures/native-replica-page.ts';
import { type Page, expect, test } from './fixtures/test.ts';

const PORT = 5198;
const file = new URL('./fixtures/self-exit-server.mjs', import.meta.url);

/** What a page has open as the server ends: a body, a request with no answer, the one that ends it. */
const client = async ([base, how]: readonly [string, string]) => {
  const settled = (request: Promise<Response>) =>
    request
      .then(async (response) => (response.status > 500 ? 'failed' : await response.text()))
      .catch(() => 'failed');
  /** What the page has of a body, and how it ends. */
  const read = async (path: string) => {
    const reader = ((await fetch(base + path)).body as ReadableStream<Uint8Array>).getReader();
    let got = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return `${got} ended`;
        got += value.length;
      }
    } catch {
      return `${got} failed`;
    }
  };
  if (how === 'half') return { half: await read('half') };
  if (how === 'flood') {
    const [got, end] = (await read('flood')).split(' ');
    return { some: Number(got) > 0, end };
  }
  if (['idle', 'unref', 'timer', 'child'].includes(how)) {
    /** Nobody asks between two looks: only the program's own wait may keep it. */
    const livedOn = async () => {
      while (Number(await settled(fetch(`${base}lived`))) < 10)
        await new Promise((resolve) => setTimeout(resolve, 200));
      return settled(fetch(base));
    };
    const alive = await livedOn();
    const bye = await settled(fetch(`${base}bye?how=${how}`));
    if ((how === 'timer' || how === 'child') && (await livedOn()) !== 'up')
      return { alive, bye, after: 'too early' };
    let after = 'up';
    while (after === 'up') {
      // Each request keeps the browser's connection to Node another while.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      after = await settled(fetch(base)).then((text) => (text === 'up' ? 'up' : 'failed'));
    }
    return { alive, bye, after };
  }
  const open = await fetch(`${base}open`);
  const reader = (open.body as ReadableStream<Uint8Array>).getReader();
  await reader.read();
  const body = reader.read().then(
    ({ done }) => (done ? 'ended' : 'more'),
    () => 'failed',
  );
  const never = settled(fetch(`${base}never`));
  const end = settled(fetch(how === 'last' ? `${base}last` : `${base}end?how=${how}`));
  const seen = {
    body: await body,
    never: await never,
    end: (await end).length,
  };
  if (how === 'message') {
    // It listens again a second later; then the page ends it.
    for (let look = 0; look < 50 && (await settled(fetch(base))) !== 'up'; look++)
      await new Promise((resolve) => setTimeout(resolve, 100));
    await settled(fetch(`${base}end?how=exit`));
  }
  return {
    ...seen,
    after: await fetch(base).then(
      ({ status }) => (status > 500 ? 'failed' : 'up'),
      () => 'failed',
    ),
  };
};

const written = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : 'none');

async function inNode(page: Page, port: number, how: string) {
  const cwd = mkdtempSync(join(tmpdir(), 'self-exit-'));
  const server = spawn(process.execPath, [fileURLToPath(file), String(port)], { cwd });
  const out = { stdout: '', stderr: '' };
  for (const stream of ['stdout', 'stderr'] as const)
    server[stream].on('data', (chunk) => {
      out[stream] += chunk;
    });
  const exited = once(server, 'close');
  try {
    await once(server.stdout, 'data');
    await page.goto(`http://localhost:${port}/`);
    const seen = await page.evaluate(client, [`http://localhost:${port}/`, how] as const);
    const [exitCode] = await exited;
    return { seen, exitCode, ...out, left: written(join(cwd, 'last.txt')) };
  } finally {
    server.kill('SIGKILL');
  }
}

/** `stall`: storage that stops taking writes once the server is up. */
async function inRifty(page: Page, how: string, stall = '') {
  await page.goto('/no-coi-harness.html');
  return page.evaluate(
    async ({ root, source, port, how, client, stall }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = (await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      })) as ToolchainSandbox;
      try {
        const bin = '/app/node_modules/.bin/dev';
        await sandbox.fs.writeFile('/app/node_modules/dev/package.json', '{"name":"dev"}');
        await sandbox.fs.writeFile('/app/node_modules/dev/cli.mjs', source);
        await sandbox.fs.writeFile(bin, "#!/usr/bin/env node\nimport('../dev/cli.mjs');\n");
        const out = { stdout: '', stderr: '' };
        const exits: unknown[] = [];
        sandbox.runtime.on((event) => {
          if (event.type === 'stdout' || event.type === 'stderr') out[event.type] += event.chunk;
          if (event.type === 'exit') exits.push(event);
        });
        const start = () =>
          sandbox.toolchain.startBin({ cwd: '/app', binPath: bin, args: [String(port)], port });
        const { previewUrl } = await start();
        const look = new Function(`return ${client}`)() as (
          input: readonly [string, string],
        ) => Promise<unknown>;
        if (stall !== '' && !(await sandbox.runtime.eval(stall)).ok) throw new Error('no stall');
        const seen = await look([previewUrl, how]);
        if (stall !== '') {
          while (exits.length === 0) await new Promise((resolve) => setTimeout(resolve, 100));
          return { exits, ...out, report: await sandbox.stopResident() };
        }
        // As `inNode`: a closed port refuses before the process that had it has ended.
        while (exits.length === 0) await new Promise((resolve) => setTimeout(resolve, 20));
        const ended = { seen, exits: exits.slice(0, 1), ...out };
        const read = (name: string) =>
          sandbox.fs.readFile(`/app/${name}`, 'utf8').catch(() => 'none');
        // A command finds the Worker gone; the next one runs, the server stays ended.
        const app = sandbox.project({ root: '/app' });
        const commands = [];
        for (const line of ['echo lost', 'echo runs']) {
          const { status, worker, stdout } = await app.run(line).completion;
          commands.push({ status, worker, stdout });
        }
        // This one leaves its global behind, and with it a Worker nobody else may use.
        const plain = '/app/node_modules/.bin/plain';
        await sandbox.fs.writeFile(
          '/app/plain.cjs',
          "Object.defineProperty(globalThis, 'entered', { value: 1 });",
        );
        await sandbox.fs.writeFile(plain, "#!/usr/bin/env node\nimport('../../plain.cjs');\n");
        await sandbox.toolchain.runBin({ cwd: '/app', binPath: plain, args: [] });
        const left = await read('last.txt');
        const starts = await read('starts.txt');
        await sandbox.restart({ preview: { src: '' } });
        const again = await fetch(previewUrl).then((response) => response.text());
        return { ...ended, commands, left, starts, again };
      } finally {
        sandbox.dispose();
      }
    },
    {
      root: process.cwd().replaceAll('\\', '/'),
      source: readFileSync(file, 'utf8'),
      port: PORT,
      how,
      client: String(client),
      stall,
    },
  );
}

const WAYS = [
  'exit',
  'last',
  'half',
  'flood',
  'close',
  'idle',
  'unref',
  'timer',
  'child',
  'rejection',
  'listener',
  'busy',
  'message',
];
for (const [at, how] of WAYS.entries())
  test(`no-COI: a server started with startBin ends itself as in Node: ${how}`, async ({
    page,
  }) => {
    const node = await inNode(page, 5210 + at, how);
    const rifty = await inRifty(page, how);
    expect(rifty.seen).toEqual(node.seen);
    expect(rifty.exits).toEqual([{ type: 'exit', reason: 'exited', exitCode: node.exitCode }]);
    expect(rifty.stdout).toBe(node.stdout);
    // The addresses in it differ, and the lines around it (compat process.md).
    const told = ({ stderr }: { stderr: string }) => /^Error: [\w ]+/m.exec(stderr)?.[0];
    expect(told(rifty)).toBe(told(node));
    expect(rifty.commands).toEqual([
      { status: 'failed', worker: 'replaced', stdout: '' },
      { status: 'exited', worker: 'retained', stdout: 'runs\n' },
    ]);
    expect([rifty.left, rifty.starts]).toEqual([node.left, 'start ']);
    expect(rifty.again).toBe('up');
  });

test('no-COI: a rifty gap that ends a server of startBin is named in what it printed', async ({
  page,
}) => {
  const { exits, stderr, left, again } = await inRifty(page, 'gap');
  expect(exits).toEqual([{ type: 'exit', reason: 'exited', exitCode: 1 }]);
  expect(stderr).toContain('NotImplementedError: Not implemented: cluster.fork');
  expect({ left, again }).toEqual({ left: 'exit 1', again: 'up' });
});

test('[fault: storage] no-COI: a write a server of startBin leaves behind is not lost in silence', async ({
  page,
}) => {
  const { exits, stderr, report } = await inRifty(
    page,
    'last',
    `${nativeReplicaProbeSource}
observeNativeReplicaWrites((records) => records.some(({ path }) => path === '/app/last.txt') ? new Promise(() => {}) : undefined);`,
  );
  expect(exits[0]).toEqual({ type: 'exit', reason: 'exited', exitCode: 0 });
  expect(stderr).toMatch(/^\[rifty\] storage did not take .+ within 10000 ms$/m);
  expect(report).toEqual({ unflushedWrites: true, resident: null });
});

test('no-COI: a start that fails after a server ended leaves nothing for restart() to start', async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  const seen = await page.evaluate(
    async ({ root, port }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = (await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      })) as ToolchainSandbox;
      try {
        const binPath = '/app/node_modules/.bin/dev';
        await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../../dev.cjs');\n");
        const program = (then: string) =>
          `require('node:http').createServer((req, res) => res.end('up')).listen(${port}); ${then}`;
        await sandbox.fs.writeFile(
          '/app/dev.cjs',
          program('setTimeout(() => process.exit(3), 300);'),
        );
        const start = () =>
          sandbox.toolchain.startBin({ cwd: '/app', binPath, args: [], port }).then(
            () => 'up',
            (error: Error) => error.name,
          );
        const exits = [1, 2].map(() => Promise.withResolvers<void>());
        let ends = 0;
        sandbox.runtime.on((event) => {
          if (event.type === 'exit' && event.reason === 'exited') exits[ends++]?.resolve();
        });
        const first = await start();
        await exits[0]?.promise;
        // It would find the Worker gone, and `restart()` still starts the server.
        const gone = await start();
        const restarted = (await sandbox.restart({ preview: { src: '' } })).resident !== null;
        await exits[1]?.promise;
        await sandbox.project({ root: '/app' }).run('echo lost').completion;
        await sandbox.fs.writeFile('/app/dev.cjs', 'process.exit(1);');
        const broken = await start();
        const { resident } = await sandbox.restart({
          preview: { src: '' },
          beforeStart: (fs) => fs.writeFile('/app/dev.cjs', program('')),
        });
        return { first, gone, restarted, broken, resident, repaired: await start() };
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), port: PORT },
  );
  expect(seen).toEqual({
    first: 'up',
    gone: 'WorkerTerminated',
    restarted: true,
    broken: 'SandboxResidentExitError',
    resident: null,
    repaired: 'up',
  });
});

test('no-COI: a command after a restart() the caller broke off does not start the server', async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  const seen = await page.evaluate(
    async ({ root, port }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = (await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      })) as ToolchainSandbox;
      try {
        const bin = async (name: string, source: string) => {
          const binPath = `/app/node_modules/.bin/${name}`;
          await sandbox.fs.writeFile(
            binPath,
            `#!/usr/bin/env node\nimport('../../${name}.cjs');\n`,
          );
          await sandbox.fs.writeFile(`/app/${name}.cjs`, source);
          return { cwd: '/app', binPath, args: [] };
        };
        const dev = await bin(
          'dev',
          `require('node:fs').appendFileSync('/app/starts', '1');
           require('node:http').createServer((req, res) => res.end('up')).listen(${port});`,
        );
        const command = await bin(
          'command',
          "Object.defineProperty(globalThis, 'entered', { value: 1 });",
        );
        await sandbox.toolchain.startBin({ ...dev, port });
        const broken = await sandbox
          .restart({ preview: { src: '' }, beforeStart: () => Promise.reject(new Error('mine')) })
          .catch((error: Error) => error.message);
        const { exitCode } = await sandbox.toolchain.runBin(command);
        return { broken, exitCode, starts: await sandbox.fs.readFile('/app/starts', 'utf8') };
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), port: PORT },
  );
  expect(seen).toEqual({ broken: 'mine', exitCode: 0, starts: '1' });
});
