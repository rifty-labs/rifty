const registry = require('npm-registry-fetch');
const { Agent } = require('@npmcli/agent');
const https = require('node:https');
const [base, proxy, direct] = process.argv.slice(2);
const rows = {};
const error = (e) =>
  e.body
    ? [e.code, e.body]
    : (e.feature === 'http.registry.redirect' ? undefined : e.feature) ||
      e.message.replaceAll(base, '<origin>');
const cell = async (name, run) => {
  try {
    rows[name] = await run();
  } catch (e) {
    rows[name] = error(e);
  }
};
const get = (path, options) =>
  registry(base + path, {
    fetchRetries: 0,
    npmCommand: 'install',
    authType: 'web',
    maxSockets: 15,
    ...options,
  });
const call = (path, agent, opts = {}) =>
  new Promise((resolve, reject) => {
    const req = https.get(base + path, { agent, ...opts }, (res) => {
      res.on('error', reject);
      res.on('end', () => resolve([res.statusCode, req.reusedSocket]));
      res.resume();
    });
    req.on('error', reject);
  });
async function main() {
  let etag;
  await cell('metadata', async () => {
    const r = await get('/ms', {
      npmSession: 'test-session',
      headers: { 'pacote-req-type': 'packument' },
    });
    etag = r.headers.get('etag');
    return [r.status, etag, await r.json()];
  });
  await cell('conditional', async () => {
    const r = await get('/ms', { npmSession: 'test-session', headers: { 'if-none-match': etag } });
    return [r.status, r.headers.get('etag'), await r.text()];
  });
  await cell('gzip', async () => (await get('/gzip')).json());
  await cell('tarball', async () =>
    (await (await get('/ms/-/ms-2.1.3.tgz')).buffer()).toString('base64'),
  );
  await cell('parallel', () =>
    Promise.all(
      Array.from({ length: 15 }, async (_, i) =>
        (await get(`/parallel/${i}`, { headers: { 'x-id': String(i) } })).text(),
      ),
    ),
  );
  const agent = new Agent({ maxSockets: 1, keepAlive: true });
  await cell('reuse', async () => [await call('/one', agent), await call('/two', agent)]);
  await cell('redirect', async () => (await get('/redirect')).text());
  for (const code of [404, 401]) await cell(code, async () => (await get(`/${code}`)).text());
  await cell('abort', async () => {
    const ac = new AbortController();
    const pending = get('/stall', { signal: ac.signal });
    setTimeout(() => ac.abort(), 100);
    return (await pending).text();
  });
  await cell('timeout', async () => (await get('/stall', { timeout: 200 })).text());
  await cell('truncated', async () => (await get('/cut')).text());
  await cell('audit', async () =>
    (
      await get('/-/npm/v1/security/advisories/bulk', {
        method: 'POST',
        headers: { 'content-encoding': 'gzip' },
        body: require('node:fs').readFileSync(`${__dirname}/audit.gz`),
      })
    ).json(),
  );
  for (const name of ['authorization', 'proxy-authorization', 'cookie', 'npm-otp']) {
    await cell(name, () => call('/credentials', agent, { headers: { [name]: 'fixture' } }));
  }
  for (const protocol of ['http', 'https', 'socks5h']) {
    const owner = new Agent({ proxy: `${protocol}://${proxy}` });
    await cell(protocol, () => call('/proxy', owner));
    owner.destroy();
  }
  await cell('auth', () => call('/credentials', agent, { auth: 'fixture' }));
  await cell('mixed', () => call('/credentials', agent, { headers: { 'NpM-OtP': 'fixture' } }));
  await cell(
    'userinfo',
    () =>
      new Promise((resolve, reject) => {
        https
          .get(`${base.replace('//', '//fixture@')}/credentials`, { agent }, (r) => {
            r.resume();
            resolve(r.statusCode);
          })
          .on('error', reject);
      }),
  );
  await cell(
    'raw',
    () =>
      new Promise((resolve, reject) => {
        require('node:tls')
          .connect(Number(proxy.split(':')[1]), '127.0.0.1', resolve)
          .on('error', reject);
      }),
  );
  for (const [key, value] of Object.entries({
    rejectUnauthorized: false,
    ca: 'fixture',
    cert: 'fixture',
    key: 'fixture',
    servername: 'elsewhere.invalid',
  })) {
    const owner = new Agent({ [key]: value });
    await cell(key, () => call('/tls', owner));
    owner.destroy();
  }
  await cell(
    'facts',
    () =>
      new Promise((resolve, reject) => {
        const facts = [];
        https
          .get(`${base}/facts`, { agent }, (r) => {
            r.resume();
            resolve(facts);
          })
          .on('error', reject)
          .on('socket', (s) => {
            s.on('secureConnect', () => facts.push('secureConnect'));
            for (const member of ['authorized', 'getPeerCertificate', 'getCipher']) {
              try {
                facts.push(member === 'authorized' ? s.authorized : !!s[member]());
              } catch (e) {
                facts.push(error(e));
              }
            }
          });
      }),
  );
  for (const key of ['host', 'port', 'write']) {
    class Moved extends https.Agent {
      createConnection(o) {
        if (key === 'host') o.host = '127.0.0.1';
        if (key === 'port') o.port = Number(proxy.split(':')[1]);
        const socket = require('node:tls').connect(o);
        if (key === 'write') socket.write('invalid HTTP\r\n\r\n');
        return socket;
      }
    }
    const moved = new Moved();
    await cell(key, () => call('/moved', moved));
    moved.destroy();
  }
  await cell('direct', async () =>
    (await registry(`${direct}/direct`, { fetchRetries: 0 })).text(),
  );
  await cell('cors', async () => (await registry(`${direct}/cors`, { fetchRetries: 0 })).text());
  const custom = new Agent({
    dns: {
      lookup: (_host, opts, cb) =>
        cb(null, ...(opts.all ? [[{ address: '127.0.0.1', family: 4 }]] : ['127.0.0.1', 4])),
    },
  });
  await cell('lookup', () => call('/lookup', custom));
  custom.destroy();
  agent.destroy();
  const script = `${__dirname}/nested.cjs`;
  await cell(
    'child',
    () =>
      new Promise((resolve, reject) => {
        require('node:child_process').execFile(process.execPath, [script, base], (e, out, err) =>
          e ? reject(Error(err)) : resolve(out.trim()),
        );
      }),
  );
  await cell(
    'worker',
    () =>
      new Promise((resolve, reject) => {
        const worker = new (require('node:worker_threads').Worker)(script, { workerData: base });
        worker.once('message', resolve).once('error', reject);
      }),
  );

  console.log(`@@REG${JSON.stringify(rows)}REG@@`);
}
main().catch((e) => console.error(e.stack));
