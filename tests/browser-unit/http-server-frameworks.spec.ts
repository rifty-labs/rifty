/**
 * Programs whose frameworks need Node's server object (options, timeouts, `'request'` listeners,
 * `req.connection`, `https.Server`) and its response (`_implicitHeader`, their own fields, a class
 * of their own on it), installed and run in the Workbench terminal. `EXPECTED` is the output of
 * Node 24.16.0 on the same files and lock.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { bootOwner, closeOwner, execLine, gotoHarness } from './fixtures.ts';

const EXPECTED = {
  'fastify.mjs': [
    '200 {"hello":"bob","ip":"127.0.0.1"}',
    '201 {"name":"a"}',
    `400 {"statusCode":400,"code":"FST_ERR_VALIDATION","error":"Bad Request","message":"body must have required property 'name'"}`,
    '404 {"message":"Route GET:/none not found","error":"Not Found","statusCode":404}',
    'closed true',
  ],
  'inject.mjs': [
    'fastify 201 ann {"made":"ann","host":"localhost:80"}',
    'fastify 200 chunked keep-alive one two',
    'fastify 404',
    'supertest 202 {"got":{"n":1}}',
  ],
  'middleware.mjs': [
    'this true',
    'GET /visits 201',
    '/visits 201 gzip 1',
    'GET /visits 201',
    '/visits 201 gzip 2',
    'GET /stream 200',
    '/stream 200 undefined ab',
    'GET /piped 200',
    '/piped 200 gzip piped',
    '/ 200 undefined <!doctype html><body><p>page</p></body>',
  ],
  'nest.mjs': [
    'ExpressAdapter 200 [{"name":"Tom"}] 404 {"message":"no cat","error":"Not Found","statusCode":404}',
    'FastifyAdapter 200 [{"name":"Tom"}] 404 {"message":"no cat","error":"Not Found","statusCode":404}',
  ],
  'clients-gone.mjs': ['left reads,waits', 'closed'],
  'disconnects.mjs': [
    'express left, 200 answers',
    'fastify left, 200 answers',
    'hono left, 200 answers',
    'yoga left, 200 {"data":{"answers":"yes"}}',
  ],
  'shutdown.mjs': ['quit 200 answered /quit', 'slow 200 answered /slow', 'exit, closed true'],
  'socketio.mjs': [
    'polling got hi',
    'websocket got hi',
    '200 page',
    'closed true',
    'exits at once true',
  ],
  'unref.mjs': ['answered true', 'closed', 'exit'],
  'ws-processes.mjs': [
    'no server ECONNREFUSED',
    'welcome /chat?room=1',
    'echo hey',
    'binary true 0102',
    'pong p',
    'client saw 4001 bye / server saw 4001 bye',
    'client killed: server saw 1006 ',
    'server killed: client saw 1006',
    'restarted welcome /chat?room=1',
    'busy server: welcome /chat?room=1',
    'server quit at the connection: client saw 1006',
  ],
};

const programs = new URL('./fixtures/http-servers/', import.meta.url);

test('Fastify, NestJS, socket.io, inject(), supertest, response middleware, an unref()ed server and `ws` between processes run as in Node', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const files = Object.fromEntries(
    readdirSync(programs).map((name) => [
      `/${name}`,
      readFileSync(new URL(name, programs), 'utf8'),
    ]),
  );
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-http-servers',
    persistence: 'ephemeral',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: 'http-servers',
      templateId: 'browser-unit:http-servers',
      files: {
        '/package.json': readFileSync(
          new URL('../registry-locks/bu-http-servers/package.json', import.meta.url),
          'utf8',
        ),
        ...registryLockFile('/package-lock.json', 'bu-http-servers'),
        ...files,
      },
      firstMaterialization: { kind: 'install' },
      entryPath: '/fastify.mjs',
    },
  });
  try {
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    for (const [name, lines] of Object.entries(EXPECTED)) {
      const run = await execLine(page, `node ${name}`);
      expect.soft({ name, exit: run.exit, out: run.out }).toEqual({
        name,
        exit: 0,
        out: `${lines.join('\n')}\n`,
      });
    }
  } finally {
    await closeOwner(page);
  }
});
