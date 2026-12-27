// Its own file: `stopServing` is for good in a realm (ADR-0697).
import { describe, expect, it } from 'vitest';
import { stopServing } from './builtins.ts';
import { createServer } from './http/index.ts';
import { listPorts } from './registry.ts';

const listening = (port: number) =>
  new Promise<void>((resolve, reject) => {
    const server = createServer((_, res) => res.end('ok'));
    server.on('error', reject);
    server.listen(port, () => resolve());
  });

describe('stopServing (the no-COI owner before its final flush)', () => {
  it('ends every port and open claim of the realm', async () => {
    await listening(7431);
    const heard: string[] = [];
    const claiming = createServer();
    for (const name of ['listening', 'error', 'close']) claiming.on(name, () => heard.push(name));
    claiming.listen(7432); // its claim is open
    stopServing();
    expect(listPorts()).toEqual([]);
    // The dropped claim never settles; nothing binds.
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect({ heard, ports: listPorts() }).toEqual({ heard: [], ports: [] });
  });
});
