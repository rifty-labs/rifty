import { createServer } from 'node:https';
import type { TLSSocket } from 'node:tls';
import { expect, it } from 'vitest';
import { installHttpRegistry } from '../../packages/net/src/index.ts';
import '../../packages/net/src/register-builtins.ts';
import riftyProcess from '../../packages/runtime-js/src/builtins/process.ts';
import { createModuleLoader } from '../../packages/runtime-js/src/module-loader/index.ts';
import { MemoryFsSync } from '../../packages/vfs/src/internal/index.ts';
import { makeCa } from '../../tools/node-parity-runner/cases/http/test-tls-ca.ts';

it('Fetch rejects an untrusted registry certificate even across guest TLS environment changes', async () => {
  const local = '127.0.0.1';
  const cert = makeCa('untrusted registry').leaf([local]);
  let hits = 0;
  const server = createServer({ key: cert.keyPem, cert: cert.certPem }, (_req, res) => {
    hits++;
    res.end('unexpected');
  });
  const saved = riftyProcess.env;
  function loader(env: Record<string, string>) {
    riftyProcess.env = env;
    return createModuleLoader(new MemoryFsSync(), { cwd: '/work' }).require('node:tls') as {
      connect(port: number, host: string): TLSSocket;
    };
  }
  try {
    await new Promise<void>((r) => server.listen(0, local, r));
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('missing port');
    const base = `https://${local}:${address.port}`;
    const host = 'registry.test';
    installHttpRegistry(JSON.stringify({ origin: `https://${host}`, base }));
    const failure = await fetch(base).catch((e: TypeError) => e.cause as NodeJS.ErrnoException);
    expect(failure).toMatchObject({ code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' });
    const retained = loader({ NODE_TLS_REJECT_UNAUTHORIZED: '0' });
    expect(() => retained.connect(443, host)).toThrow(/rejectUnauthorized/);
    loader({});
    // Known gap: retained TLS reads the new guest environment. The host still checks trust.
    const socket = retained.connect(443, host);
    const failed = new Promise((resolve) => socket.on('error', resolve));
    socket.end('GET / HTTP/1.1\r\nHost: registry.test\r\n\r\n');
    expect(await failed).toMatchObject({ code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' });
    expect(hits).toBe(0);
  } finally {
    riftyProcess.env = saved;
    server.closeAllConnections();
    server.close();
  }
});
