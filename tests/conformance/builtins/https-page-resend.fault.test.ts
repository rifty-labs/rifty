import { netBuiltins } from '@riftydev/net/internal/builtins';
import { expect, it } from 'vitest';
import { loadBuiltin, registerBuiltins } from '../../../packages/io/src/index.ts';
import '@riftydev/runtime-js';
import { bridgeCrossRealmPreview } from '../../../packages/net/src/cross-realm/preview-port.ts';
import { pemKeys } from '../../../tools/node-parity-runner/cases/crypto/pem-keys.ts';

registerBuiltins([netBuiltins]);
const https = loadBuiltin('https') as unknown as typeof import('node:https');

// Chromium 148 `http_network_transaction.cc`, `kMaxRetryAttemptsOnConnectionErrors`: 50, then
// ERR_TOO_MANY_RETRIES. Fault: every connection lost, the page's other requests giving back a used one
// each time. Beside it `tests/browser-unit/https-resend.fault.spec.ts`, against Chromium itself.
it('a page request whose every connection is lost is sent 51 times, as many as others give back', async () => {
  const [key, cert] = Object.values(pemKeys('agent1-key', 'agent1-cert'));
  const holds = new Map<string | undefined, () => void>();
  const held: Promise<unknown>[] = [];
  let given = 0;
  let sent = 0;
  let all = (): void => {};
  const allHeld = new Promise<void>((resolve) => {
    all = resolve;
  });
  /** One held request is answered, its connection the pool's again. */
  const giveBack = async () => {
    holds.get(`/${given}`)?.();
    await held[given];
    given += 1;
  };
  const server = https.createServer({ key, cert }, (req, res) => {
    if (req.method === 'GET') {
      holds.set(req.url, () => res.end('held'));
      if (holds.size === 60) all();
      return;
    }
    sent += 1;
    req.resume().on('end', async () => {
      await giveBack();
      req.socket.destroy();
    });
  });
  await new Promise<void>((done) => server.listen(0, done));
  const { port } = server.address() as { port: number };
  const bridge = bridgeCrossRealmPreview(port);
  const ask = async (method: string, path: string, body: Uint8Array | null) => {
    const headers = { 'sec-fetch-dest': 'empty' };
    const url = `http://localhost:${port}${path}`;
    const answer = await bridge.dispatchStruct({ url, method, headers, body });
    return `${answer.status} ${await answer.text()}`;
  };
  for (let i = 0; i < 60; i += 1) held.push(ask('GET', `/${i}`, null));
  await allHeld;
  await giveBack();
  const answer = await ask('POST', '/', new TextEncoder().encode('form'));
  expect([sent, answer]).toEqual([51, expect.stringContaining('502 ')]);
  for (const release of holds.values()) release();
  await Promise.all(held);
  bridge.dispose();
  server.close();
  server.closeAllConnections();
});
