const { Client } = require('undici-pnpm');
const { createHash } = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const origin = process.argv[2];
const client = new Client(origin);
let connects = 0;

client.on('connect', () => connects++);
async function request(c, path, opts = {}) {
  const { statusCode, headers, body } = await c.request({ method: 'GET', path, ...opts });
  const chunks = [];
  for await (const chunk of body) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  return [
    statusCode,
    headers.etag,
    headers['content-encoding'] === 'gzip' ? gunzipSync(bytes) : bytes,
  ];
}
async function text(c, path, opts) {
  const [status, tag, b] = await request(c, path, opts);
  return [status, tag, b.toString()];
}
async function separate(fn) {
  const c = new Client(origin);
  try {
    return await fn(c);
  } finally {
    await c.destroy();
  }
}
async function interrupted(path) {
  const controller = new AbortController();
  const { body } = await client.request({ path, method: 'GET', signal: controller.signal });
  const part = await new Promise((resolve, reject) =>
    body.once('error', reject).once('data', resolve),
  );
  const failure = new Promise((resolve) =>
    body.once('error', (e) => resolve(e.code)).once('end', () => resolve('end')),
  );
  if (path === '/abort') controller.abort();
  else await separate((c) => text(c, '/reset'));
  return [part.toString(), await failure];
}
async function main() {
  const out = {};
  out.get = await text(client, '/ms');
  out.gzip = await text(client, '/gzip');
  out.conditional = await text(client, '/ms', { headers: { 'if-none-match': out.get[1] } });
  out.resetContent = await text(client, '/reset-content');
  out.zero = await text(client, '/zero');
  out.query = await text(client, '/many/query?version=1%2B2&v=3');
  out.missing = await text(client, '/404');
  const [status, , tar] = await request(client, '/npm.tgz');
  out.tar = [status, tar.length, createHash('sha256').update(tar).digest('hex')];
  out.connections = connects;
  // Undici intentionally closes a connection after HEAD.
  out.head = await text(client, '/ms', { method: 'HEAD' });
  out.post = await text(client, '/-/npm/v1/security/advisories/bulk', {
    method: 'POST',
    body: Buffer.from('test audit'),
  });
  out.parallel = await Promise.all(
    Array.from({ length: 16 }, (_, i) =>
      separate((c) => text(c, `/many/${i}`, { headers: { 'x-id': String(i) } })),
    ),
  );
  out.abort = await interrupted('/abort');
  out.reset = await interrupted('/cut');
  out.after = await text(client, '/ms');
  console.log(`@@SOCKET${JSON.stringify(out)}@@`);
}
main()
  .catch((e) => {
    console.error(e.stack);
    process.exitCode = 1;
  })
  .finally(() => client.destroy());
