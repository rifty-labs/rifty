import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as http } from 'node:http';
import { createServer as https } from 'node:https';
import type { Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { promisify } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';
import { type Page, expect } from '@playwright/test';
import { makeCa } from '../../../tools/node-parity-runner/cases/http/test-tls-ca.ts';
import { registryUpstream } from '../../../tools/registry/src/registry-mode.ts';
import { createRegistryRoute } from '../../../tools/registry/src/registry-route.ts';
import { serveSteps } from './zlib-scenario.ts';

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as { port: number }).port;
}

const archives = 'tools/node-parity-runner/fixtures/npm';
const archive = readFileSync(join(archives, 'npm-agents/packages/ms-2.1.3.tgz'));
const index = JSON.stringify({ name: 'ms', version: '2.1.3' });

function workspace(dir: string) {
  const npm = join(archives, 'npm-11.21.3.tgz');
  expect(createHash('sha512').update(readFileSync(npm)).digest('base64')).toBe(
    '5Cf+jE+XctbhH/zjOOqXC+ity7eec/Tkk4Ql38tf6w+1htp2wYPHmE4c1R1Es3DY227Ac14+SLrlYJwkBicbTg==',
  );
  execFileSync('tar', ['xzf', npm, '-C', dir, '--strip-components=1'], { timeout: 10000 });
  writeFileSync(
    join(dir, 'probe.cjs'),
    readFileSync('tests/browser-unit/fixtures/npm-registry.cjs'),
  );
  writeFileSync(join(dir, 'audit.gz'), gzipSync('{"ms":["2.1.3"]}'));
  const files = new Map<string, Buffer>();
  for (const path of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    if (
      path === 'probe.cjs' ||
      path === 'audit.gz' ||
      (path.startsWith('node_modules/') && /\.(?:js|cjs|mjs|json)$/.test(path))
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
    if (url === '/ms') {
      res.setHeader('etag', '"ms"');
      if (req.headers['if-none-match'] === '"ms"') res.writeHead(304);
      return res.end(
        JSON.stringify([
          req.headers['npm-command'],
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
    if (url.endsWith('.tgz')) return res.end(archive);
    if (url.startsWith('/parallel/')) return res.end(url + ':' + req.headers['x-id']);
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
  const proxy = http();
  try {
    const files = workspace(dir);
    const port = await listen(origin);
    const base = 'https://localhost:' + port;
    const upstream = 'https://127.0.0.1:' + port + '/';
    const closed = http();
    const dead = '127.0.0.1:' + (await listen(closed));
    closed.close();
    const pem = join(dir, 'ca.pem');
    writeFileSync(pem, ca.certPem);
    const { stdout } = await promisify(execFile)(process.execPath, ['probe.cjs', base, dead], {
      cwd: dir,
      env: { NODE_EXTRA_CA_CERTS: pem },
      timeout: 15000,
    });
    const expected = read(stdout);
    expect(expected.tarball).toBe(archive.toString('base64'));
    expect(expected.conditional).toEqual([304, '"ms"', '']);
    hits.length = 0;
    setDefaultCACertificates([...original, ca.certPem]);
    const route = createRegistryRoute({ mode: 'live', upstream });
    proxy.on('request', route);
    const local = await listen(proxy);
    const publicOrigin = new URL(registryUpstream({})).origin;
    const leftPage:string[]=[]
    page.context().on('request',req=>{if(/\/(credentials|proxy|tls|lookup)$/.test(req.url()))leftPage.push(req.url())})
    await page.context().route(publicOrigin + '/**', (r) => r.abort());
    await page.context().route('**/npm-registry/**', (r) => {
      const path = r.request().url().split('/npm-registry/')[1];
      return r.continue({ url: 'http://127.0.0.1:' + local + '/' + path });
    });
    await serveSteps(page, () => new Map([['npm', { files }]]));
    const actual = read(await run(publicOrigin + ' ' + dead));
    for (const [key, row] of Object.entries(expected)) {
      console.log(
        key,
        key === 'tarball' ? String(row).length : row,
        key === 'tarball' ? String(actual[key]).length : actual[key],
      );
      expect.soft(actual[key], key).toEqual(row);
    }
    expect(leftPage).toEqual([]);
    expect(hits).not.toContain('/credentials');
    expect(hits).not.toContain('/proxy');
    expect(hits).not.toContain('/followed');
  } finally {
    setDefaultCACertificates(original);
    for (const s of [proxy, origin]) {
      s.closeAllConnections();
      s.close();
    }
    rmSync(dir, { recursive: true, force: true });
  }
}
