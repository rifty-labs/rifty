/** `client-upgrade-file.ts` comes over the network with the first handshake: late, or not at all. */
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';

const HEADERS = {
  Connection: 'Upgrade',
  Upgrade: 'websocket',
  'Sec-WebSocket-Version': 13,
  'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
};

/** A row's mock factories. */
const factories: Promise<unknown>[] = [];
// A row ends once its factories and imports are: Vitest caches a file where its factory ends, a late
// one in the next row, whose own factory is then never asked.
afterEach(async () => {
  await Promise.allSettled(factories.splice(0));
  await vi.dynamicImportSettled();
});

async function serverOver(file: (real: () => Promise<object>) => Promise<object>) {
  vi.resetModules();
  vi.doMock('./client-upgrade-file.ts', (real) => {
    const made = file(real as () => Promise<object>);
    factories.push(made);
    return made;
  });
  const http = (await import('../http.ts')).default;
  const server = http.createServer();
  const heard: string[] = [];
  server.on('upgrade', (...[, socket]: unknown[]) => {
    heard.push('upgrade');
    (socket as { write(text: string): void }).write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n',
    );
  });
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const { port } = server.address() as AddressInfo;
  const dial = () => {
    const request = http.request({ port, headers: HEADERS });
    const ended = new Promise<string>((resolve) => {
      request.on('error', (error) => resolve(`error ${(error as Error).message}`));
      request.on('upgrade', (...[, socket]: unknown[]) => {
        (socket as { destroy(): void }).destroy();
        resolve('upgrade');
      });
    });
    request.end();
    return { request, ended };
  };
  return { dial, heard, http, port, close: () => server.close() };
}

it('a handshake whose file does not come ends in `error`, and its server hears nothing', async () => {
  const { dial, heard, close } = await serverOver(async () => {
    throw new Error('no such chunk');
  });
  expect(await dial().ended).toContain('error');
  expect(heard).toEqual([]);
  close();
});

it('a request destroyed while the file was coming dials nobody; the next one is answered', async () => {
  let arrive = (): void => {};
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  const asked = vi.fn();
  const { dial, heard, close } = await serverOver(async (real) => {
    asked();
    await arrived;
    return real();
  });
  const { request, ended } = dial();
  await vi.waitFor(() => expect(asked).toHaveBeenCalled());
  request.destroy(new Error('given up'));
  arrive();
  expect(await ended).toBe('error given up');
  expect(await dial().ended).toBe('upgrade');
  expect(heard).toEqual(['upgrade']);
  close();
});

it('a server that took the port while the file was coming hears nothing of the handshake', async () => {
  let arrive = (): void => {};
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  const asked = vi.fn();
  const { dial, heard, http, port, close } = await serverOver(async (real) => {
    asked();
    await arrived;
    return real();
  });
  const { ended } = dial();
  await vi.waitFor(() => expect(asked).toHaveBeenCalled());
  close();
  const other = http.createServer();
  other.on('upgrade', () => heard.push('other'));
  await new Promise<void>((resolve) => other.listen(port, () => resolve()));
  arrive();
  expect(await ended).toBe('error socket hang up');
  expect(heard).toEqual([]);
  other.close();
});
