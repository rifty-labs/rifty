import { afterEach, describe, expect, it, vi } from 'vitest';
import { stopServing } from './builtins.ts';
import { createServer } from './http/index.ts';
import { listPorts } from './registry.ts';

afterEach(() => void vi.useRealTimers());

const listening = (port: number) =>
  new Promise<void>((resolve, reject) => {
    const server = createServer((_, res) => res.end('ok'));
    server.on('error', reject);
    server.listen(port, () => resolve());
  });

describe('stopServing (the no-COI owner before its final flush, ADR-0697)', () => {
  it('ends every port and open claim of the realm', async () => {
    // A manual clock: a claim's window is the realm's timer.
    vi.useFakeTimers();
    const bound = listening(7431);
    await vi.advanceTimersByTimeAsync(1000);
    await bound;
    const heard: string[] = [];
    const claiming = createServer();
    for (const name of ['listening', 'error', 'close']) claiming.on(name, () => heard.push(name));
    claiming.listen(7432); // its claim is open
    stopServing();
    expect(listPorts()).toEqual([]);
    // The dropped claim never settles; nothing binds.
    await vi.advanceTimersByTimeAsync(1000);
    expect({ heard, ports: listPorts() }).toEqual({ heard: [], ports: [] });
  });
});
