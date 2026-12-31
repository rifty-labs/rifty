/**
 * Fault: the client leaves the exchange right after its reader took a write that was past the mark
 * (C12). The write is done, as Node's kernel took it: `'drain'`, the callback, the program's `end()`
 * there is `'finish'`, then `'close'`. Both ways a client leaves: its signal, its reader's cancel.
 */
import { afterEach, expect, it } from 'vitest';
import { dispatchToPort, listPorts, unregisterPort } from '../registry.ts';
import { createServer } from './server.ts';

afterEach(() => {
  for (const p of listPorts()) unregisterPort(p);
});

it.each(['abort', 'cancel'] as const)(
  'the client leaves by %s once it took the body',
  async (how) => {
    const events: string[] = [];
    let closed!: () => void;
    const serverClosed = new Promise<void>((resolve) => {
      closed = resolve;
    });
    const server = createServer({ highWaterMark: 1024 }, (_req, res) => {
      res.on('drain', () => {
        events.push('drain');
        res.end();
      });
      res.on('finish', () => events.push('finish'));
      res.on('close', () => {
        events.push('close');
        closed();
      });
      events.push(
        `write=${res.write(new Uint8Array(4096), (err) => events.push(`cb:${err?.message ?? 'ok'}`))}`,
      );
    }).listen(0);
    const { port } = server.address() as { port: number };
    const client = new AbortController();
    const response = await dispatchToPort(
      port,
      new Request(`http://localhost:${port}/`, { signal: client.signal }),
    );
    const reader = response.body!.getReader();
    // Takes the queued body at once; it leaves in the same job, as rifty's own client does.
    const read = reader.read();
    if (how === 'abort') client.abort();
    else void reader.cancel();
    expect((await read).value?.byteLength).toBe(4096);
    await serverClosed;
    expect(events).toEqual(['write=false', 'drain', 'cb:ok', 'finish', 'close']);
    await new Promise((resolve) => server.close(resolve));
  },
);

/** The client's signal, then its reader's cancel: a program's `res.destroy()` is heard as both. */
async function leaveTwice(port: number, between?: Promise<unknown>): Promise<void> {
  const client = new AbortController();
  const response = await dispatchToPort(
    port,
    new Request(`http://localhost:${port}/`, { signal: client.signal }),
  );
  const reader = response.body!.getReader();
  const read = reader.read();
  client.abort();
  if (between) await between;
  // Refused with the reset where the signal closed the connection at once.
  reader.cancel().catch(() => {});
  await read;
}

it('a leave heard again after the drain does not cut short an end() on its way', async () => {
  const events: string[] = [];
  let closed!: () => void;
  const serverClosed = new Promise<void>((resolve) => {
    closed = resolve;
  });
  let drained!: () => void;
  const drain = new Promise<void>((resolve) => {
    drained = resolve;
  });
  const server = createServer({ highWaterMark: 1024 }, async (_req, res) => {
    for (const name of ['drain', 'finish', 'close']) res.on(name, () => events.push(name));
    res.on('close', closed);
    res.on('drain', drained);
    res.write(new Uint8Array(4096));
    await drain;
    // Behind the second leave, however many jobs it takes; ahead of any turn of the loop.
    for (let i = 0; i < 20; i++) await null;
    res.end();
  }).listen(0);
  await leaveTwice((server.address() as { port: number }).port, drain);
  await serverClosed;
  expect(events).toEqual(['drain', 'finish', 'close']);
  await new Promise((resolve) => server.close(resolve));
});

it('a producer without an end stops at the client that left: it does not hold the loop', async () => {
  const ENOUGH = 10_000;
  let writes = 0;
  let closed!: () => void;
  const serverClosed = new Promise<void>((resolve) => {
    closed = resolve;
  });
  const server = createServer({ highWaterMark: 1024 }, (_req, res) => {
    res.on('close', closed);
    const more = (): void => {
      while (++writes < ENOUGH) if (!res.write(new Uint8Array(4096))) return;
      res.end();
    };
    res.on('drain', more);
    more();
  }).listen(0);
  await leaveTwice((server.address() as { port: number }).port);
  await serverClosed;
  expect(writes).toBeLessThan(ENOUGH);
  await new Promise((resolve) => server.close(resolve));
});

// Far from the window on both sides, and at it: 2.5 MiB is documented. Past it: no more than before.
it.each([
  [256 * 1024, ['write=false', 'drain', 'cb:ok', 'finish', 'close']],
  [2_621_440, ['write=false', 'drain', 'cb:ok', 'finish', 'close']],
  [2_621_441, ['write=false', 'cb:ok', 'close']],
  [32 * 1024 * 1024, ['write=false', 'cb:ok', 'close']],
])('a write of %i bytes, its client gone: done if a kernel would have it', async (size, told) => {
  const events: string[] = [];
  let closed!: () => void;
  const serverClosed = new Promise<void>((resolve) => {
    closed = resolve;
  });
  const server = createServer({ highWaterMark: 1024 }, (_req, res) => {
    res.on('drain', () => {
      events.push('drain');
      res.end();
    });
    res.on('finish', () => events.push('finish'));
    res.on('close', () => {
      events.push('close');
      closed();
    });
    events.push(
      `write=${res.write(new Uint8Array(size), (err) => events.push(`cb:${err?.message ?? 'ok'}`))}`,
    );
  }).listen(0);
  await leaveTwice((server.address() as { port: number }).port);
  await serverClosed;
  expect(events).toEqual(told);
  await new Promise((resolve) => server.close(resolve));
});

it.each([4096, 1])(
  'its signal aborted, a reader that reads on gets no more of %i bytes a write',
  async (size) => {
    const ENOUGH = 20_000;
    let writes = 0;
    let closed!: () => void;
    const serverClosed = new Promise<void>((resolve) => {
      closed = resolve;
    });
    const server = createServer({ highWaterMark: 1024 }, (_req, res) => {
      res.on('close', closed);
      const more = (): void => {
        while (++writes < ENOUGH) if (!res.write(new Uint8Array(size))) return;
        res.end();
      };
      res.on('drain', more);
      res.write(new Uint8Array(4096));
    }).listen(0);
    const { port } = server.address() as { port: number };
    const client = new AbortController();
    const response = await dispatchToPort(
      port,
      new Request(`http://localhost:${port}/`, { signal: client.signal }),
    );
    const reader = response.body!.getReader();
    let read = reader.read();
    client.abort();
    const readOn = async (): Promise<void> => {
      while (!(await read).done) read = reader.read();
    };
    await Promise.all([serverClosed, readOn().catch(() => {})]);
    expect(writes).toBeLessThan(ENOUGH);
    await new Promise((resolve) => server.close(resolve));
  },
);
