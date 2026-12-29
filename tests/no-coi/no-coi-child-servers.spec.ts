// Without COI a child process with a listening server lives until the server closes or a signal
// ends it, and answers the other processes on its port, as in Node: `concurrently` runs a server
// beside its client.
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { Page } from '@playwright/test';
import { exitListenerJobCases } from '../browser-unit/fixtures/exit-listener-jobs-programs.ts';
import { registryLock } from '../registry-locks/locks.ts';
import { childServerFiles } from './fixtures/child-server-programs.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');

interface Run {
  readonly code: number | null;
  readonly out: string;
  readonly err: string;
}

/** Live Node beside it: the same files, the same line, its own npm install. */
async function onNode(files: Record<string, string>, line: string, install?: string): Promise<Run> {
  const cwd = await mkdtemp(join(tmpdir(), 'rifty-child-servers-'));
  const run = (command: string, timeout: number) =>
    new Promise<Run>((done) => {
      const env = {
        NO_COLOR: '1',
        HOME: cwd,
        PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
        npm_config_update_notifier: 'false',
      };
      execFile('/bin/sh', ['-c', command], { cwd, timeout, env }, (error, out, err) =>
        done({ code: error ? ((error.code as unknown as number) ?? null) : 0, out, err }),
      );
    });
  try {
    for (const [path, body] of Object.entries(files)) await writeFile(join(cwd, path), body);
    if (install !== undefined) expect(await run(install, 180_000)).toMatchObject({ code: 0 });
    return await run(line, 30_000);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

async function onRifty(
  page: Page,
  files: Record<string, string>,
  line: string,
  install?: string,
): Promise<Run & { readonly status: string; readonly coi: boolean }> {
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root, files, line, install }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          registryUrl: '/npm-registry',
        },
      });
      Reflect.set(globalThis, 'childServersSandbox', sandbox);
      const project = sandbox.project({ root: '/app' });
      for (const [path, body] of Object.entries(files)) await project.fs.writeFile(path, body);
      if (install !== undefined) {
        const installed = await project.run(install).completion;
        if (installed.exitCode !== 0) throw new Error(`install: ${installed.stderr}`);
      }
      const run = await project.run(line).completion;
      return {
        status: run.status,
        code: run.exitCode,
        out: run.stdout,
        err: run.stderr + (run.error?.message ?? ''),
        coi: crossOriginIsolated,
      };
    },
    { root, files, line, install },
  );
  // Beside the page's ear (ADR-0740), there while the sandbox keeps a port's preview, only the SDK's own Worker is left: no
  // child outlives the command.
  const others = async () => {
    const names = page.workers().map((worker) => worker.evaluate(() => self.name).catch(() => ''));
    return (await Promise.all(names)).filter((name) => name !== 'rifty preview').length;
  };
  await expect.poll(others).toBe(1);
  await page.evaluate(() => Reflect.get(globalThis, 'childServersSandbox').dispose());
  await expect.poll(() => page.workers().length).toBe(0);
  return result;
}

for (const entry of [
  'spawn',
  'close',
  'close-now',
  'close-late',
  'net',
  'fork',
  'clock',
  'exit',
  'parent-server',
  'html',
  'deep',
]) {
  test(`no-COI: a server and its client in two processes, ${entry}.cjs`, async ({ page }) => {
    test.setTimeout(120_000);
    const node = await onNode(childServerFiles, `node ${entry}.cjs`);
    expect(node.out, node.err).toMatch(/from \/|net/);
    const rifty = await onRifty(page, childServerFiles, `node ${entry}.cjs`);
    expect(rifty).toMatchObject({ ...node, status: 'exited', coi: false });
  });
}

test('no-COI: npm run dev with concurrently: a server beside its client', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const lock = registryLock('nocoi-concurrently');
  const files = {
    ...childServerFiles,
    'package.json': JSON.stringify({
      name: 'app',
      version: '1.0.0',
      private: true,
      scripts: { dev: 'concurrently -k -s first "node server.js" "node client.js"' },
      dependencies: { concurrently: '9.2.5' },
    }),
    ...(lock === undefined ? {} : { 'package-lock.json': lock }),
  };
  const npm = `npm ${lock === undefined ? 'install' : 'ci'} --no-audit --no-fund --registry ${baseURL}/npm-registry/`;
  const node = await onNode(files, 'npm run dev', npm);
  expect(node.out).toContain('from /client');
  const rifty = await onRifty(page, files, 'npm run dev', 'npm install');
  // npm's own banner aside (`npm-client/npm-run-script-banner`).
  const plain = (run: Run) => ({
    ...run,
    out: stripVTControlCharacters(run.out).replace(/^[\s\S]*?> concurrently .*\s+/, ''),
  });
  expect(plain(rifty)).toMatchObject({ ...plain(node), status: 'exited', coi: false });
});

test('no-COI: a bin that ends with its server open closes the port; one that listens runs on', async ({
  page,
}) => {
  test.setTimeout(120_000);
  // Node: two processes, one after the other. The second asks from a child of its own.
  const files = {
    'same.cjs': `const http = require('http'), { Server } = require('net');
process.exitCode = process.getBuiltinModule('http') === http && http.createServer() instanceof Server ? 14 : 15;`,
    'left.cjs': `require('node:http').createServer((q, s) => s.end('left')).on('upgrade', () => process.exit(9)).listen(4575, () => process.exit(5));`,
    'ask.cjs': `require('node:http').get('http://localhost:4575', (r) => { r.resume(); console.log('answered'); }).on('error', (e) => console.log(e.code));`,
    'next.cjs': `require('node:child_process').execFile('node', ['ask.cjs'], (e, out) => { process.exitCode = out.trim() === 'ECONNREFUSED' ? 3 : 7; });`,
    'serve.cjs': `const s = require('node:http').createServer((q, r) => r.end()).listen(4575, () => setTimeout(() => s.close(() => { process.exitCode = 4; }), 300).unref());`,
    // Ends while its port still binds: its server hears nothing of the next one's.
    'early.cjs': `require('node:http').createServer().on('error', () => process.exit(9)).listen(4575); setTimeout(() => process.exit(6), 5);`,
    'again.cjs': `const c = require('node:child_process').spawn('node', ['server.js']); c.stdout.once('data', () => c.kill()); c.on('close', (code, signal) => { process.exitCode = signal === 'SIGTERM' ? 8 : 7; });`,
    'server.js': `require('node:http').createServer().listen(4575, () => console.log('up'));`,
    // Exits with a client's request open: `serve` after it is held by its own server alone, and
    // the end of that request is not heard in it.
    'gone.cjs': `const s = process.getBuiltinModule('http').createServer((q, r) => { r.on('close', () => process.exit(9)); s.close(); process.exit(12); }).listen(4575, () => require('node:child_process').spawn('node', ['ask.cjs']));`,
    'unref.cjs': `process.exitCode = 13; require('node:http').createServer().listen(4575).unref();`,
    // Leaves both ends of an upgraded connection open, neither of them holding it.
    'sockets.cjs': `const http = require('node:http'), { createHash } = require('node:crypto');
let theirs;
const s = http.createServer().on('upgrade', (q, socket) => {
  theirs = socket;
  const accept = createHash('sha1').update(q.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n');
}).listen(4575, () => {
  const headers = { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-key': 'AQIDBAUGBwgJCgsMDQ4PEA==' };
  http.request({ port: 4575, headers, createConnection: require('node:net').connect })
    .on('upgrade', (r, mine) => { process.exitCode = 16; s.close(); mine.unref(); theirs.unref(); }).end();
});`,
    'page.cjs': `require('node:http').get('http://localhost:4577', (r) => { r.resume(); process.exitCode = r.statusCode === 200 ? 10 : 11; }).on('error', () => process.exit(11));`,
    // Takes the port of the page's server, which closes after one answer: from here it is the bin's.
    'reuse.cjs': `const http = require('node:http');
http.get('http://localhost:4577', (r) => r.resume().on('end', () => {
  const s = http.createServer().listen(4577, () => setTimeout(() => s.close(() => { process.exitCode = 6; }), 300).unref());
}));`,
    'wait.cjs': 'setTimeout(() => {}, 300);',
    // Its bind waits for the page's, still open, and would be refused in the next bin.
    'refused.cjs': `require('node:http').createServer().on('error', () => process.exit(9)).listen(4577); process.exit(5);`,
  };
  // Only the server holds `serve`: its timer is unref'd.
  const names = [
    'same',
    'left',
    'next',
    'serve',
    'early',
    'again',
    'gone',
    'serve',
    'unref',
    'sockets',
  ];
  const node = await onNode(files, names.map((name) => `node ${name}.cjs; echo $?`).join('; '));
  expect(node.out).toBe('14\n5\n3\n4\n6\n8\n12\n4\n13\n16\n');
  const beside = await onNode(
    {
      ...files,
      'beside.cjs': `require('node:http').createServer().listen(4577, () => {
  for (const name of ['refused', 'wait']) console.log(require('node:child_process').spawnSync('node', [name + '.cjs']).status);
  process.exit();
});`,
    },
    'node beside.cjs',
  );
  await page.goto('/no-coi-harness.html');
  const seen = await page.evaluate(
    async ({ root, files, names }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      await sandbox.fs.mkdir('/app/node_modules/.bin', { recursive: true });
      for (const [path, body] of Object.entries(files))
        await sandbox.fs.writeFile(`/app/${path}`, body);
      const run = async (name: string): Promise<number> => {
        const binPath = `/app/node_modules/.bin/${name}`;
        return (await sandbox.toolchain.runBin({ cwd: '/app', binPath, args: [] })).exitCode;
      };
      for (const name of [...names, 'wait', 'page', 'refused', 'reuse'])
        await sandbox.fs.writeFile(
          `/app/node_modules/.bin/${name}`,
          `#!/usr/bin/env node\nimport('../../${name}.cjs');\n`,
        );
      const codes: number[] = [];
      for (const name of names) codes.push(await run(name));
      // A server of the page's own code, still binding when a bin starts, is not the bin's.
      const listen = (then = '') =>
        sandbox.runtime.eval(
          `const p = require('node:http').createServer((q, s) => { s.end('page'); ${then} }).listen(4577);`,
        );
      // Until the call another realm has the port, and computes (ADR-0731): the page's server binds.
      const hold = () =>
        new Promise<() => void>((held) => {
          void navigator.locks.request('rifty:port:4577', () => new Promise<void>(held));
        });
      let letGo = await hold();
      await listen();
      const refused = [await run('refused'), await run('wait')];
      letGo();
      letGo = await hold();
      await listen();
      // Held by that server, `wait` would never end. It outlives a bin that left its own server
      // open, not one that left a request open: that one ends with the realm.
      const beside: number[] = [];
      for (const name of ['wait', 'page', 'left', 'page', 'gone', 'page']) {
        beside.push(await run(name));
        letGo();
      }
      await listen('p.close();');
      const reused = [await run('reuse'), await run('page')];
      await listen();
      // The upgrade is `sockets`' own: the server `left` left hears none.
      const sockets = [await run('left'), await run('sockets'), await run('page')];
      sandbox.dispose();
      return { codes, refused, beside, reused, sockets };
    },
    { root, files, names },
  );
  expect(`${seen.codes.join('\n')}\n`).toBe(node.out);
  expect(`${seen.refused.join('\n')}\n`).toBe(beside.out);
  expect(seen).toMatchObject({
    refused: [5, 0],
    beside: [0, 10, 5, 10, 12, 11],
    reused: [6, 11],
    sockets: [5, 16, 11],
  });
});

test("no-COI: what a child's 'exit' listener queues, and a file a command's one writes", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const found = exitListenerJobCases.find((testCase) => testCase.name === 'spawn');
  if (found === undefined) throw new Error('no spawn case');
  const line = 'node spawn-jobs.cjs && node job-file.cjs && cat saved.txt';
  const node = await onNode(found.files, line);
  expect(node.out).toMatch(/L\|status 4[\s\S]*saved$/);
  const rifty = await onRifty(page, found.files, line);
  expect(rifty).toMatchObject({ ...node, status: 'exited', coi: false });
});
