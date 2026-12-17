/**
 * The embedder's origin: the page without COOP/COEP, rifty's files, and the npm registry behind
 * `/npm-registry/`. Every answer is logged with its wire size, so bytes are read, not computed.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';

/** Chrome DevTools' "Fast 4G" as one shared downlink: request latency, then paced bytes. */
export const NETWORKS = {
  localhost: null,
  'fast-4g': { latencyMs: 165, bytesPerSecond: 1_012_500 },
};

const PAGE =
  '<!doctype html><meta charset="utf-8"><title>rifty no-COI build bench</title><link rel="icon" href="data:,"><script type="module" src="/page/page.js"></script>';
const CHUNK = 16 * 1024;

/** Registry answers, kept on disk: npm's speed is not part of the measurement. */
function registryCache(upstream, dir) {
  mkdirSync(dir, { recursive: true });
  return async (path, accept) => {
    const file = join(dir, createHash('sha256').update(`${accept} ${path}`).digest('hex'));
    if (!existsSync(file)) {
      const response = await fetch(new URL(path, upstream), { headers: { accept } });
      if (!response.ok) throw new Error(`registry answered ${response.status} for ${path}`);
      const temp = `${file}.${process.pid}.tmp`;
      writeFileSync(temp, Buffer.from(await response.arrayBuffer()));
      renameSync(temp, file);
    }
    const body = readFileSync(file);
    return path.endsWith('.tgz')
      ? { type: 'application/octet-stream', body }
      : { type: 'application/json', encoding: 'gzip', body: gzipSync(body) };
  };
}

export async function startBenchServer({ files, upstream, cacheDir, network }) {
  const registry = registryCache(upstream, cacheDir);
  const profile = NETWORKS[network];
  const log = [];
  const failures = [];
  let linkFreeAt = 0;

  async function send(response, body) {
    if (profile === null) return void response.end(body);
    for (let offset = 0; offset < body.length; offset += CHUNK) {
      const chunk = body.subarray(offset, offset + CHUNK);
      const now = performance.now();
      linkFreeAt = Math.max(now, linkFreeAt) + (chunk.length / profile.bytesPerSecond) * 1000;
      await sleep(linkFreeAt - now);
      response.write(chunk);
    }
    response.end();
  }

  async function answer(request) {
    const path = decodeURIComponent(new URL(request.url, 'http://bench.invalid').pathname);
    if (path === '/') return { type: 'text/html', body: Buffer.from(PAGE), cache: 'no-store' };
    const file = files.get(path);
    if (file !== undefined) {
      // The browser asks for the service worker script again to see if it changed: a 304.
      if (request.headers['if-none-match'] === file.etag) return { status: 304 };
      log.push({ kind: 'rifty', path, bytes: file.gzip.length });
      return {
        type: 'text/javascript',
        encoding: 'gzip',
        etag: file.etag,
        body: file.gzip,
        cache: path === '/sw.js' ? 'no-cache' : 'public, max-age=31536000, immutable',
      };
    }
    if (path.startsWith('/npm-registry/')) {
      const name = path.slice('/npm-registry/'.length);
      const found = await registry(name, request.headers.accept ?? '*/*');
      log.push({ kind: 'npm', path: name, bytes: found.body.length });
      return found;
    }
    throw new Error(`${request.method} ${path} is nothing the bench serves`);
  }

  const server = createServer(async (request, response) => {
    try {
      if (profile !== null) await sleep(profile.latencyMs);
      const { status = 200, type, encoding, etag, body, cache } = await answer(request);
      if (status === 304) return void response.writeHead(304).end();
      response.writeHead(200, {
        'content-type': type,
        'content-length': body.length,
        ...(encoding === undefined ? {} : { 'content-encoding': encoding }),
        ...(etag === undefined ? {} : { etag }),
        ...(cache === undefined ? {} : { 'cache-control': cache }),
      });
      await send(response, body);
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
      response.writeHead(502).end(String(error));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    log,
    failures,
    close() {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}
