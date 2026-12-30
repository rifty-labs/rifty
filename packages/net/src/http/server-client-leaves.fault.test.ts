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
