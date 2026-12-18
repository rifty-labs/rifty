import { writeFileSync } from 'node:fs';
import { type RequestListener, createServer } from 'node:http';
import { createServer as https } from 'node:https';
import { join } from 'node:path';
import { makeCa } from '../../../../tools/node-parity-runner/cases/http/test-tls-ca.ts';
import { registryUpstream } from '../../../../tools/registry/src/registry-mode.ts';
import { npmRecordings } from '../npm-express/scenario.ts';

// Only a shared dependency can have two parents racing to read its metadata.
// Join the recorded tarballs to their published manifests, independent of the guest.
function sharedMetadata(entries: Map<string, Buffer>) {
  const seen = new Set<string>();
  const shared = new Map<string, string>();
  for (const [key, body] of entries) {
    if (key.endsWith('.tgz') || key === 'GET /pnpm') continue;
    type Version = { dist: { tarball: string }; dependencies?: Record<string, string> };
    const { versions }: { versions: Record<string, Version> } = JSON.parse(body.toString());
    const selected = Object.values(versions).filter((v) =>
      entries.has(`GET ${new URL(v.dist.tarball).pathname}`),
    );
    if (selected.length !== 1) throw Error(`Expected one recorded version for ${key}`);
    for (const name of Object.keys(selected[0]!.dependencies ?? {})) {
      const dep = `GET /${name}`;
      if (seen.has(dep)) {
        const { modified } = JSON.parse(entries.get(dep)!.toString());
        shared.set(dep, new Date(modified).toUTCString());
      }
      seen.add(dep);
    }
  }
  return shared;
}

// Preserve pnpm's default registry and tarball URLs on both sides. The Node
// process uses HTTPS_PROXY, Workbench uses its registry mapping. No upstream.
export async function replay(dir: string) {
  const registry = new URL(registryUpstream({}));
  const entries = npmRecordings(new URL('./metadata.br', import.meta.url));
  for (const [key, body] of npmRecordings()) if (key.endsWith('.tgz')) entries.set(key, body);
  const shared = sharedMetadata(entries);
  const hits: { key: string; since?: string }[] = [];
  const serve: RequestListener = (req, res) => {
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-headers', '*');
    res.setHeader('cross-origin-resource-policy', 'cross-origin');
    if (req.method === 'OPTIONS') return res.end();
    const key = `${req.method} ${req.url}`;
    hits.push({ key, since: req.headers['if-modified-since'] });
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
      hits.push({ key: `CONNECT ${req.url}` });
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
    // pnpm 11.5.2 memoizes the complete fetch arguments. A concurrent
    // pickPackage can miss metaCache but read the saved modified header.
    // Validate both possible keys before comparing the hosts' request sets.
    takeRequests() {
      const fetched = new Set<string>();
      const revalidated = new Set<string>();
      for (const { key, since } of hits.splice(0)) {
        if (!fetched.has(key) && since === undefined) {
          fetched.add(key);
        } else if (
          since &&
          fetched.has(key) &&
          since === shared.get(key) &&
          !revalidated.has(key)
        ) {
          revalidated.add(key);
        } else {
          throw Error(`Unexpected request: ${key} (If-Modified-Since: ${since})`);
        }
      }
      return [...fetched].sort();
    },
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
