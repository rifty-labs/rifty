/**
 * A realm runs programs one after another beside the page's server (no-COI). The fault: that server's
 * answer stalls, from a request that came in during a program. In Node it is another process's socket.
 */
import { once } from 'node:events';
import { expect, it, onTestFinished, vi } from 'vitest';
import { openProgramNet } from './builtins.ts';
import { requestSiblingRealm } from './cross-realm/loopback.ts';
import http, { createServer, get } from './http/index.ts';
import { type Socket, createServer as createByteServer } from './net.ts';
import { handleNames } from './port-registrations.ts';
import { dispatchToPort } from './registry.ts';

let port = 19_480;
/** `/slow` sends its head and a part, then stalls until `release`. */
async function listening() {
  const held: (() => void)[] = [];
  const server = createServer((req, res) => {
    if (req.url !== '/slow') return void res.end('page');
    res.writeHead(200);
    res.write('head ');
    held.push(() => res.end('tail'));
  });
  const at = ++port;
  server.listen(at);
  await once(server as never, 'listening');
  onTestFinished(() => void server.close());
  const release = () => {
    for (const end of held.splice(0)) end();
  };
  return { port: at, release };
}
const url = (at: number, path = '/') => `http://localhost:${at}${path}`;

it("a stalled answer of the page's server holds no program and outlives its end", async () => {
  const page = await listening();
  const program = openProgramNet();
  const slow = await dispatchToPort(page.port, new Request(url(page.port, '/slow')));
  expect(handleNames()).toEqual([]);
  expect([program.holdLoop(), program.end()]).toEqual([false, false]);
  page.release();
  expect(await slow.text()).toBe('head tail');
  expect(await (await dispatchToPort(page.port, new Request(url(page.port)))).text()).toBe('page');
});

it('so does one asked for from another realm', async () => {
  const page = await listening();
  const program = openProgramNet();
  const slow = await requestSiblingRealm(
    page.port,
    {
      url: url(page.port, '/slow'),
      method: 'GET',
      headers: [],
      body: null,
      signal: new AbortController().signal,
    },
    30,
    new Error('refused'),
  );
  expect([program.holdLoop(), program.end()]).toEqual([false, false]);
  page.release();
  expect(await slow.text()).toBe('head tail');
});

it("the program's own server's stalled answer holds it, and is open at its end", async () => {
  const program = openProgramNet();
  const own = await listening();
  const slow = await dispatchToPort(own.port, new Request(url(own.port, '/slow')));
  expect(handleNames()).toEqual(['TCPSocketWrap', 'TCPServerWrap']);
  expect([program.holdLoop(), program.end()]).toEqual([true, true]);
  own.release();
  await slow.text();
});

/** Its socket is the program's, whoever serves it: `kept`, one an earlier request of it opened. */
it.each(['fresh', 'kept'])(
  "the program's own request to the page's server holds it until it is answered: a %s connection",
  async (connection) => {
    const page = await listening();
    const program = openProgramNet();
    const agent = new http.Agent({ keepAlive: connection === 'kept' });
    onTestFinished(() => agent.destroy());
    const ask = async (path: string) => {
      const asked = get({ port: page.port, path, agent });
      return ((await once(asked as never, 'response')) as [AsyncIterable<unknown>])[0];
    };
    const textOf = async (answer: AsyncIterable<unknown>) => {
      let text = '';
      for await (const chunk of answer) text += chunk;
      return text;
    };
    if (connection === 'kept') expect(await textOf(await ask('/'))).toBe('page');
    const slow = await ask('/slow');
    expect(program.holdLoop()).toBe(true);
    page.release();
    expect(await textOf(slow)).toBe('head tail');
    expect([program.holdLoop(), program.end()]).toEqual([false, false]);
  },
);

it("the program's own request the page's server has not answered is open at its end", async () => {
  const page = await listening();
  const program = openProgramNet();
  const asked = get({ port: page.port, path: '/slow', agent: false });
  const [answer] = (await once(asked as never, 'response')) as [{ resume(): void }];
  // Its listeners would run in the next program: only the realm's end stops them.
  expect(program.end()).toBe(true);
  page.release();
  answer.resume();
  await once(asked as never, 'close');
});

/** Another realm's client of `at`: what it read, once its connection closed. */
async function dial(at: number): Promise<string> {
  vi.resetModules();
  const { connect } = await import('./net.ts');
  const client = connect(at, '127.0.0.1');
  let text = '';
  client.on('data', (chunk: unknown) => {
    text += chunk;
  });
  await once(client as never, 'close');
  return text;
}

it.each(['before', 'during'])(
  "a connection to the page's byte server, made %s a program, is none of its",
  async (when) => {
    const server = createByteServer();
    server.listen(++port);
    onTestFinished(() => void server.close());
    const accepted = once(server as never, 'connection') as Promise<[Socket]>;
    let read = when === 'before' ? dial(port) : undefined;
    if (read) await accepted;
    const program = openProgramNet();
    read ??= dial(port);
    const [socket] = await accepted;
    expect([handleNames(), program.holdLoop(), program.end()]).toEqual([[], false, false]);
    socket.end('bytes');
    expect(await read).toBe('bytes');
  },
);
