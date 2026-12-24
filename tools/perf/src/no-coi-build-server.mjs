/**
 * The embedder's origin: the page without COOP/COEP, rifty's files, the npm registry behind
 * `/npm-registry/` and the dependency snapshot at `SNAPSHOT_PATH`. Every answer is logged.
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
/** The producer's Brotli archive as an HTTP representation of the TAR (packages/workbench/README.md). */
export const SNAPSHOT_PATH = '/snapshot/no-coi-build.tar';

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

/** Widest monotonic bracket around a wall-clock millisecond edge `wallOrigin` keeps: its error is half. */
const EDGE_MS = 0.02;

/**
 * The wall clock at `performance.now()` 0, read now at a millisecond's edge, within `EDGE_MS / 2`;
 * an edge Node was off the CPU across is read again. The page's `readyAt` is anchored to the wall
 * clock in its browser, launched per scenario; Node's `performance.timeOrigin` as the process starts,
 * minutes and scenarios before. Wall and monotonic clocks drift apart (70 ms in one series on macOS):
 * anchored per server, the two anchors are seconds apart, not a `run`.
 */
export function wallOrigin() {
  for (let edges = 0; edges < 100; edges++) {
    let from = performance.now();
    const wall = Date.now();
    let next;
    for (;;) {
      const at = performance.now();
      next = Date.now();
      if (next !== wall) break;
      from = at;
    }
    // The wall reached `next` after `from` and before `to`.
    const to = performance.now();
    if (to - from <= EDGE_MS) return next - (from + to) / 2;
  }
  throw new Error(`no wall-clock edge read within ${EDGE_MS} ms in 100`);
}

/**
 * `send(response, body, sent)` over `network`'s link, one for all of a server's answers. `sent`:
 * `[time, bytes]` on `clock` as each part is handed to the socket, read before the write (on a
 * paced link, once the link frees the part): the page can get a byte before the write returns.
 */
export function createLink(network, clock) {
  const profile = NETWORKS[network];
  let linkFreeAt = 0;
  return async (response, body, sent) => {
    if (profile === null) {
      sent?.push([clock(), body.length]);
      return void response.end(body);
    }
    for (let offset = 0; offset < body.length; offset += CHUNK) {
      const chunk = body.subarray(offset, offset + CHUNK);
      const now = performance.now();
      linkFreeAt = Math.max(now, linkFreeAt) + (chunk.length / profile.bytesPerSecond) * 1000;
      await sleep(linkFreeAt - now);
      sent?.push([clock(), chunk.length]);
      response.write(chunk);
    }
    response.end();
  };
}

/** `snapshot`: the produced archive, or undefined where the route has none. */
export async function startBenchServer({ files, upstream, cacheDir, network, snapshot }) {
  const origin = wallOrigin();
  const clock = () => origin + performance.now();
  const send = createLink(network, clock);
  const registry = registryCache(upstream, cacheDir);
  const profile = NETWORKS[network];
  const log = [];
  const failures = [];

  /** `at`: when the request arrived, on the clock the page's `readyAt` reads; `sent`: rifty's bytes as handed to the socket. */
  async function answer(request, at) {
    const path = decodeURIComponent(new URL(request.url, 'http://bench.invalid').pathname);
    if (path === '/') return { type: 'text/html', body: Buffer.from(PAGE), cache: 'no-store' };
    const file = files.get(path);
    if (file !== undefined) {
      // The browser asks for the service worker script again to see if it changed: a 304.
      if (request.headers['if-none-match'] === file.etag) return { status: 304 };
      const entry = { kind: 'rifty', path, at, sent: [] };
      log.push(entry);
      // A runtime file's name has no content hash: it revalidates (packages/rifty/README.md).
      const revalidated = path === '/sw.js' || file.type !== 'text/javascript';
      return {
        sent: entry.sent,
        type: file.type,
        encoding: 'gzip',
        etag: file.etag,
        body: file.gzip,
        cache: revalidated ? 'no-cache' : 'public, max-age=31536000, immutable',
      };
    }
    if (path === SNAPSHOT_PATH && snapshot !== undefined) {
      if (!/\bbr\b/u.test(request.headers['accept-encoding'] ?? ''))
        throw new Error(`${SNAPSHOT_PATH}: the browser does not accept br`);
      log.push({ kind: 'snapshot', path, bytes: snapshot.length, at });
      return { type: 'application/x-tar', encoding: 'br', body: snapshot, cache: 'no-store' };
    }
    if (path.startsWith('/npm-registry/')) {
      const name = path.slice('/npm-registry/'.length);
      const found = await registry(name, request.headers.accept ?? '*/*');
      log.push({ kind: 'npm', path: name, bytes: found.body.length, at });
      return found;
    }
    throw new Error(`${request.method} ${path} is nothing the bench serves`);
  }

  const server = createServer(async (request, response) => {
    const at = clock();
    try {
      if (profile !== null) await sleep(profile.latencyMs);
      const { status = 200, type, encoding, etag, body, cache, sent } = await answer(request, at);
      if (status === 304) return void response.writeHead(304).end();
      response.writeHead(200, {
        'content-type': type,
        'content-length': body.length,
        ...(encoding === undefined ? {} : { 'content-encoding': encoding }),
        ...(etag === undefined ? {} : { etag }),
        ...(cache === undefined ? {} : { 'cache-control': cache }),
      });
      await send(response, body, sent);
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
