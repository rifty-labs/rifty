// `node main.mjs own`: the servers live in this process. `node main.mjs other`: in a child.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { Agent, createServer } from 'node:http';
import { PassThrough } from 'node:stream';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import Anthropic from '@anthropic-ai/sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createTRPCClient, httpBatchLink, httpBatchStreamLink, splitLink } from '@trpc/client';
import { streamText } from 'ai';
import axios from 'axios';
import { wrapper } from 'axios-cookiejar-support';
import FormData from 'form-data';
import OpenAI from 'openai';
import { CookieJar } from 'tough-cookie';

const other = process.argv[2] === 'other';
let child;
let close;
if (other) {
  child = fork('server.mjs');
  await once(child, 'message');
} else ({ close } = await import('./server.mjs'));

const base = 'http://localhost:3411';
const messages = [{ role: 'user', content: 'a' }];
const get = async (path) => (await fetch(base + path)).text();
/** First token, then the release of the rest: proves each arrives as it is sent. */
async function tokens(stream) {
  const got = [];
  for await (const token of stream) {
    if (!token) continue;
    got.push(token);
    if (got.length === 1) got.push(await get('/release'));
  }
  return got;
}
async function show(name, run) {
  try {
    console.log(name, JSON.stringify(await run()));
  } catch (e) {
    console.log(name, 'FAIL', e.name, e.message, e.cause?.code);
  }
}

await show('openai', async () => {
  const client = new OpenAI({ apiKey: 'key', baseURL: `${base}/v1` });
  const { choices } = await client.chat.completions.create({ model: 'x', messages });
  const seen = JSON.parse(await get('/seen'));
  const stream = await client.chat.completions.create({ model: 'x', messages, stream: true });
  const text = await tokens(
    (async function* () {
      for await (const chunk of stream) yield chunk.choices[0].delta.content;
    })(),
  );
  return [choices[0].message.content, seen, text];
});
await show('anthropic', async () => {
  const client = new Anthropic({ apiKey: 'key', baseURL: base });
  const ask = { model: 'x', max_tokens: 9, messages };
  const { content } = await client.messages.create(ask);
  const seen = JSON.parse(await get('/seen'));
  const stream = client.messages.stream(ask);
  const text = await tokens(
    (async function* () {
      for await (const event of stream)
        if (event.type === 'content_block_delta') yield event.delta.text;
    })(),
  );
  return [content[0].text, seen, text, (await stream.finalMessage()).stop_reason];
});
await show('ai', async () => {
  const provider = createOpenAICompatible({ name: 'm', baseURL: `${base}/v1`, apiKey: 'key' });
  return tokens(streamText({ model: provider('x'), prompt: 'a' }).textStream);
});
await show('trpc', async () => {
  const url = 'http://localhost:3412';
  const client = createTRPCClient({
    links: [
      splitLink({
        condition: ({ type }) => type === 'query',
        true: httpBatchStreamLink({ url }),
        false: httpBatchLink({ url }),
      }),
    ],
  });
  const batch = await Promise.all([client.hi.query('a'), client.hi.query('b')]);
  const bad = await client.hi.query(3).catch((e) => [e.name, e.data.code]);
  return [batch, await client.add.mutate({ a: 1 }), bad];
});
await show('mcp', async () => {
  const client = new Client({ name: 'c', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3413/mcp')));
  const { tools } = await client.listTools();
  const { content } = await client.callTool({ name: 'add', arguments: { a: 1, b: 2 } });
  await client.close();
  return [tools.map(({ name }) => name), content];
});
await show('axios', async () => {
  const client = axios.create({ baseURL: base });
  const { status, data, config } = await client.post('/v1/messages', { stream: false });
  const missing = await axios.get('http://localhost:3412/none').catch((e) => e);
  const streamed = await client.get('/cut', { responseType: 'stream' });
  const [first] = await once(streamed.data, 'data');
  streamed.data.destroy();
  return [
    config.adapter,
    [status, data.content],
    JSON.parse(await get('/seen')),
    [missing.name, missing.code, missing.response.status],
    String(first),
  ];
});
await show('axios with a family', async () => {
  const got = [];
  for (const family of [4, 6]) {
    const httpAgent = new Agent({ family, keepAlive: true });
    for (const options of [{ family }, { httpAgent }])
      got.push((await axios.post(`${base}/v1/messages`, { stream: false }, options)).status);
    httpAgent.destroy();
    const error = await axios.get('http://localhost:3499/', { family }).catch((e) => e);
    got.push(error.message);
  }
  return got;
});
// Express refuses a file it has not read: the connection ends, and the agent's next request goes out.
await show('axios refused early', async () => {
  const httpAgent = new Agent({ keepAlive: true, maxSockets: 1 });
  const client = axios.create({ baseURL: 'http://localhost:3415', httpAgent, timeout: 5000 });
  const file = new PassThrough();
  file.write('its first bytes');
  const refused = await client.post('/file', file).catch((e) => e);
  const next = await client.get('/');
  return [refused.response.status, refused.response.data, next.data];
});
await show('axios with a cookie jar', async () => {
  const server = createServer((req, res) =>
    res.setHeader('set-cookie', 'sid=1; Path=/').end(req.headers.cookie),
  );
  await once(server.listen(0), 'listening');
  const url = `http://localhost:${server.address().port}`;
  const client = wrapper(axios.create({ jar: new CookieJar() }));
  const seen = [];
  for (const path of ['/login', '/me', '/me']) seen.push((await client.get(url + path)).data);
  server.close();
  return seen;
});
// axios asks the form's length by `util.promisify(form.getLength).call(form)` and forgives its failure.
await show('axios with form-data', async () => {
  const server = createServer((req, res) => {
    let got = 0;
    req.on('data', (chunk) => {
      got += chunk.length;
    });
    req.on('end', () =>
      res.end(
        `${Number(req.headers['content-length']) === got} ${req.headers['transfer-encoding']}`,
      ),
    );
  });
  await once(server.listen(0), 'listening');
  const form = new FormData();
  form.append('text', 'value');
  form.append('file', Buffer.from('two'), 'b.txt');
  const { data } = await axios.post(`http://localhost:${server.address().port}`, form);
  server.close();
  return data;
});
if (other) {
  // The server's process dies with an answer half sent.
  const exit = once(child, 'exit');
  const reader = (await fetch(`${base}/cut`)).body.getReader();
  console.log('cut after', Buffer.from((await reader.read()).value).toString());
  child.kill('SIGKILL');
  await show('cut', () => reader.read());
  await exit;
  await show('gone', () => get('/seen'));
} else close();
await show('refused', () => fetch('http://localhost:3499/'));
