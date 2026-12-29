import { loadBuiltin, registerHttpTls } from '@riftydev/io';
import { expect, it } from 'vitest';
import { loadedNodeCrypto } from '../node-crypto/loaded.ts';
import './index.ts';

it('what got, axios and an https client read of tls as they load does not read node-crypto.wasm', () => {
  registerHttpTls(Object, () => {});
  const tls = loadBuiltin('tls') as unknown as typeof import('node:tls');
  const { PassThrough } = loadBuiltin('stream') as unknown as typeof import('node:stream');
  // http2-wrapper/source/utils/js-stream-socket.js
  const socket = new tls.TLSSocket(new PassThrough() as never) as unknown as {
    _handle: { _parentWrap: object };
  };
  expect(typeof socket._handle._parentWrap.constructor).toBe('function');
  const all = { ...tls };
  expect(typeof all.createSecureContext).toBe('function');
  expect(loadedNodeCrypto()).toBeUndefined();
});
