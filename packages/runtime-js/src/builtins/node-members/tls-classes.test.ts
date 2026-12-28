import { Duplex, loadBuiltin } from '@riftydev/io';
import { expect, it } from 'vitest';
import '../index.ts';

const { TLSSocket } = loadBuiltin('tls') as unknown as {
  TLSSocket: new (socket: unknown, options?: object) => Duplex;
};

it('the server side of a STARTTLS refuses by name and closes the socket under it', async () => {
  const under = new Duplex({ read() {}, write: (_chunk, _encoding, done) => done() });
  const secured = new TLSSocket(under, { isServer: true });
  const closed = new Promise((ok) => under.on('close', ok));
  const error = await new Promise((ok) => secured.on('error', ok));
  expect(error).toMatchObject({ feature: 'tls.TLSSocket.isServer' });
  await closed;
  expect(under.destroyed).toBe(true);
});
