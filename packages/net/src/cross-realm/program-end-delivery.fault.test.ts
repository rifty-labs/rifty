/** #2388: a program that ends once its answer is out leaves no request open, its client's `received` still on its way. */
import { once } from 'node:events';
import { expect, it, onTestFinished, vi } from 'vitest';
import { openProgramNet } from '../builtins.ts';
import { createServer } from '../http/server.ts';
import { openHandles, portsHoldLoop } from '../port-registrations.ts';
import { requestSiblingRealm } from './loopback.ts';

let port = 19_700;
/** A program's server, asked once. Frames of these types stay on their way until `flush`, as to a busy page. */
const ask = async (types: string[], body: string | Buffer) => {
  const { postMessage, close } = BroadcastChannel.prototype;
  const held: { type: string; send: () => void }[] = [];
  let exchange = '';
  let chunks = 0;
  const closed: string[] = [];
  const post = vi.spyOn(BroadcastChannel.prototype, 'postMessage');
  const shut = vi.spyOn(BroadcastChannel.prototype, 'close');
  onTestFinished(() => {
    post.mockRestore();
    shut.mockRestore();
  });
  post.mockImplementation(function (this: BroadcastChannel, frame) {
    const { name } = this;
    const { type } = Object(frame) as { type?: string };
    if (type === 'chunk') chunks += 1;
    if (type === undefined || !types.includes(type)) return postMessage.call(this, frame);
    // Its own channel may be closed by then: the frame goes out on one of the same name.
    const send = () => {
      const channel = new BroadcastChannel(name);
      postMessage.call(channel, frame);
      close.call(channel);
    };
    exchange = name;
    held.push({ type, send });
  });
  shut.mockImplementation(function (this: BroadcastChannel) {
    closed.push(this.name);
    close.call(this);
  });
  const before = new Set(openHandles());
  const own = openProgramNet();
  const server = createServer((_req, res) => res.end(body));
  server.listen(++port);
  onTestFinished(() => void server.close());
  await once(server as never, 'listening');
  const response = await requestSiblingRealm(
    port,
    {
      url: `http://localhost:${port}/`,
      method: 'GET',
      headers: [],
      body: null,
      signal: new AbortController().signal,
    },
    30,
    new Error('refused'),
  );
  return {
    own,
    response,
    held: () => held.map(({ type }) => type),
    flush: () => {
      for (const { send } of held.splice(0)) send();
    },
    chunks: () => chunks,
    holdsLoop: () => portsHoldLoop(before),
    /** How many of the two sides closed the exchange whose frame is held. */
    sidesClosed: () => closed.filter((name) => name === exchange).length,
  };
};

// `own.end()` is what the no-COI Worker asks at the program's end: `true` retires its realm, `exit reset`.

it('an answer that is out, its `received` on its way: no request is open, and nothing waits on', async () => {
  const { own, response, held, holdsLoop, sidesClosed } = await ask(['received'], 'end');
  expect(await response.text()).toBe('end');
  await vi.waitFor(() => expect(held()).toEqual(['received']));
  expect(sidesClosed()).toBe(1);
  expect(own.end()).toBe(false);
  expect(holdsLoop()).toBe(false);
  // Before its 2 s: the program's end takes that timer with the program's own.
  await vi.waitFor(() => expect(sidesClosed()).toBe(2), { timeout: 1_000 });
});

it("an answer still on its way at the program's end reaches its client whole", async () => {
  const { own, response, held, flush, sidesClosed } = await ask(['chunk', 'end'], 'end');
  await vi.waitFor(() => expect(held()).toEqual(['chunk', 'end']));
  expect(own.end()).toBe(false);
  await vi.waitFor(() => expect(sidesClosed()).toBe(1));
  flush();
  expect(await response.text()).toBe('end');
});

it('an answer its client has yet to make room for is a request still open', async () => {
  const { own, response, chunks } = await ask([], Buffer.alloc(6 * 1024 * 1024));
  onTestFinished(() => response.body?.cancel());
  // The window, 2.5 MiB in pieces of 64 KiB.
  await vi.waitFor(() => expect(chunks()).toBeGreaterThanOrEqual(40));
  expect(own.end()).toBe(true);
});
