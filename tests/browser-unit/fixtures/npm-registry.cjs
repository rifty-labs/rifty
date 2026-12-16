const registry = require('npm-registry-fetch');
const { Agent } = require('@npmcli/agent');
const https = require('node:https');
const [base, proxy] = process.argv.slice(2);
const rows = {};
const error = (e) => (e.body ? [e.code, e.body] : e.feature || e.message);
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
    const r = await get('/ms', { headers: { 'pacote-req-type': 'packument' } });
    etag = r.headers.get('etag');
    return [r.status, etag, await r.json()];
  });
  await cell('conditional', async () => {
    const r = await get('/ms', { headers: { 'if-none-match': etag } });
    return [r.status, r.headers.get('etag'), await r.text()];
  });
  await cell('gzip', async () => (await get('/gzip')).json());
  await cell('tarball', async () =>
    (await (await get('/ms/-/ms-2.1.3.tgz')).buffer()).toString('base64'),
  );
  await cell('parallel', () =>
    Promise.all(
      Array.from({ length: 15 }, async (_, i) =>
        (await get('/parallel/' + i, { headers: { 'x-id': String(i) } })).text(),
      ),
    ),
  );
  const agent = new Agent({ maxSockets: 1, keepAlive: true });
  await cell('reuse', async () => [await call('/one', agent), await call('/two', agent)]);
  await cell('redirect', async () => (await get('/redirect')).text());
  for (const code of [404, 401]) await cell(code, async () => (await get('/' + code)).text());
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
        body: require('node:fs').readFileSync(__dirname + '/audit.gz'),
      })
    ).json(),
  );
  for (const name of ['authorization', 'proxy-authorization', 'cookie', 'npm-otp']) {
    await cell(name, () => call('/credentials', agent, { headers: { [name]: 'fixture' } }));
  }
  for (const protocol of ['http', 'https', 'socks5h']) {
    const owner = new Agent({ proxy: protocol + '://' + proxy });
    await cell(protocol, () => call('/proxy', owner));
    owner.destroy();
  }
  agent.destroy();
  console.log('@@REG' + JSON.stringify(rows) + 'REG@@');
}
main().catch((e) => console.error(e.stack));
