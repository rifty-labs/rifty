import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as http } from 'node:http';
import { createServer as https } from 'node:https';
import type { Server } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { promisify } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';
import { type Page, expect } from '@playwright/test';
import { deadPort } from '../../../tools/node-parity-runner/cases/http/dead-port.ts';
import { makeCa } from '../../../tools/node-parity-runner/cases/http/test-tls-ca.ts';

import { createRegistryRoute } from '../../../tools/registry/src/registry-route.ts';
import { serveSteps } from './zlib-scenario.ts';

async function listen(server: Server, host = '127.0.0.1') {
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  return (server.address() as { port: number }).port;
}

const archives = 'tools/node-parity-runner/fixtures/npm';
const archive = readFileSync(join(archives, 'npm-agents/packages/ms-2.1.3.tgz'));
const index = JSON.stringify({ name: 'ms', version: '2.1.3' });

function workspace(dir: string) {
  const npm = join(archives, 'vendor/npm-11.21.3.tgz');
  expect(createHash('sha512').update(readFileSync(npm)).digest('base64')).toBe(
    '5Cf+jE+XctbhH/zjOOqXC+ity7eec/Tkk4Ql38tf6w+1htp2wYPHmE4c1R1Es3DY227Ac14+SLrlYJwkBicbTg==',
  );
  execFileSync('tar', ['xzf', npm, '-C', dir, '--strip-components=1'], { timeout: 10000 });
  writeFileSync(
    join(dir, 'probe.cjs'),
    readFileSync('tests/browser-unit/fixtures/npm-registry.cjs'),
  );
  writeFileSync(
    join(dir, 'nested.cjs'),
    readFileSync('tests/browser-unit/fixtures/npm-nested.cjs'),
  );
  writeFileSync(join(dir, 'audit.gz'), gzipSync('{"ms":["2.1.3"]}'));
  const files = new Map<string, Buffer>();
  for (const path of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    if (
      path === 'probe.cjs' ||
      path === 'nested.cjs' ||
      path === 'audit.gz' ||
      path === 'package.json' ||
      ((path.startsWith('lib/') || path.startsWith('node_modules/')) &&
        /\.(?:js|cjs|mjs|json)$/.test(path))
    ) {
      files.set(path, readFileSync(join(dir, path)));
    }
  }
  return files;
}

function read(out: string) {
  const data = /@@REG(.*)REG@@/.exec(out)?.[1];
  if (!data) throw Error(out);
  return JSON.parse(data) as Record<string, unknown>;
}

export async function registryTable(page: Page, run: (args: string) => Promise<string>) {
  const dir = mkdtempSync(join(tmpdir(), 'npm-agent-'));
  const ca = makeCa('test registry');
  const leaf = ca.leaf(['localhost', '127.0.0.1']);
  const original = getCACertificates('default');
  const hits: string[] = [];
  const origin = https({ key: leaf.keyPem, cert: leaf.certPem }, async (req, res) => {
    const url = req.url!;
    hits.push(url);
    res.setHeader('cache-control', 'no-store');
    if (req.method === 'PUT' || url === '/-/v1/login') {
      req.resume();
      res.writeHead(403, { 'content-type': 'application/json' });
      return res.end('{"error":"fixture"}');
    }
    if (url === '/ms') {
      res.setHeader('etag', '"ms"');
      if (req.headers['if-none-match'] === '"ms"') res.writeHead(304);
      return res.end(
        JSON.stringify([
          req.headers['npm-command'],
          req.headers['npm-session'],
          req.headers['npm-auth-type'],
          req.headers['pacote-req-type'],
          JSON.parse(index),
        ]),
      );
    }
    if (url === '/gzip') {
      const bytes = gzipSync(index);
      res.writeHead(200, { 'content-encoding': 'gzip', 'content-length': bytes.length });
      return res.end(bytes);
    }
    if (url === '/npm.tgz') return res.end(readFileSync(join(archives, 'vendor/npm-11.21.3.tgz')));
    if (url === '/no-content') return res.writeHead(204).end();
    if (url.endsWith('.tgz')) return res.end(archive);
    if (url.startsWith('/parallel/')) return res.end(`${url}:${req.headers['x-id']}`);
    if (url === '/redirect') res.writeHead(302, { location: '/followed' });
    if (url === '/404' || url === '/401') {
      res.writeHead(Number(url.slice(1)), { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: url }));
    }
    if (url === '/stall') return;
    if (url === '/cut') {
      res.writeHead(200, { 'content-length': 100 });
      res.write('partial', () => res.destroy());
      return;
    }
    if (url.endsWith('/bulk')) {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c);
      return res.end(
        JSON.stringify([
          req.method,
          req.headers['content-encoding'],
          gunzipSync(Buffer.concat(chunks)).toString(),
        ]),
      );
    }
    res.end(url);
  });
  const custom = http((req, res) => {
    if (req.url === '/direct') {
      res.setHeader('access-control-allow-origin', '*');
      res.setHeader(
        'access-control-allow-headers',
        req.headers['access-control-request-headers'] || '*',
      );
    }
    res.end(req.url);
  });
  const proxy = http();
  const other = makeCa('nobody trusts');
  let stranger: Server | undefined;
  try {
    const host = Object.values(networkInterfaces())
      .flat()
      .find((i) => i?.family === 'IPv4' && !i.internal)?.address;
    if (!host) throw Error('need non-loopback IPv4 for direct fetch');
    const direct = `http://${host}:${await listen(custom, host)}`;
    const its = other.leaf([host]);
    stranger = https({ key: its.keyPem, cert: its.certPem }, (_req, res) => res.end());
    const untrusted = `https://${host}:${await listen(stranger, host)}`;
    const files = workspace(dir);
    const port = await listen(origin);
    const base = `https://localhost:${port}`;
    const upstream = `https://127.0.0.1:${port}/`;
    const dead = `127.0.0.1:${await deadPort()}`;
    const pem = join(dir, 'ca.pem');
    writeFileSync(pem, ca.certPem);
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['probe.cjs', base, dead, direct, untrusted],
      {
        cwd: dir,
        env: { NODE_EXTRA_CA_CERTS: pem },
        timeout: 15000,
      },
    );
    const expected = read(stdout);
    expect(expected.tarball).toBe(archive.toString('base64'));
    expect(expected.conditional).toEqual([304, '"ms"', '']);
    expect(expected.timeout).toBe('network timeout at: <origin>/stall');
    expect(expected.object).toBe(200);
    expect(expected.drain).toEqual(['declined', 200, 200]);
    expect(expected.queueAbort).toEqual(['ABORT_ERR', 200, 200]);
    for (const form of ['tlsPort', 'tlsFresh', 'tcpPort', 'tcpFresh'])
      expect(expected[form]).toBe(200);
    expect(expected.idleLookup).toBe('ELOOKUP');
    expect(expected.pendingLookup).toBe('ECONNECTIONTIMEOUT');
    expect(expected.positional).toBe('ERR_TLS_INVALID_PROTOCOL_VERSION');
    expect(expected.slow).toBe(
      createHash('sha512')
        .update(readFileSync(join(archives, 'vendor/npm-11.21.3.tgz')))
        .digest('base64'),
    );
    expect(expected.noContent).toEqual([204, '']);
    expect(expected.head).toBe(200);
    expect(expected.login).toContain(
      '403 Forbidden - PUT <origin>/-/user/org.couchdb.user:fixture',
    );
    for (const key of ['legacy', 'web', 'publish']) expect(expected[key]).toBe(403);
    hits.length = 0;
    setDefaultCACertificates([...original, ca.certPem]);
    const route = createRegistryRoute({ mode: 'live', upstream });
    const sent: string[] = [];
    proxy.on('request', (req, res) => {
      if (req.headers.cookie || req.headers.referer) sent.push(req.url!);
      route(req, res);
    });
    const local = await listen(proxy);
    const publicOrigin = 'https://registry.test';
    const leftPage: string[] = [];
    const writes: string[] = [];
    page.context().on('request', (req) => {
      if (/\/(credentials|proxy|tls|lookup|moved)$/.test(req.url())) leftPage.push(req.url());
    });
    await page.context().route(
      (url) => url.hostname === new URL(publicOrigin).hostname,
      (r) => r.abort(),
    );
    await page.context().route('**/npm-registry/**', (r) => {
      const path = r.request().url().split('/npm-registry/')[1];
      if (r.request().method() !== 'GET' && r.request().method() !== 'HEAD')
        writes.push(`${r.request().method()} /${path}`);
      return r.continue({ url: `http://127.0.0.1:${local}/${path}` });
    });
    await serveSteps(page, () => new Map([['npm', { files }]]));
    const actual = read(await run(`${publicOrigin} ${dead} ${direct} ${untrusted}`));
    expect(expected.reuse).toEqual([
      [200, false],
      [200, true],
    ]);
    expect(expected.direct).toBe('/direct');
    expect(expected.cors).toBe('/cors');
    expect(expected.facts).toEqual([true, true, true]);
    expect(expected.redirect).toBe('/followed');
    // Node knows the certificate from the handshake on, the browser tells by its answer: from
    // 'secureConnect' to it, and in an error without it, both fields are refused by name. Every
    // other cell is Node's own; a kept request's is a new socket's, as `reuse` tells.
    type Told = Record<string, unknown[]>;
    const [node, here] = [expected.authorized as Told, actual.authorized as Told];
    const known = (cell: string) =>
      /^tls\.connect, .*: (made|connect)$|, trusted: (answer|end|close)$/.test(cell) ||
      /^(?!npm).*: (createConnection|socket)$/.test(cell);
    expect(Object.keys(node).length).toBeGreaterThan(50);
    expect(Object.keys(here)).toEqual(expect.arrayContaining(Object.keys(node)));
    // Seen here and not in Node: the event ahead of an untrusted certificate's error, a kept
    // request's own socket. Nothing else, and no event twice.
    const more =
      /, untrusted: (secureConnect|sent)$|^npm, untrusted: |^kept again, trusted: secureConnect$/;
    expect(Object.keys(here).filter((cell) => !(cell in node || more.test(cell)))).toEqual([]);
    expect(Object.keys(here).join()).not.toContain('twice');
    const yes = [true, true, true];
    const unanswered = [
      'tls.TLSSocket.authorized',
      'tls.TLSSocket.authorizationError',
      false,
      // Copies and keys are without the two.
      [true, Array(2).fill([null, null, false]), yes, yes, ['secureConnecting']],
    ];
    const refusal = (request: string) => `Not implemented: http.registry.credentials (${request})`;
    const declared: Record<string, unknown> = {
      legacy: ['http.registry.credentials', refusal('PUT /-/user/org.couchdb.user:fixture')],
      web: ['http.registry.credentials', refusal('POST /-/v1/login')],
      publish: ['http.registry.credentials', refusal('PUT /ms')],
      login: `request to <origin>/-/user/org.couchdb.user:fixture failed, reason: ${refusal('PUT /-/user/org.couchdb.user:fixture')}`,
      reuse: [
        [200, false],
        [200, false],
      ],
      redirect:
        'request to <origin>/redirect failed, reason: Not implemented: http.registry.redirect (<origin>/redirect)',
      ...((await page.evaluate(() => crossOriginIsolated))
        ? {}
        : { worker: 'worker_threads.Worker' }),
      // TLS to this machine is to a program of the project, and none is there.
      host: 'connect ECONNREFUSED 127.0.0.1:443',
      port: 'http.Agent.port',
      write: 'http.socket.write',
      cors: `request to ${direct}/cors failed, reason: ${direct}: Failed to fetch`,
      lookup: 'http.Agent.lookup',
      idleLookup: 'http.Agent.lookup',
      pendingLookup: 'http.Agent.lookup',
      authorized: Object.fromEntries(
        Object.keys(here).map((cell) => [
          cell,
          known(cell) ? node[cell.replace('kept again', 'kept')] : unanswered,
        ]),
      ),
      facts: [
        'tls.TLSSocket.authorized',
        'tls.TLSSocket.getPeerCertificate',
        'tls.TLSSocket.getCipher',
      ],
    };
    for (const key of [
      'authorization',
      'proxy-authorization',
      'cookie',
      'npm-otp',
      'auth',
      'mixed',
      'userinfo',
    ])
      declared[key] = 'http.registry.credentials';
    for (const key of ['ca', 'cert', 'key', 'rejectUnauthorized', 'servername'])
      declared[key] = `node:https.Agent.${key}`;
    expect(expected.metadata).toEqual([
      200,
      '"ms"',
      ['install', 'test-session', 'web', 'packument', JSON.parse(index)],
    ]);
    expect(expected.child).toBe('/nested');
    expect(expected.worker).toBe('/nested');
    console.log(
      'npm registry rows',
      Object.keys(expected).length,
      'declared',
      Object.keys(declared).length,
    );
    expect(Object.keys(actual).sort()).toEqual(Object.keys(expected).sort());
    for (const [key, row] of Object.entries(expected))
      expect.soft(actual[key], key).toEqual(declared[key] ?? row);
    expect(leftPage).toEqual([]);
    expect(sent).toEqual([]);
    expect(writes).toEqual(['POST /-/npm/v1/security/advisories/bulk']);
    expect(hits).not.toContain('/credentials');
    expect(hits).not.toContain('/proxy');
    expect(hits).not.toContain('/followed');
  } finally {
    setDefaultCACertificates(original);
    for (const s of [proxy, origin, custom]) {
      s.closeAllConnections();
      s.close();
    }
    stranger?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
