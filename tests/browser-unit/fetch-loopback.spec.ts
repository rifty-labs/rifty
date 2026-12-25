import { expect, test } from '@playwright/test';
import { loopbackClients } from '../fixtures/loopback-clients.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  execLineKeys,
  gotoHarness,
  writeOwnerFile,
} from './fixtures.ts';

// COI Workbench terminal: SDKs call the project's own servers with `fetch` (ADR-0676).
test('openai, anthropic, ai, trpc and mcp reach servers of the project as in Node', async ({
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

// Ctrl-C ends the parent; its child caught the signal and lives on, and with it the parent's Worker.
const DEAD_PARENT = {
  'parent.mjs': `import { fork } from 'node:child_process';
import http from 'node:http';
const child = fork('child.mjs');
let accepted = 0;
const server = http.createServer(() => {
  if (++accepted === 2 && process.argv[2] === 'closed') server.close();
  child.send('asked');
}).listen(3422, () => child.send('up'));
child.on('message', () => http.get({ port: 3423 }).on('error', () => {}));`,
  'child.mjs': `import http from 'node:http';
const seen = [];
const see = (line) => {
  seen.push(line);
  if (seen.length === 3) done();
};
const done = () => {
  console.log(seen.sort().join(', '));
  process.exit();
};
process.on('SIGINT', () => setTimeout(done, 5000));
const url = 'http://localhost:3422/';
let asked = 0;
const accepted = () => ++asked === 3 && console.log('ready');
http.createServer((req, res) => {
  res.on('close', () => see('client left'));
  accepted();
}).listen(3423, () => process.send('up'));
process.on('message', (message) => {
  if (message === 'asked') return accepted();
  http.get(url).on('error', (err) => see('http ' + err.code));
  fetch(url).catch((err) => see('fetch ' + err.cause.code));
});`,
};
const DEAD_PARENT_NODE = 'client left, fetch UND_ERR_SOCKET, http ECONNRESET';

test('the connections of a program dead of Ctrl-C end, though its child lives on', async ({
  page,
}) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'dead-parent',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(DEAD_PARENT))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    for (const port of ['open', 'closed']) {
      const line = `node parent.mjs ${port}`;
      const run = await execLineKeys(page, line, [{ after: 'ready', key: '\x03' }]);
      expect(run.out, line).toContain(DEAD_PARENT_NODE);
    }
  } finally {
    await closeOwner(page);
  }
});

// The Worker's thread, and with it the locks that tell of its death, goes seconds after `exit()`.
const LEAVES = {
  'main.mjs': `import { fork } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
for (const mode of ['client http', 'client fetch', 'server http', 'server fetch']) {
  const [role, api] = mode.split(' ');
  const other = fork('leaves.mjs', [role, api]);
  let over;
  const told = new Promise((resolve) => { over = resolve; });
  const server = http.createServer((_req, res) => {
    res.on('close', () => over('closed'));
    other.send('leave');
  });
  if (role === 'client') {
    server.listen(3424, () => other.send('up'));
  } else {
    await once(other, 'message');
    if (api === 'http') http.get({ port: 3425 }).on('error', (err) => over(err.code));
    else fetch('http://localhost:3425/').catch((err) => over(err.cause.code));
  }
  await once(other, 'exit');
  const left = Date.now();
  console.log(mode, await told, Date.now() - left < 1000 ? 'at once' : 'late');
  server.close();
}`,
  'leaves.mjs': `import http from 'node:http';
const [, , role, api] = process.argv;
if (role === 'server')
  http.createServer(() => setTimeout(process.exit, 100)).listen(3425, () => process.send('up'));
process.on('message', (message) => {
  if (message === 'leave') return process.exit();
  if (api === 'http') http.get({ port: 3424 }).on('error', () => {});
  else fetch('http://localhost:3424/').catch(() => {});
});`,
};
const LEAVES_NODE = `client http closed at once
client fetch closed at once
server http ECONNRESET at once
server fetch UND_ERR_SOCKET at once
`;

test('process.exit() ends the open requests of its program at once, as in Node', async ({
  page,
}) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'leaves',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(LEAVES))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    const run = await execLine(page, 'node main.mjs');
    expect(run.out.replaceAll('\r\n', '\n')).toBe(LEAVES_NODE);
    expect(run.exit).toBe(0);
  } finally {
    await closeOwner(page);
  }
});
