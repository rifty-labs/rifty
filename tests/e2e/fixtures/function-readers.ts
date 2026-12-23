/**
 * Five npm packages that read or write the global `Function` when they load (ADR-0641), used by one
 * program; its output is Node v24.16.0's (`no-coi/no-coi-function-readers.spec.ts` runs both).
 * The tree: `tests/registry-locks/e2e-function-readers`.
 */
export const FUNCTION_READERS_LOCK = 'e2e-function-readers';

// `zx` names its shell: without one it looks for `bash` on PATH, which rifty has not.
export const FUNCTION_READERS_PROGRAM = `import { createServer } from 'node:http';
import { Type } from '@sinclair/typebox';
import { TypeCompiler } from '@sinclair/typebox/compiler';
import { Elysia, t } from 'elysia';
import fetch, { Headers } from 'node-fetch';
import puppeteer from 'puppeteer-core';
import { $, minimist, quote } from 'zx';

const server = createServer((req, res) => res.end(req.url + ' ' + req.headers['x-a']));
await new Promise((done) => server.listen(0, done));
const url = 'http://localhost:' + server.address().port + '/a?b=1';
const reply = await fetch(url, { headers: new Headers({ 'x-a': 'sent' }) });
console.log('node-fetch', reply.status, await reply.text());
server.close();

$.shell = 'sh';
$.prefix = '';
$.quote = quote;
console.log('zx', minimist(['--x', '1']).x, (await $\`echo \${'ran'}\`).stdout.trim());

const check = TypeCompiler.Compile(Type.Object({ a: Type.Number() }));
console.log('typebox', check.Check({ a: 1 }), check.Check({ a: 'x' }));

const app = new Elysia().post('/p', ({ body }) => body, { body: t.Object({ n: t.Number() }) });
const post = (n) => app.handle(new Request('http://x/p', {
  method: 'POST',
  body: JSON.stringify({ n }),
  headers: { 'content-type': 'application/json' },
}));
console.log('elysia', await (await post(1)).text(), (await post('q')).status);

await puppeteer.launch({ executablePath: '/nope', userDataDir: 'profile' }).catch((e) => console.log('puppeteer', e.message));
`;

export const FUNCTION_READERS_OUTPUT = `node-fetch 200 /a?b=1 sent
zx 1 ran
typebox true false
elysia {"n":1} 422
puppeteer Browser was not found at the configured executablePath (/nope)
`;
