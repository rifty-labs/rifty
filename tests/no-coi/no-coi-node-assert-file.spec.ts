import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from './fixtures/test.ts';

/**
 * `node-assert.js` (ADR-0640) is read for a program that loads `node:assert`, never for rifty's own
 * use: with the file missing, `fetch`, `http`, streams, `crypto` and the rest run as in Node.
 */
const root = process.cwd().replaceAll('\\', '/');

const files = {
  'fetch.cjs': `
const server = require('node:http').createServer((request, response) => {
  request.resume().on('end', () => response.setHeader('x-a', '1').end('hello'));
});
server.listen(0, async () => {
  const url = 'http://localhost:' + server.address().port;
  const form = new FormData();
  form.set('a', new Blob(['b']), 'b.txt');
  const response = await fetch(new Request(url, { method: 'POST', body: form }));
  console.log(response.status, response.headers.get('x-a'), await response.text());
  const clone = new Response('{"a":1}', { headers: new Headers({ b: 'c' }) }).clone();
  console.log(await clone.json(), [...clone.headers]);
  server.close();
});
`,
  'streams.cjs': `
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { createHash, randomBytes } = require('node:crypto');
const { gzipSync, gunzipSync } = require('node:zlib');
const upper = new Transform({ transform: (chunk, _, done) => done(null, String(chunk).toUpperCase()) });
let text = '';
upper.on('data', (chunk) => { text += chunk; });
pipeline(Readable.from(['a', 'b']), upper).then(async () => {
  console.log(text, createHash('sha256').update(text).digest('hex'), randomBytes(4).length);
  console.log(String(gunzipSync(gzipSync(text))));
  for await (const line of require('node:readline').createInterface({ input: Readable.from(['x\\ny\\n']) })) console.log(line);
});
`,
  // The test runner asks for the file: `node:test` loads `node:assert` in Node too, its reporters' colours are in it here.
  'all.cjs': `
const ids = require('node:module').builtinModules.filter((id) => !/^(node:)?assert|^node:test/.test(id));
const loaded = ids.filter((id) => { try { return require(id); } catch { return false; } });
console.log(loaded.length > 40);
`,
  'runner.cjs': `
console.log(typeof require('node:test').it, typeof require('node:test/reporters').tap);
`,
  'assert.cjs': `
try { require('node:assert').equal(1, 2); } catch (error) { console.log(error.message); }
`,
};

async function nodeStdout(name: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-no-coi-assert-'));
  try {
    for (const [file, source] of Object.entries(files)) writeFileSync(join(dir, file), source);
    const env = { ...process.env, FORCE_COLOR: '0' };
    return (await promisify(execFile)(process.execPath, [name], { cwd: dir, env })).stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a program that loads no node:assert runs without node-assert.js', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'route() does not see worker requests on this engine');
  const requests: string[] = [];
  let served = false;
  await page.context().route('**/node-assert.js', (route) => {
    requests.push(route.request().url());
    return served ? route.continue() : route.fulfill({ status: 404, body: 'none' });
  });
  await page.goto('/no-coi-harness.html');
  const run = (name: string) =>
    page.evaluate(
      async ({ root, files, name }) => {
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
          for (const [file, source] of Object.entries(files))
            await sandbox.fs.writeFile(`/app/${file}`, source);
          return await sandbox.project({ root: '/app' }).run(`node ${name}`).completion;
        } finally {
          await sandbox.dispose();
        }
      },
      { root, files, name },
    );
  for (const name of ['fetch.cjs', 'streams.cjs', 'all.cjs']) {
    expect(await run(name)).toMatchObject({ exitCode: 0, stdout: await nodeStdout(name) });
    expect(requests, name).toEqual([]);
  }
  served = true;
  for (const name of ['assert.cjs', 'runner.cjs']) {
    requests.length = 0;
    expect(await run(name)).toMatchObject({ exitCode: 0, stdout: await nodeStdout(name) });
    expect(requests, name).toHaveLength(1);
  }
});
