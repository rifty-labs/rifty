import { expect, test } from '@playwright/test';
import { loopbackClients } from '../fixtures/loopback-clients.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// COI Workbench terminal: SDKs call the project's own servers with `fetch` (ADR-0676).
test('openai, anthropic, ai, trpc, mcp and undici reach servers of the project as in Node', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'fetch-loopback',
    registryUrl: '/npm-registry',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(loopbackClients.files))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    for (const mode of ['own', 'other'] as const) {
      const run = await execLine(page, `node main.mjs ${mode}`);
      expect(run.out.replaceAll('\r\n', '\n')).toBe(loopbackClients.node[mode]);
      expect(run.exit).toBe(0);
    }
  } finally {
    await closeOwner(page);
  }
});

// Nothing but its request holds the client's process: it ended with 0, with neither answer nor error.
const ONLY_A_REQUEST = {
  'server.mjs': `import http from 'node:http';
http.createServer((_req, res) => res.end('whole')).listen(3421, () => process.send('up'));`,
  'http.mjs': `import http from 'node:http';
http.get({ port: 3421, agent: false }, (res) => res.on('data', (data) => console.log(String(data))));`,
  'fetch.mjs': `fetch('http://localhost:3421/').then(async (res) => console.log(await res.text()));`,
  'main.mjs': `import { execFile, fork } from 'node:child_process';
import { once } from 'node:events';
const server = fork('server.mjs');
await once(server, 'message');
for (const client of ['http', 'fetch', 'http', 'fetch'])
  await new Promise((resolve) =>
    execFile(process.execPath, [client + '.mjs'], (err, stdout, stderr) => {
      console.log([client, err?.code ?? 0, stdout.trim(), stderr].join(' '));
      resolve();
    }),
  );
server.kill();`,
};
const ONLY_A_REQUEST_NODE = 'http 0 whole \nfetch 0 whole \nhttp 0 whole \nfetch 0 whole \n';

test('a process with nothing but a request to another one waits for its answer', async ({
  page,
}) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'only-a-request',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(ONLY_A_REQUEST))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    const run = await execLine(page, 'node main.mjs');
    expect(run.out.replaceAll('\r\n', '\n')).toBe(ONLY_A_REQUEST_NODE);
    expect(run.exit).toBe(0);
  } finally {
    await closeOwner(page);
  }
});

// The killed server's child lives on, and with it the server's Worker: its connections end all the same.
const KILLED_WITH_A_CHILD = {
  'server.mjs': `import { spawn } from 'node:child_process';
import http from 'node:http';
const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20_000)'], { stdio: 'ignore' });
http.createServer(() => process.send('asked')).listen(3422, () => process.send(child.pid));`,
  'main.mjs': `import { fork } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
const url = 'http://localhost:3422/';
const clients = {
  http: () => new Promise((resolve) => http.get(url, resolve).on('error', (err) => resolve(err.code))),
  fetch: () => fetch(url).catch((err) => err.message + ' ' + err.cause.code),
};
for (const [name, ask] of Object.entries(clients)) {
  const server = fork('server.mjs');
  const [child] = await once(server, 'message');
  const answer = ask();
  await once(server, 'message');
  server.kill();
  const late = new Promise((resolve) => setTimeout(resolve, 5000, 'waits').unref());
  console.log(name + ' ' + (await Promise.race([answer, late])));
  process.kill(child);
}`,
};
const KILLED_WITH_A_CHILD_NODE = 'http ECONNRESET\nfetch fetch failed UND_ERR_SOCKET\n';

test('a server killed during a request resets it, though its child lives on', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'killed-with-a-child',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(KILLED_WITH_A_CHILD))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    const run = await execLine(page, 'node main.mjs');
    expect(run.out.replaceAll('\r\n', '\n')).toBe(KILLED_WITH_A_CHILD_NODE);
    expect(run.exit).toBe(0);
  } finally {
    await closeOwner(page);
  }
});
