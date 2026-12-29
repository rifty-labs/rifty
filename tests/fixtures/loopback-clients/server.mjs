// An LLM API mock (OpenAI and Anthropic wire format, SSE), a tRPC server and an MCP server.
import { createServer } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { initTRPC } from '@trpc/server';
import { createHTTPServer } from '@trpc/server/adapters/standalone';
import express from 'express'; // The MCP SDK's own.
import { z } from 'zod';

const listen = (server, port) => new Promise((resolve) => server.listen(port, resolve));
const usage = { prompt_tokens: 1, completion_tokens: 3, total_tokens: 4 };
const openai = (choice) => ({
  id: 'c',
  created: 1,
  model: 'x',
  choices: [{ index: 0, ...choice }],
});
const message = (content) => ({
  id: 'm',
  type: 'message',
  role: 'assistant',
  model: 'x',
  content,
  stop_reason: content.length ? 'end_turn' : null,
  stop_sequence: null,
  usage: { input_tokens: 1, output_tokens: content.length },
});

/** What the server saw of the client: SDKs identify themselves, auth travels. */
let seen;
let releaseStream;
const llm = createServer(async (req, res) => {
  let text = '';
  for await (const chunk of req) text += chunk;
  if (req.url === '/seen') return res.end(JSON.stringify(seen));
  if (req.url === '/release') return res.end(String(releaseStream?.()));
  if (req.url === '/cut') return res.write('first');
  const { stream } = JSON.parse(text);
  const anthropic = req.url.endsWith('/messages');
  const agent = req.headers['user-agent'].replace(/[\s/].*/, '');
  seen = {
    agent,
    auth: req.headers.authorization ?? req.headers['x-api-key'],
    length: text.length,
  };
  if (!stream) {
    res.setHeader('content-type', 'application/json');
    return res.end(
      JSON.stringify(
        anthropic
          ? message([{ type: 'text', text: 'hi' }])
          : {
              object: 'chat.completion',
              usage,
              ...openai({ message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }),
            },
      ),
    );
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (data) =>
    res.write(`${data.type ? `event: ${data.type}\n` : ''}data: ${JSON.stringify(data)}\n\n`);
  const token = (text) =>
    send(
      anthropic
        ? { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }
        : {
            object: 'chat.completion.chunk',
            ...openai({ delta: { content: text }, finish_reason: null }),
          },
    );
  if (anthropic) {
    send({ type: 'message_start', message: message([]) });
    send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
  }
  token('one ');
  // The rest only after the client has the first token and says so: a buffered answer hangs here.
  await new Promise((resolve) => {
    releaseStream = () => {
      releaseStream = undefined;
      resolve();
      return 'released';
    };
  });
  token('two ');
  token('three');
  if (anthropic) {
    send({ type: 'content_block_stop', index: 0 });
    send({
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 3 },
    });
    send({ type: 'message_stop' });
  } else {
    send({ object: 'chat.completion.chunk', ...openai({ delta: {}, finish_reason: 'stop' }) });
    res.write('data: [DONE]\n\n');
  }
  res.end();
});

const t = initTRPC.create();
const trpc = createHTTPServer({
  router: t.router({
    hi: t.procedure.input(z.string()).query(({ input }) => `hi ${input}`),
    add: t.procedure.input(z.object({ a: z.number() })).mutation(({ input }) => input.a + 1),
  }),
});

const mcp = createServer(async (req, res) => {
  const server = new McpServer({ name: 'h', version: '1.0.0' });
  server.registerTool(
    'add',
    { description: 'adds', inputSchema: { a: z.number(), b: z.number() } },
    async ({ a, b }) => ({ content: [{ type: 'text', text: String(a + b) }] }),
  );
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => transport.close());
  await server.connect(transport);
  await transport.handleRequest(req, res);
});

const app = express();
app.post('/file', (_req, res) => res.status(413).send('too large'));
app.get('/', (_req, res) => res.send('page'));
const site = createServer({ keepAliveTimeout: 100, keepAliveTimeoutBuffer: 0 }, app);

await Promise.all([listen(llm, 3411), listen(trpc, 3412), listen(mcp, 3413), listen(site, 3415)]);
export const close = () => {
  for (const server of [llm, trpc, mcp, site]) server.close();
};
process.send?.('up');
