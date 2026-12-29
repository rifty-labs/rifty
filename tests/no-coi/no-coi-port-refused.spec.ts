/**
 * Who has a port is told by its Web Lock, at once (ADR-0180): nobody there is `ECONNREFUSED` without a
 * clock, and a server told of in the turn of its `listen()` is found, as in Node.
 */
import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures/test.ts';

const STOCK = 'packages/workbench/src/workers/no-coi-toolchain-worker.ts';
const LATE_LOCKS = 'tests/no-coi/fixtures/no-coi-late-locks-worker.ts';

const files = {
  'refused.cjs': `
const http = require('node:http'), net = require('node:net');
const [host, port] = ['127.0.0.1', 4790];
const upgrade = { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' };
const ways = {
  http: (no) => http.get({ host, port }).on('error', no),
  net: (no) => net.connect(port, host).on('error', no),
  fetch: (no) => fetch('http://127.0.0.1:' + port).catch((error) => no(error.cause)),
  upgrade: (no) => http.get({ host, port, headers: upgrade }).on('error', no),
};
(async () => {
  for (const [name, way] of Object.entries(ways)) {
    const start = performance.now();
    const { code } = await new Promise(way);
    console.log(name, code, performance.now() - start < 200 ? 'at once' : 'late');
  }
})();`,
  // Each round another port, told of before the thread is free again; each server a new process. Without
  // a host: with one Node looks it up first, and refuses here too.
  'told.cjs': `
const { fork } = require('node:child_process');
const http = require('node:http'), net = require('node:net');
const [SERVERS, ROUNDS] = process.argv.slice(2).map(Number);
const host = '127.0.0.1';
const upgrade = { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' };
const ways = {
  http: (port, done) => http.get({ host, port, agent: false }, (res) => res.resume().on('end', done)).on('error', done),
  net: (port, done) => { const socket = net.connect(port, host, () => { socket.destroy(); done(); }).on('error', done); },
  // no-COI has no upgrade to another process, but knows of the server.
  upgrade: (port, done) => http.get({ host, port, agent: false, headers: upgrade }, (res) => res.resume().on('end', done)).on('error', done),
};
const refused = { http: 0, net: 0, upgrade: 0 };
const serve = (first) => new Promise((resolve) => {
  const server = fork(__dirname + '/server.cjs', [String(first)]);
  let round = 0;
  server.on('message', (port) => {
    const name = Object.keys(ways)[round % 3];
    ways[name](port, (error) => {
      if (error?.code === 'ECONNREFUSED') refused[name]++;
      if (++round < ROUNDS) server.send('next');
      else { server.on('exit', resolve); server.kill(); }
    });
  });
});
(async () => {
  for (let i = 0; i < SERVERS; i++) await serve(4800 + i * 100);
  console.log(JSON.stringify(refused));
})();`,
  'server.cjs': `
const http = require('node:http');
let port = Number(process.argv[2]), server;
const next = (computes) => {
  server?.close();
  server?.closeAllConnections();
  server = http.createServer((req, res) => res.end('ok')).listen(++port);
  process.send(port);
  for (const end = Date.now() + computes; Date.now() < end; );
};
process.on('message', () => next(5));
next(150);`,
  // Nothing but the request holds the process; what its callbacks throw is uncaught.
  'alone.cjs': `
const http = require('node:http');
for (const event of ['uncaughtException', 'unhandledRejection'])
  process.on(event, (error) => console.log(event, error.message));
const [, , port, way] = process.argv;
// A listen() of its own, given up at once, does not hide who has the port.
const other = way === 'claims' && http.createServer().on('error', () => {}).listen(Number(port));
const req = http.request({ host: '127.0.0.1', port, method: 'POST', agent: false }, (res) => {
  // Behind a callback that threw Node reads no answer (backlog net/http-objects-stream-lifecycle).
  res.resume().on('end', () => way === 'throws' || console.log(way, String(res.statusCode)));
});
req.on('error', (error) => console.log(way, error.code));
if (way === 'throws') req.end('body', () => { throw new Error('whoops'); });
else if (way === 'writes') req.write('body');
else if (way === 'ends' || other) req.end();
if (other) other.close();`,
  'alone-all.cjs': `
const { spawn } = require('node:child_process');
const run = (...args) => new Promise((done) =>
  spawn(process.execPath, [__dirname + '/alone.cjs', ...args], { stdio: 'inherit' }).on('exit', done));
const server = require('node:http').createServer((req, res) => req.resume().on('end', () => res.end('ok')));
server.listen(4796, async () => {
  await run('4796', 'ends');
  await run('4796', 'throws');
  for (const way of ['ends', 'writes']) await run('4797', way);
  await run('4796', 'claims');
  server.close();
});`,
  'owner.cjs': `
require('node:http').createServer().listen(4795, () => process.exit());
console.log('told');
for (const end = Date.now() + 500; Date.now() < end; );`,
};

async function inNode(...line: string[]): Promise<string> {
  const cwd = mkdtempSync(join(tmpdir(), 'port-refused-'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(cwd, name), text);
  return (await promisify(execFile)(process.execPath, line, { cwd })).stdout;
}

/** `busy`: Workers that compute meanwhile. `held`: whether the port's lock was, as the program told of it. */
async function inRifty(page: Page, line: string, busy = 0, worker = STOCK) {
  await page.goto('/no-coi-harness.html');
  return page.evaluate(
    async ({ root, files, line, busy, worker }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/${worker}`,
        },
      });
      const compute = URL.createObjectURL(new Blob(['for (;;);']));
      const others: Worker[] = [];
      try {
        const project = sandbox.project({ root: '/app' });
        for (const [name, text] of Object.entries(files)) await project.fs.writeFile(name, text);
        for (let i = 0; i < busy; i++) others.push(new Worker(compute));
        const run = project.run(`node ${line}`);
        const ask = () =>
          navigator.locks.request(
            'rifty:port:4795',
            { mode: 'shared', ifAvailable: true },
            (lock) => lock === null,
          );
        let held: Promise<boolean> | undefined;
        run.onOutput(() => {
          held ??= ask().then((first) => first || ask());
        });
        const { stdout, stderr } = await run.completion;
        return { stdout, stderr, held: await held };
      } finally {
        for (const other of others) other.terminate();
        await sandbox.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), files, line, busy, worker },
  );
}

test('no-COI: a port nobody listens on refuses at once, as in Node', async ({ page }) => {
  const stdout = await inNode('refused.cjs');
  expect(stdout.match(/ECONNREFUSED at once/g)).toHaveLength(4);
  expect(await inRifty(page, 'refused.cjs')).toMatchObject({ stdout, stderr: '' });
});

test('no-COI: a request alone holds its process until it is answered or refused, as in Node', async ({
  page,
}) => {
  const stdout = await inNode('alone-all.cjs');
  expect(stdout).toContain('uncaughtException whoops');
  expect(await inRifty(page, 'alone-all.cjs')).toMatchObject({ stdout, stderr: '' });
});

const NONE = '{"http":0,"net":0,"upgrade":0}\n';

// Other Workers that compute make the client's question overtake the server's request: 11 of 240 here.
test('[fault: observable-order] no-COI: a server told of in the turn of its listen() is there', async ({
  page,
}) => {
  test.setTimeout(120_000);
  expect(await inNode('told.cjs', '3', '80')).toBe(NONE);
  expect(await inRifty(page, 'told.cjs 3 80', 16)).toMatchObject({ stdout: NONE, stderr: '' });
});

test('[fault: observable-order] no-COI: no program runs before the first lock of its process', async ({
  page,
}) => {
  test.setTimeout(120_000);
  // Of a child process, then of the owner.
  expect(await inRifty(page, 'told.cjs 1 3', 0, LATE_LOCKS)).toMatchObject({
    stdout: NONE,
    stderr: '',
  });
  expect(await inRifty(page, 'owner.cjs', 0, LATE_LOCKS)).toEqual({
    stdout: 'told\n',
    stderr: '',
    held: true,
  });
});
