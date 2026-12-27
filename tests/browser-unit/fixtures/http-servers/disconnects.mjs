import { spawn } from 'node:child_process';
import http from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import { serve } from '@hono/node-server';
import express from 'express';
import fastify from 'fastify';
import { createSchema, createYoga } from 'graphql-yoga';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';

/** A closed tab: a client leaves an open event stream, and the server goes on answering others. */
const [, self, streamUrl] = process.argv;
if (streamUrl !== undefined) {
  const headers = { accept: 'text/event-stream' };
  http.get(streamUrl, { headers }, (res) => res.once('data', () => process.exit(0)));
} else {
  let left;
  const later = () => new Promise((resolve) => setTimeout(resolve, 20));
  const servers = {
    express: (port) => {
      const app = express();
      app.get('/', (_req, res) => res.send('answers'));
      app.get('/stream', (req, res) => {
        res.type('text/event-stream').write('data: 1\n\n');
        req.on('close', left);
      });
      return new Promise((up) => {
        const server = app.listen(port, () => up(server));
      });
    },
    fastify: async (port) => {
      const app = fastify();
      app.get('/', async () => 'answers');
      app.get('/stream', (request, reply) => {
        reply.hijack();
        reply.raw.writeHead(200, { 'content-type': 'text/event-stream' }).write('data: 1\n\n');
        request.raw.on('close', left);
      });
      await app.listen({ port });
      return app.server;
    },
    hono: (port) => {
      const app = new Hono();
      app.get('/', (c) => c.text('answers'));
      app.get('/stream', (c) =>
        streamSSE(c, async (stream) => {
          stream.onAbort(left);
          while (!stream.aborted) {
            await stream.writeSSE({ data: '1' });
            await later();
          }
        }),
      );
      return new Promise((up) => {
        const server = serve({ fetch: app.fetch, port }, () => up(server));
      });
    },
    yoga: (port) => {
      const ticks = async function* () {
        try {
          for (let n = 0; ; n++) {
            yield { ticks: n };
            await later();
          }
        } finally {
          left();
        }
      };
      // A resolver waits, no longer than its client: the signal is a Proxy of yoga's.
      const answers = async (_parent, _args, { request: { signal } }) => {
        const either = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
        await wait(1, null, { signal });
        await wait(1, null, { signal: either });
        return either.aborted ? 'late' : 'yes';
      };
      const schema = createSchema({
        typeDefs: 'type Query { answers: String } type Subscription { ticks: Int }',
        resolvers: {
          Query: { answers },
          Subscription: { ticks: { subscribe: ticks } },
        },
      });
      const server = http.createServer(createYoga({ schema, logging: false }));
      return new Promise((up) => server.listen(port, () => up(server)));
    },
  };
  const paths = {
    yoga: ['/graphql?query=subscription{ticks}', '/graphql?query={answers}'],
  };
  let port = 4400;
  for (const [name, start] of Object.entries(servers)) {
    const server = await start(++port);
    const [stream, page] = paths[name] ?? ['/stream', '/'];
    const gone = new Promise((resolve) => {
      left = resolve;
    });
    spawn(process.execPath, [self, `http://localhost:${port}${stream}`], { stdio: 'inherit' });
    await gone;
    const answer = await fetch(`http://localhost:${port}${page}`);
    console.log(`${name} left, ${answer.status} ${await answer.text()}`);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
