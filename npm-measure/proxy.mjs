import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
// Caching front of the npm registry: Node's npm and the browser meet the same bytes at the same speed.
import { createServer } from 'node:http';
const dir = process.argv[2];
mkdirSync(dir, { recursive: true });
const mem = new Map();
const inflight = new Map();
let hits = 0;
let misses = 0;
const load = async (req, body) => {
  const h = { accept: req.headers.accept ?? '*/*' };
  for (const k of ['content-type', 'content-encoding']) if (req.headers[k]) h[k] = req.headers[k];
  const enc = /gzip/.test(req.headers['accept-encoding'] ?? '') ? 'gzip' : 'identity';
  const key = createHash('sha1')
    .update([req.method, req.url, h.accept, enc].join('\n'))
    .update(body)
    .digest('hex');
  if (mem.has(key)) {
    hits++;
    return mem.get(key);
  }
  const f = `${dir}/${key}`;
  if (existsSync(f)) {
    hits++;
    const r = { ...JSON.parse(readFileSync(`${f}.json`, 'utf8')), body: readFileSync(f) };
    mem.set(key, r);
    return r;
  }
  if (inflight.has(key)) return inflight.get(key);
  misses++;
  const p = (async () => {
    const { request } = await import('node:https');
    const r = await new Promise((ok, bad) => {
      const q = request(
        `https://registry.npmjs.org${req.url}`,
        { method: req.method, headers: { ...h, 'accept-encoding': enc } },
        (res) => {
          const c = [];
          res.on('data', (d) => c.push(d));
          res.on('end', () =>
            ok({
              status: res.statusCode,
              headers: Object.fromEntries(
                [
                  'content-type',
                  'content-encoding',
                  'etag',
                  'last-modified',
                  'cache-control',
                  'vary',
                ]
                  .filter((k) => res.headers[k])
                  .map((k) => [k, res.headers[k]]),
              ),
              body: Buffer.concat(c),
            }),
          );
          res.on('error', bad);
        },
      );
      q.on('error', bad);
      q.end(body);
    });
    if (r.status === 200) {
      writeFileSync(f, r.body);
      writeFileSync(`${f}.json`, JSON.stringify({ status: r.status, headers: r.headers }));
      mem.set(key, r);
    }
    return r;
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
};
createServer(async (req, res) => {
  const c = [];
  for await (const d of req) c.push(d);
  try {
    if (req.url === '/__stat') return res.end(JSON.stringify({ hits, misses }));
    const r = await load(req, Buffer.concat(c));
    if (r.headers.etag && req.headers['if-none-match'] === r.headers.etag) {
      res.writeHead(304, r.headers);
      return res.end();
    }
    res.writeHead(r.status, { ...r.headers, 'content-length': r.body.length });
    res.end(r.body);
  } catch (e) {
    res.writeHead(502);
    res.end(String(e));
  }
}).listen(5861, '127.0.0.1');
