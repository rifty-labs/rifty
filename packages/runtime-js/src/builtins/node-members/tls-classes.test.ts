import { Duplex, loadBuiltin, registerHttpTls } from '@riftydev/io';
import { expect, it } from 'vitest';
import '../index.ts';
import { lateMembers } from './index.ts';

// A host without `node-crypto.wasm`, the isolate, has these.
const { TLSSocket, createSecureContext } = lateMembers(
  (all) => all.tls,
  'TLSSocket createSecureContext',
) as unknown as {
  TLSSocket: new (socket: unknown, options?: object) => Duplex;
  createSecureContext: (options?: object) => object;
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

it('a sandbox without net names it, not a member of nothing', () => {
  const tls = loadBuiltin('tls') as unknown as { createServer(): void };
  expect(() => tls.createServer()).toThrow('Not implemented: tls.createSecureContext');
});

it('createSecureContext asks the check of a net registered after the file was read', () => {
  expect(() => createSecureContext()).toThrow('tls.createSecureContext');
  const asked: object[] = [];
  registerHttpTls(Object, (options) => asked.push(options));
  const options = {};
  expect(createSecureContext(options)).toHaveProperty('context');
  expect(asked).toEqual([options]);
});
