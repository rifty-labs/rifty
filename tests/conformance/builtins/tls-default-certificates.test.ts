import { netBuiltins } from '@riftydev/net/internal/builtins';
import { expect, it } from 'vitest';
import { loadBuiltin, registerBuiltins } from '../../../packages/io/src/index.ts';
import '@riftydev/runtime-js';
import { createTls } from '../../../packages/runtime-js/src/builtins/tls.ts';
import { pemKeys } from '../../../tools/node-parity-runner/cases/crypto/pem-keys.ts';

type Tls = typeof import('node:tls');
registerBuiltins([netBuiltins]);

it("the certificates one program gives as its default are no other's of the realm", async () => {
  const { duplexPair } = loadBuiltin('stream') as unknown as typeof import('node:stream');
  const [key, cert, ca] = Object.values(pemKeys('agent1-key', 'agent1-cert', 'ca1-cert')) as [
    string,
    string,
    string,
  ];
  const trusts = (tls: Tls) =>
    new Promise((resolve) => {
      const [server, client] = duplexPair();
      new tls.TLSSocket(server, { isServer: true, key, cert }).on('error', () => {});
      tls
        .connect({ socket: client as never, servername: 'agent1' })
        .on('secureConnect', () => resolve(true))
        .on('error', (error: { code?: string }) => resolve(error.code));
    });
  const first = createTls() as unknown as Tls;
  first.setDefaultCACertificates([ca]);
  expect(await trusts(first)).toBe(true);
  expect(first.getCACertificates()).toHaveLength(1);
  const second = createTls() as unknown as Tls;
  expect(await trusts(second)).toBe('UNABLE_TO_VERIFY_LEAF_SIGNATURE');
  for (let asked = 0; asked < 2; asked++)
    expect(() => second.getCACertificates()).toThrow('tls.rootCertificates');
});
