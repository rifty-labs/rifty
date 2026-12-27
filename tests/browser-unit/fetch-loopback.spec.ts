import { expect, test } from '@playwright/test';
import { loopbackClients } from '../fixtures/loopback-clients.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  execLineKeys,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

// COI Workbench terminal: SDKs call the project's own servers with `fetch` (ADR-0676).
test('openai, anthropic, ai, trpc, mcp and axios reach servers of the project as in Node', async ({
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
    // A chat in the preview: the model's next word leaves only once the page has read the first.
    const words = await page.evaluate(async (url) => {
      const fixture = await import(/* @vite-ignore */ url);
      const terminal = fixture.currentProject().terminals.open();
      terminal.run('node chat.mjs');
      await new Promise<void>((resolve) =>
        terminal.attach((chunk: string) => chunk.includes('chat is up') && resolve()),
      );
      const frame = document.createElement('iframe');
      frame.src = '/preview/3414/';
      const loaded = new Promise((resolve) => frame.addEventListener('load', resolve));
      document.body.append(frame);
      await loaded;
      const view = frame.contentWindow as Window & typeof globalThis;
      const { body } = await view.fetch('/chat', { method: 'POST' });
      const reader = (body as ReadableStream<Uint8Array>).getReader();
      const got: string[] = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return got;
        for (const [, word] of new TextDecoder().decode(value).matchAll(/"delta":"([^"]*)"/g)) {
          got.push(word as string);
          if (got.length === 1) got.push(await (await view.fetch('/release')).text());
        }
      }
    }, sealedWorkbenchFixtureUrl);
    expect(words).toEqual(['one ', 'released', 'two ', 'three']);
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

// The Worker's thread, and with it the locks that tell of its death, goes 2 s after `exit()`.
const LEAVES = {
  'main.mjs': `import { fork } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
for (const api of ['http', 'fetch']) {
  const client = fork('leaves.mjs', [api]);
  let over;
  const told = new Promise((resolve) => { over = resolve; });
  const server = http.createServer((_req, res) => {
    res.on('close', () => over('closed'));
    client.send('leave');
  });
  server.listen(3424, () => client.send('up'));
  await once(client, 'exit');
  const left = Date.now();
  console.log(api, await told, Date.now() - left < 1000 ? 'at once' : 'late');
  server.close();
}`,
  'leaves.mjs': `import http from 'node:http';
process.on('message', (message) => {
  if (message === 'leave') return process.exit();
  if (process.argv[2] === 'http') http.get({ port: 3424 }).on('error', () => {});
  else fetch('http://localhost:3424/').catch(() => {});
});`,
};
const LEAVES_NODE = 'http closed at once\nfetch closed at once\n';

test('a server hears of its client’s process.exit() at once, as in Node', async ({ page }) => {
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

// What one side sent before its `process.exit()` reaches a reader that comes later: 0.7 s, or 3 s, past
// the end of the thread itself.
const GIVEN = {
  'main.mjs': `import { fork } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
const read = async (body) => {
  let got = 0;
  try {
    for await (const chunk of body) got += chunk.length;
  } catch (err) {
    return got + ' ' + (err.cause?.code ?? err.code);
  }
  return got + ' whole';
};
const upload = async (api, wait) => {
  let done;
  const over = new Promise((resolve) => { done = resolve; });
  const server = http.createServer(async (req) => {
    await sleep(wait);
    let got = 0; // As express.json(): 'data', not an iterator.
    req.on('data', (chunk) => { got += chunk.length; });
    req.on('end', () => done(got + ' whole')).on('error', (err) => done(got + ' ' + err.code));
  });
  await once(server.listen(0), 'listening');
  fork('exits.mjs', ['upload', api, String(server.address().port)]);
  const got = await over;
  server.close();
  return got;
};
const reply = async (api, mode, wait = 0) => {
  const [port] = await once(fork('exits.mjs', [mode]), 'message');
  try {
    const res = api === 'http'
      ? await new Promise((resolve, reject) => http.get({ port, agent: false }, resolve).on('error', reject))
      : await fetch('http://localhost:' + port);
    if (wait) await sleep(wait);
    return await read(api === 'http' ? res : res.body);
  } catch (err) {
    return 'none ' + (err.cause?.code ?? err.code);
  }
};
const rows = ['http', 'fetch'].flatMap((api) => [
  [api + ' upload', () => upload(api, 700)],
  [api + ' upload, late', () => upload(api, 3000)],
  [api + ' part', () => reply(api, 'part', 700)],
  [api + ' part, late', () => reply(api, 'part', 3000)],
  ...['end', 'finish', 'close'].map((mode) => [api + ' ' + mode, () => reply(api, mode)]),
]);
for (const [name, run] of rows) console.log(name + ':', await run());`,
  'exits.mjs': `import http from 'node:http';
const [, , mode, api, port] = process.argv;
const exit = () => process.exit();
const body = Buffer.alloc(600 * 1024, 97);
if (mode === 'upload') {
  const url = 'http://localhost:' + port;
  if (api === 'http') http.request(url, { method: 'POST' }).on('error', () => {}).end(body);
  else fetch(url, { method: 'POST', body }).catch(() => {});
  setTimeout(exit, 300);
} else {
  const server = http.createServer((_req, res) => {
    if (mode === 'end') return res.end(body, exit);
    if (mode !== 'part') return res.on(mode, exit).end(body);
    for (let i = 0; i < 20; i++) res.write(body.subarray(0, 30 * 1024));
    setTimeout(exit, 100);
  });
  server.listen(0, () => process.send(server.address().port));
}`,
};
const GIVEN_NODE = `http upload: 614400 whole
http upload, late: 614400 whole
http part: 614400 ECONNRESET
http part, late: 614400 ECONNRESET
http end: 614400 whole
http finish: 614400 whole
http close: 614400 whole
fetch upload: 614400 whole
fetch upload, late: 614400 whole
fetch part: 614400 UND_ERR_SOCKET
fetch part, late: 614400 UND_ERR_SOCKET
fetch end: 614400 whole
fetch finish: 614400 whole
fetch close: 614400 whole
`;

test('what a program sent before process.exit() is read to its end, as in Node', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'given',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(GIVEN))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    const run = await execLine(page, 'node main.mjs');
    expect(run.out.replaceAll('\r\n', '\n')).toBe(GIVEN_NODE);
    expect(run.exit).toBe(0);
  } finally {
    await closeOwner(page);
  }
});
