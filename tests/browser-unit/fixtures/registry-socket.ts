import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { type RequestListener, type ServerResponse, createServer } from 'node:http';
import { createServer as https } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { type Page, expect } from '@playwright/test';
import { makeCa } from '../../../tools/node-parity-runner/cases/http/test-tls-ca.ts';
import { serveSteps } from './zlib-scenario.ts';

const script = 'tests/browser-unit/fixtures/registry-socket.cjs';
const tar = readFileSync('tools/node-parity-runner/fixtures/npm/vendor/npm-11.21.3.tgz');
const meta = JSON.stringify({
  name: 'ms',
  versions: { '2.1.3': { name: 'ms', version: '2.1.3' } },
});
function files() {
  const root = 'tests/node_modules/undici-pnpm';
  const files = new Map([['probe.cjs', readFileSync(script)]]);
  for (const rel of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    if (/\.(js|json)$/.test(rel))
      files.set(`node_modules/undici-pnpm/${rel}`, readFileSync(join(root, rel)));
  }
  return files;
}
function read(out: string) {
  const row = /@@SOCKET(.*)@@/.exec(out);
  if (!row) throw Error(out);
  return JSON.parse(row[1]);
}
export async function socketTable(
  page: Page,
  scheme: string,
  run: (page: Page, args: string) => Promise<string>,
) {
  let cut: ServerResponse | undefined;
  const hits: string[] = [];
  const handler: RequestListener = async (req, res) => {
    const path = req.url!;
    hits.push(path);
    if (path === '/ms') {
      res.setHeader('etag', '"ms"');
      if (req.headers['if-none-match'] === '"ms"') return res.writeHead(304).end();
      return res.end(meta);
    }
    if (path === '/gzip') {
      const bytes = gzipSync(meta);
      return res
        .writeHead(200, { 'content-encoding': 'gzip', 'content-length': bytes.length })
        .end(bytes);
    }
    if (path === '/npm.tgz') return res.end(tar);
    if (path === '/abort' || path === '/cut') {
      if (path === '/cut') cut = res;
      res.writeHead(200, { 'content-length': 100, 'content-type': 'application/octet-stream' });
      return res.write('partial');
    }
    if (path === '/reset') {
      cut!.destroy();
      return res.end();
    }
    if (path === '/reset-content') return res.writeHead(205).end();
    if (path === '/zero') return res.writeHead(200, { 'content-length': '00' }).end();
    if (path === '/404') return res.writeHead(404).end('missing');
    if (path.endsWith('/bulk')) {
      const chunks = [];
      for await (const b of req) chunks.push(b);
      return res.end(Buffer.concat(chunks));
    }
    res.end(`${path}:${req.headers['x-id']}`);
  };
  async function listen(server: ReturnType<typeof createServer>) {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw Error('missing port');
    return addr.port;
  }
  const ca = makeCa('Undici registry');
  const cert = ca.leaf(['127.0.0.1']);
  const secure = https({ key: cert.keyPem, cert: cert.certPem }, handler);
  const server = createServer(handler);
  const dir = mkdtempSync(join(tmpdir(), 'undici-registry-'));
  try {
    const pem = join(dir, 'ca.pem');
    writeFileSync(pem, ca.certPem);
    const local = `http://127.0.0.1:${await listen(server)}`;
    const oracle = scheme === 'https' ? `https://127.0.0.1:${await listen(secure)}` : local;
    const { stdout } = await promisify(execFile)(process.execPath, [script, oracle], {
      env: { NODE_EXTRA_CA_CERTS: pem },
      timeout: 30000,
    });
    const expected = read(stdout);
    expect(expected.connections).toBe(1);
    expect(expected.gzip).toEqual([200, null, meta]);
    expect(expected.conditional).toEqual([304, '"ms"', '']);
    expect(expected.missing[0]).toBe(404);
    expect(expected.abort).toEqual(['partial', 20]);
    expect(expected.reset).toEqual(['partial', 'UND_ERR_SOCKET']);
    const sent = hits.splice(0);
    await page.context().route('**/npm-registry/**', (r) => {
      const { pathname, search } = new URL(r.request().url());
      return r.continue({ url: local + pathname.slice('/npm-registry'.length) + search });
    });
    await serveSteps(page, () => new Map([['npm', { files: files() }]]));
    expect(read(await run(page, `${scheme}://registry.test`))).toEqual(expected);
    expect(hits.sort()).toEqual(sent.sort());
  } finally {
    rmSync(dir, { recursive: true, force: true });
    secure.closeAllConnections();
    secure.close();
    server.closeAllConnections();
    server.close();
  }
}
