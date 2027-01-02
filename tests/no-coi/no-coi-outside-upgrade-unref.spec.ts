import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { type ServerResponse, createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { outsideOrigin } from '../outside-origin.ts';
import { expect, test } from './fixtures/test.ts';

interface Peer {
  send(data: string): void;
  on(event: 'close', listener: () => void): unknown;
  terminate(): void;
}
const { WebSocketServer } = createRequire(import.meta.url)('ws') as {
  WebSocketServer: new (options: { server: ReturnType<typeof createServer> }) => {
    readonly clients: Set<Peer>;
    on(event: 'connection', listener: (peer: Peer) => void): unknown;
  };
};

/** Leaves its outside socket `unref()`ed at the first message; a later one in another program is told. */
const leaves = (to: string) => `const { hostname, port } = new URL(${JSON.stringify(to)});
const req = require('node:http').request({ host: hostname, port, headers: {
  Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13',
  'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' } });
req.on('upgrade', (res, socket) => {
  socket.on('close', () => console.log('a: close in ' + process.argv[2]));
  socket.on('error', (e) => console.log('a: error in ' + process.argv[2]));
  socket.on('data', () => {
    if (process.argv[2] === 'one') socket.unref();
    else console.log('a: data in ' + process.argv[2]);
  });
});
process.on('exit', () => console.log('a exits'));
req.end();`;
/** Ends once the first one's connection is gone, or has been sent three messages more. */
const next = (to: string) => `console.log('b starts');
require('node:http').get(${JSON.stringify(`${to}/gone-or-three`)}, (res) => {
  res.setEncoding('utf8').on('data', (said) => console.log('b: ' + said));
});`;

/** Its child leaves a socket of its own `unref()`ed and ends; then its own one hears on. */
const parent = (to: string) => `const { hostname, port } = new URL(${JSON.stringify(to)});
const dial = "require('node:http').request({ host: '" + hostname + "', port: " + port + ", headers: {" +
  "Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13'," +
  "'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' } })";
const child = "const req = " + dial + ";" +
  "req.on('upgrade', (res, socket) => socket.once('data', () => { console.log('child: data'); socket.unref(); }));" +
  "req.end();";
const req = eval(dial);
req.on('upgrade', (res, socket) => {
  socket.on('close', () => console.log('parent: close'));
  socket.once('data', () => {
    require('node:child_process').execFile(process.execPath, ['-e', child], (error, stdout) => {
      console.log(stdout.trim() + ', exit ' + (error ? error.code : 0));
      socket.once('data', () => {
        console.log('parent: data after its child');
        socket.destroy();
      });
    });
  });
});
req.end();`;

// C34: an `unref()`ed outside socket ends with its program, as Node's with the process: in no-COI the next
// program of the command runs in the same realm, where the first one's listeners would run on.
test('no-COI: an unref()ed outside socket is gone before the next program of the command; a live one outlives a child', async ({
  page,
}) => {
  test.setTimeout(240_000);
  let open = 0;
  let sent = 0;
  let asked: ServerResponse | undefined;
  const answer = (): void => {
    if (asked === undefined || (open > 0 && sent < 3)) return;
    asked.end(open > 0 ? 'its socket is open' : 'its socket is gone');
    asked = undefined;
  };
  const server = createServer((_req, res) => {
    res.setHeader('access-control-allow-origin', '*');
    asked = res;
    sent = 0;
    answer();
  });
  const wss = new WebSocketServer({ server });
  wss.on('connection', (peer) => {
    open++;
    const tick = setInterval(() => {
      peer.send('tick');
      sent++;
      answer();
    }, 100);
    peer.on('close', () => {
      clearInterval(tick);
      open--;
      answer();
    });
  });
  await once(server.listen(0), 'listening');
  const { port } = server.address() as AddressInfo;
  const line = 'node a.cjs one && node b.cjs two && node parent.cjs';
  const dir = await mkdtemp(join(tmpdir(), 'rifty-outside-upgrade-unref-'));
  const root = process.cwd().replaceAll('\\', '/');
  try {
    const live = `http://127.0.0.1:${port}`;
    await writeFile(join(dir, 'a.cjs'), leaves(live));
    await writeFile(join(dir, 'b.cjs'), next(live));
    await writeFile(join(dir, 'parent.cjs'), parent(live));
    const { stdout: node } = await promisify(execFile)('sh', ['-c', line], { cwd: dir });
    expect(node).toBe(
      `a exits\nb starts\nb: its socket is gone
child: data, exit 0\nparent: data after its child\nparent: close\n`,
    );
    const to = outsideOrigin(`http://localhost:${port}`);
    await page.goto('/no-coi-harness.html');
    const run = await page.evaluate(
      async ({ root, files, line }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          toolchain: {
            registryUrl: '/npm-registry',
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          for (const [path, body] of Object.entries(files))
            await sandbox.fs.writeFile(`/app/${path}`, body);
          const { exitCode, stdout, stderr } = await sandbox.project({ root: '/app' }).run(line)
            .completion;
          return { exitCode, stdout, stderr };
        } finally {
          sandbox.dispose();
        }
      },
      { root, files: { 'a.cjs': leaves(to), 'b.cjs': next(to), 'parent.cjs': parent(to) }, line },
    );
    expect(run.stdout, run.stderr).toBe(node);
    expect(run.exitCode, run.stderr).toBe(0);
  } finally {
    for (const peer of wss.clients) peer.terminate();
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
