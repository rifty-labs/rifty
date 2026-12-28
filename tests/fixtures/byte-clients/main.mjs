import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import { REST, Routes } from 'discord.js';
import * as undici8 from 'undici';
import * as undici6 from 'undici6';
import * as undici7 from 'undici7';

const other = process.argv[2] === 'other';
let child;
let port;
if (other) {
  child = fork('server.mjs');
  [port] = await once(child, 'message');
} else {
  const { server } = await import('./server.mjs');
  await new Promise((resolve) => server.listen(0, resolve));
  port = server.address().port;
  child = { kill: () => server.close() };
}
const origin = `http://localhost:${port}`;
const say = (name, ...values) => console.log(name, ...values.map((v) => JSON.stringify(v)));
const failure = async (run) => {
  try {
    return ['no error', await run()];
  } catch (error) {
    const { code, message } = error.cause ?? error;
    return [error.name, code, message.replaceAll(port, 'PORT')];
  }
};

for (const [version, { Agent, MockAgent, fetch, request, stream }] of Object.entries({
  6: undici6,
  7: undici7,
  8: undici8,
})) {
  const agent = new Agent({ connections: 1 });
  let connects = 0;
  agent.on('connect', () => connects++);
  const ask = (path, options) => request(origin + path, { dispatcher: agent, ...options });
  say(`undici ${version}`);

  const { statusCode, headers, body } = await ask('/json?a=1', { headers: { 'x-id': '1' } });
  say('  request', statusCode, headers['content-type'], await body.json());
  const posted = await ask('/echo', { method: 'POST', body: JSON.stringify({ hello: 'мир' }) });
  say('  post', await posted.body.json());
  const parts = Readable.from(
    (async function* () {
      yield 'one ';
      yield 'two ';
      yield 'three';
    })(),
  );
  const streamed = await ask('/echo', { method: 'POST', body: parts });
  say('  stream up', await streamed.body.text());
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of (await ask('/big')).body) {
    hash.update(chunk);
    size += chunk.length;
  }
  say('  big', size, hash.digest('hex').slice(0, 12));
  say('  connections', connects);
  let piped = '';
  await stream(`${origin}/json`, { method: 'GET', dispatcher: agent }, () =>
    new PassThrough().on('data', (chunk) => {
      piped += chunk;
    }),
  );
  say('  stream', JSON.parse(piped).method);

  const fetched = await fetch(`${origin}/echo`, { method: 'PUT', body: 'x', dispatcher: agent });
  say('  its fetch', fetched.status, await fetched.text());
  const packed = await fetch(`${origin}/br`, { dispatcher: agent });
  const unpacked = await packed.text();
  say(
    '  its fetch, br',
    packed.headers.get('content-encoding'),
    unpacked.length,
    unpacked.slice(0, 7),
  );
  say('  its fetch, its own agent', await (await fetch(`${origin}/json`)).json());

  const controller = new AbortController();
  const open = await ask('/open', { signal: controller.signal });
  for await (const chunk of open.body.on('error', () => {})) {
    say('  open', String(chunk));
    controller.abort();
    break;
  }
  say('  drop', ...(await failure(() => ask('/drop'))));
  say('  cut', ...(await failure(async () => (await ask('/cut')).body.text())));
  say('  nobody', ...(await failure(() => request('http://127.0.0.1:1/', { dispatcher: agent }))));
  await agent.close();

  const mock = new MockAgent();
  mock.disableNetConnect();
  mock.get('http://mocked.test').intercept({ path: '/a' }).reply(201, { mocked: true });
  const mocked = await request('http://mocked.test/a', { dispatcher: mock });
  say('  mock', mocked.statusCode, await mocked.body.json());
  await mock.close();
}
say('left', await (await fetch(`${origin}/left`)).json());

// Node's own fetch, through an agent of the program: given with the call, then for all.
const own = new undici7.Agent();
say('fetch, dispatcher', await (await fetch(`${origin}/json`, { dispatcher: own })).json());
undici7.setGlobalDispatcher(own);
say('fetch, global dispatcher', await (await fetch(`${origin}/json`)).json());

const rest = new REST({ version: '10', api: origin }).setToken('token');
say('discord.js get', await rest.get(Routes.user()));
const channel = Routes.channelMessages('1');
say('discord.js post', await rest.post(channel, { body: { content: 'hi' }, reason: 'why' }));
say(
  'discord.js error',
  ...(await failure(() => rest.post(channel, { body: { content: 'too much' } }))),
);

await own.close();
child.kill();
