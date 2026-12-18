/** The dead port (`dead-port.ts`, #919): refused, out of `listen(0)`'s reach, bindable as a local port. */
import { type AddressInfo, connect, createServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { beforeAll, expect, it } from 'vitest';
import { deadPort, ephemeralLow } from './dead-port.ts';

const host = Object.values(networkInterfaces())
  .flat()
  .find((info) => info?.family === 'IPv4' && !info.internal)?.address;

let dead: number;
beforeAll(async () => {
  if (host === undefined) throw new Error('no non-loopback IPv4 interface');
  dead = await deadPort(host);
});

const connectTo = (options: { host: string; port: number; localPort?: number }) =>
  new Promise<string>((resolve) => {
    const socket = connect(options);
    socket.once('error', (e: NodeJS.ErrnoException) => resolve(e.code ?? e.message));
    socket.once('connect', () => {
      socket.destroy();
      resolve('connected');
    });
  });

it('refuses a connect on loopback and on the host address, and a host fetch', async () => {
  expect(await connectTo({ host: '127.0.0.1', port: dead })).toBe('ECONNREFUSED');
  expect(await connectTo({ host: host as string, port: dead })).toBe('ECONNREFUSED');
  const failed = await fetch(`http://${host}:${dead}/`).catch((e: Error) => e);
  expect((failed as { cause?: { code?: string } }).cause?.code).toBe('ECONNREFUSED');
});

it('lies below the ephemeral range: no listen(0) can be handed it', () => {
  expect(dead).toBeLessThan(ephemeralLow());
});

it('stays bindable as a local port (the localPort cells)', async () => {
  const server = createServer((socket) => socket.destroy());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address() as AddressInfo;
    expect(await connectTo({ host: '127.0.0.1', port, localPort: dead })).toBe('connected');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
