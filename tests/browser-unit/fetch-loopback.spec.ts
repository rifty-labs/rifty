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
