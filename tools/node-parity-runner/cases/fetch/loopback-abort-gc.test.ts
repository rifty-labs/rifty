/**
 * A fetch to a project server keeps its abort across a GC, as Node's socket keeps undici's request
 * (#1636). The caller's signal reaches undici's Request only weakly; an exchange waiting on the
 * guest alone (an upload that stalls) had nothing else, so the abort went and the process stayed.
 * The GC runs when the upload stalls, both sides with `--expose-gc`. Outside: `outside-redirect.test.ts`.
 */
import { type Server, createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { setFlagsFromString } from 'node:v8';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';
import type { ParityCase } from '../../src/types.ts';

// V8's flags are the process's: the case Worker's realm gets `gc` too.
setFlagsFromString('--expose-gc');

/**
 * One core beside 8 busy loops: Node's run 1.5-4.4 s, rifty's 22-38 s, nearly all the case Worker's
 * bundle (built once per runner process, `outside-redirect.test.ts`). The drain, 6 full GCs of that
 * Worker: 0.42-0.47 s free, 0.90-0.96 s beside 4 loops, 1.39-1.65 s beside 8, past the default 1 s.
 * A lost abort never drains: 5 s is where it reds.
 */
vi.setConfig({ testTimeout: 60_000 });

let server: Server;
let outside: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    req.resume();
    req.on('end', () => res.end('dest'));
  });
  const address = Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .find((info) => info.family === 'IPv4' && !info.internal)?.address;
  if (address === undefined) throw new Error('no non-loopback IPv4 interface');
  await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve));
  outside = `http://${address}:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const program = (): ParityCase => ({
  kind: 'http',
  nodeFetch: true,
  drainCapMs: 5_000,
  code: `
    const http = require('node:http');
    const { setImmediate } = require('node:timers/promises');
    const server = http.createServer((req, res) => {
      if (req.url === '/out') return void res.writeHead(307, { location: ${JSON.stringify(outside)} + '/dest' }).end();
      if (req.url === '/done') return void res.end('done');
    });
    const collect = async () => {
      for (let i = 0; i < 2; i++) {
        await setImmediate();
        gc();
      }
      await setImmediate();
    };
    server.listen(0, async () => {
      const base = 'http://localhost:' + server.address().port;
      console.log(typeof gc);
      // Redirected outside, stalled after its first byte; stalled before any, to the project's server.
      for (const [path, stalled] of [['/out', 2], ['/here', 1]]) {
        const ac = new AbortController();
        let streams = 0;
        const body = new Blob(['12']);
        body.stream = () => {
          const n = ++streams;
          return new ReadableStream(
            {
              start: (c) => path === '/out' && c.enqueue(Buffer.from('1')),
              pull: () => void (n === stalled && collect().then(() => ac.abort())),
            },
            { highWaterMark: 0 },
          );
        };
        await fetch(base + path, { method: 'POST', body, signal: ac.signal }).then(
          (answer) => console.log(path, answer.status),
          (error) => console.log(path, error.name),
        );
      }
      // Let go at the end: the Request is collected.
      const descriptor = Object.getOwnPropertyDescriptor(Request.prototype, 'signal');
      let request;
      Object.defineProperty(Request.prototype, 'signal', {
        ...descriptor,
        get() {
          request ??= new WeakRef(this);
          return descriptor.get.call(this);
        },
      });
      const text = await fetch(base + '/done', { signal: new AbortController().signal }).then((r) => r.text());
      Object.defineProperty(Request.prototype, 'signal', descriptor);
      await collect();
      console.log('/done', text, request.deref() === undefined);
      server.close();
    });
  `,
});

it('an aborted loopback upload ends after a GC, as in Node', async () => {
  const before = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = [before, '--expose-gc'].filter(Boolean).join(' ');
  let node: string;
  try {
    node = await runInNode(program());
  } finally {
    if (before === undefined) Reflect.deleteProperty(process.env, 'NODE_OPTIONS');
    else process.env.NODE_OPTIONS = before;
  }
  expect(node).toBe('function\n/out AbortError\n/here AbortError\n/done done true\n');
  expect(await runInRifty(program())).toEqual(node);
});
