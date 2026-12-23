/**
 * Three npm packages that need `AsyncLocalStorage` across `await` (ADR-0636), used by one program;
 * its output is Node v24.16.0's (`no-coi/no-coi-async-local-storage.spec.ts` runs both).
 * The tree: `tests/registry-locks/e2e-async-local-storage`.
 */
export const ASYNC_LOCAL_STORAGE_LOCK = 'e2e-async-local-storage';

export const ASYNC_LOCAL_STORAGE_PROGRAM = `import { AsyncLocalStorage } from 'node:async_hooks';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { PassThrough } from 'node:stream';
import { checkbox, input } from '@inquirer/prompts';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, NodeTracerProvider, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-node';
import express from 'express';

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const keys = (...typed) => {
  const io = { input: new PassThrough(), output: new PassThrough() };
  io.output.resume();
  typed.forEach((key, i) => setTimeout(() => io.input.write(key), 100 * (i + 1)));
  return io;
};
const choices = [{ value: 'a' }, { value: 'b' }];
console.log('checkbox', await checkbox({ message: 'pick', choices }, keys(' ', '\\r')));
const validate = async (text) => { await wait(1); return text.length > 2 || 'short'; };
console.log('input', await input({ message: 'name', validate }, keys('x', '\\r', 'yz', '\\r')));

const spans = new InMemorySpanExporter();
new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(spans)] }).register();
const tracer = trace.getTracer('t');
await Promise.all([1, 2, 3].map((n) => tracer.startActiveSpan('outer' + n, async (outer) => {
  await wait(5 - n);
  await tracer.startActiveSpan('inner' + n, async (inner) => { await 0; inner.end(); });
  outer.end();
})));
const done = spans.getFinishedSpans();
const names = new Map(done.map((span) => [span.spanContext().spanId, span.name]));
console.log('spans', done.map((s) => s.name + '<' + (names.get(s.parentSpanContext?.spanId) ?? '')).sort().join(' '));

const store = new AsyncLocalStorage();
const app = express();
app.use((req, res, next) => store.run(req.get('x-id'), next));
app.use(express.json());
const service = async () => {
  await wait(Math.random() * 5);
  await readFile('package.json');
  try { await Promise.reject(1); } catch {}
  return store.getStore();
};
app.post('/work', async (req, res) => res.json([await service(), ...(await Promise.all([service(), service()])), req.body.id]));
app.get('/fail', async () => { await service(); throw new Error('failed'); });
app.use((error, req, res, next) => res.status(500).send(error.message + ' ' + store.getStore()));
const server = app.listen(0);
await new Promise((ready) => server.on('listening', ready));
const ask = (method, path, id) => new Promise((resolve, reject) => {
  const headers = { 'x-id': id, 'content-type': 'application/json' };
  const req = http.request({ port: server.address().port, method, path, headers }, (res) => {
    let text = '';
    res.on('data', (chunk) => { text += chunk; }).on('end', () => resolve(text));
  });
  req.on('error', reject).end(method === 'POST' ? JSON.stringify({ id }) : undefined);
});
const ids = Array.from({ length: 40 }, (_, i) => 'r' + i);
const replies = await Promise.all(ids.map((id) => ask('POST', '/work', id)));
console.log('requests', replies.length, 'wrong', replies.filter((r, i) => JSON.parse(r).some((x) => x !== ids[i])).length);
console.log(await ask('GET', '/fail', 'r-last'), '/', store.getStore());
server.close();
`;

/** Two prompts in a row, answered at the keyboard. */
export const PROMPTS_PROGRAM = `import { AsyncLocalStorage } from 'node:async_hooks';
import { input, select } from '@inquirer/prompts';

const store = new AsyncLocalStorage();
await store.run('kept', async () => {
  const name = await input({ message: 'name?' });
  const color = await select({ message: 'color?', choices: [{ value: 'red' }, { value: 'blue' }] });
  console.log('ANSWERED', name, color, store.getStore());
});
`;

export const ASYNC_LOCAL_STORAGE_OUTPUT = `checkbox [ 'a' ]
input xyz
spans inner1<outer1 inner2<outer2 inner3<outer3 outer1< outer2< outer3<
requests 40 wrong 0
failed r-last / undefined
`;
