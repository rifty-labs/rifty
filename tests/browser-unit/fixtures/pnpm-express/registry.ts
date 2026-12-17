import { writeFileSync } from 'node:fs';
import { type RequestListener, createServer } from 'node:http';
import { createServer as https } from 'node:https';
import { join } from 'node:path';
import { makeCa } from '../../../../tools/node-parity-runner/cases/http/test-tls-ca.ts';
import { registryUpstream } from '../../../../tools/registry/src/registry-mode.ts';
import { npmRecordings } from '../npm-express/scenario.ts';

// Preserve pnpm's default registry and tarball URLs on both sides. The Node
// process uses HTTPS_PROXY, Workbench uses its registry mapping. No upstream.
export async function replay(dir: string) {
  const registry = new URL(registryUpstream({}));
  const entries = npmRecordings(new URL('./metadata.br', import.meta.url));
  for (const [key, body] of npmRecordings()) if (key.endsWith('.tgz')) entries.set(key, body);
  const hits: string[] = [];
  const serve: RequestListener = (req, res) => {
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-headers', '*');
    res.setHeader('cross-origin-resource-policy', 'cross-origin');
    if (req.method === 'OPTIONS') return res.end();
    const key = `${req.method} ${req.url}`;
    hits.push(key);
    const body = entries.get(key);
    if (!body) return res.writeHead(404).end();
    res.setHeader(
      'content-type',
      key.endsWith('.tgz') ? 'application/octet-stream' : 'application/json',
    );
    res.end(body);
  };
  const ca = makeCa('pnpm registry');
  const cert = ca.leaf([registry.hostname]);
  const pem = join(dir, 'ca.pem');
  writeFileSync(pem, ca.certPem);
  const secure = https({ key: cert.keyPem, cert: cert.certPem }, serve);
  const server = createServer(serve);
  server.on('connect', (req, socket, head) => {
    if (req.url !== `${registry.hostname}:443` || head.length) {
      hits.push(`CONNECT ${req.url}`);
      return socket.destroy();
    }
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    secure.emit('connection', socket);
  });
  await new Promise<void>((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve),
  );
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('missing registry port');
  const registryUrl = `http://127.0.0.1:${address.port}`;
  return {
    origin: registry.origin,
    registryUrl,
    hits,
    entries,
    env: {
      HOME: dir,
      TMPDIR: dir,
      HTTP_PROXY: registryUrl,
      HTTPS_PROXY: registryUrl,
      NODE_EXTRA_CA_CERTS: pem,
    },
    close() {
      server.close();
      server.closeAllConnections();
      secure.closeAllConnections();
    },
  };
}
