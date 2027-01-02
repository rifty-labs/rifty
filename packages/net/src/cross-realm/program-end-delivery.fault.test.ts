/** #2388: a program that ends once its answer is out leaves no request open, its client's `received` still on its way. */
import { once } from 'node:events';
import { createPortTable, realmRecord } from '@riftydev/io';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { openProgramNet } from '../builtins.ts';
import { createServer } from '../http/server.ts';
import { openHandles, portsHoldLoop } from '../port-registrations.ts';
import { requestSiblingRealm } from './loopback.ts';

const TABLE = Symbol.for('rifty.host.port-table.v1');
afterEach(() => Reflect.deleteProperty(realmRecord, TABLE));

it('`res.end(x, () => process.exit())`: at its end no request is left open and nothing holds the loop', async () => {
  createPortTable();
  const port = 19_700;
  const { postMessage } = BroadcastChannel.prototype;
  // The client's ack comes after the program's end: the order of a busy page (no-COI, 11 of 60 at 2 CPUs).
  const held: (() => void)[] = [];
  const spy = vi.spyOn(BroadcastChannel.prototype, 'postMessage');
  onTestFinished(() => spy.mockRestore());
  spy.mockImplementation(function (this: BroadcastChannel, frame) {
    const { name } = this;
    // Its own channel is closed by then: the frame goes out on one of the same name.
    const late = () => {
      const channel = new BroadcastChannel(name);
      postMessage.call(channel, frame);
      channel.close();
    };
    if (Object(frame).type === 'received') held.push(late);
    else postMessage.call(this, frame);
  });
  const before = new Set(openHandles());
  const own = openProgramNet();
  const server = createServer((_req, res) => res.end('end'));
  server.listen(port);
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
  expect(await response.text()).toBe('end');
  await vi.waitFor(() => expect(held).toHaveLength(1));
  // What the no-COI Worker asks at the program's `exit()`: `true` retires its realm, `exit reset`.
  expect(own.end()).toBe(false);
  expect(portsHoldLoop(before)).toBe(false);
  for (const flush of held.splice(0)) flush();
});
