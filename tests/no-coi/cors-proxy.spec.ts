/**
 * The host's `corsProxy` (ADR-0742), COI and no-COI: sites nobody can reach but through it, so an
 * answer is the proxy's. git's requests are answered by Git itself.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createSecureServer } from 'node:http2';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootOwner, closeOwner, execLine } from '../browser-unit/fixtures.ts';
import { expect, test } from './fixtures/test.ts';

test.use({
  launchOptions: {
    args: [
      '--host-resolver-rules=MAP proxy.test 127.0.0.1, MAP open.test 127.0.0.1, MAP next.test 127.0.0.1',
      '--no-proxy-server',
    ],
  },
  ignoreHTTPSErrors: true,
});
test.skip(({ browserName }) => browserName !== 'chromium', '--host-resolver-rules is Chromium');

let home: string;
let server: ReturnType<typeof createSecureServer>;
const seen: string[] = [];

test.beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'rifty-cors-proxy-'));
  const [key, cert] = [join(home, 'key'), join(home, 'cert')];
  const request = 'req -x509 -newkey rsa:2048 -nodes -subj /CN=proxy.test -days 1'.split(' ');
  execFileSync('openssl', [...request, '-keyout', key, '-out', cert], { stdio: 'pipe' });
  const name = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
  const git = (...rest: string[]) => execFileSync('git', [...name, ...rest], { cwd: home });
  git('init', '-q', '-b', 'main', 'work');
  writeFileSync(join(home, 'work/a'), 'cloned\n');
  git('-C', 'work', 'add', 'a');
  git('-C', 'work', 'commit', '-qm', 'one');
  git('clone', '-q', '--bare', 'work', 'repo.git');

  server = createSecureServer({ key: readFileSync(key), cert: readFileSync(cert) });
  server.on('request', async (req, res) => {
    const url = new URL(req.url, 'https://proxy.test');
    const login = req.headers.authorization ?? 'no login';
    // Two sites that let a page read them.
    const own = /^(open|next)\.test(:\d+)$/.exec(String(req.headers[':authority']));
    if (own && req.method !== 'OPTIONS') {
      seen.push(`${own[1]} itself, ${login}`);
      res.setHeader('access-control-allow-origin', '*');
      if (own[1] === 'next') return res.end('after');
      return res.writeHead(302, { location: `https://next.test${own[2]}/` }).end();
    }
    const [, host = '', path = ''] = /^\/cors\/([^/]+)(\/.*)$/.exec(url.pathname) ?? [];
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-headers', '*, authorization');
    if (req.method === 'OPTIONS') return res.end();
    const { cookie, referer, authorization, 'private-token': token } = req.headers;
    seen.push(`${req.method} ${host}${path}${url.search}`);
    if (path !== '/direct' && (cookie || referer || authorization || token))
      seen.push('a header of the page or a login');
    if (path === '/moved') return res.writeHead(302, { location: '/cors/files.test/new' }).end();
    if (path === '/away') return res.writeHead(302, { location: '/cors/other.test/' }).end();
    if (path.startsWith('/private.git/'))
      return res.writeHead(401, { 'www-authenticate': 'Basic realm="git"' }).end();
    if (!path.startsWith('/repo.git/')) return res.end(`${host}${path}${url.search}`);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const input = Buffer.concat(chunks);
    const answer = execFileSync('git', ['http-backend'], {
      input,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        GIT_PROJECT_ROOT: home,
        GIT_HTTP_EXPORT_ALL: '1',
        PATH_INFO: path,
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: req.method,
        CONTENT_TYPE: req.headers['content-type'] ?? '',
        CONTENT_LENGTH: String(input.length),
      },
    });
    const end = answer.indexOf('\r\n\r\n');
    const type = /Content-Type: ([^\r\n]+)/i.exec(answer.subarray(0, end).toString())?.[1];
    if (type) res.setHeader('content-type', type);
    res.end(answer.subarray(end + 4));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
});
test.afterAll(() => {
  server.close();
  rmSync(home, { recursive: true, force: true });
});

const PROGRAM = `
import https from 'node:https';
const told = (error) => [error, error.cause].map((e) => e?.message ?? '').join(' ');
const get = (url, options = {}) => new Promise((resolve) => {
  https.get(url, options, (res) => {
    let body = '';
    res.on('data', (chunk) => { body += chunk; });
    res.on('end', () => resolve(res.statusCode + ' ' + body));
  }).on('error', (error) => resolve(told(error)));
});
const ask = (url, init) => fetch(url, init).then(async (r) => [r.status, r.redirected, r.url, await r.text()].join(' '), told);
const site = 'https://site.test';
const proxy = process.argv[2];
console.log(await ask(site + '/a?b=c', { headers: { cookie: 'k=v', referer: 'https://x.test/' } }));
console.log(await get(site + '/a?b=c'));
console.log(await ask(site + '/moved'));
console.log(await get(site + '/moved'));
console.log(await ask(proxy + '/site.test/direct'));
for (const send of [ask, get]) {
  console.log(await send(site + '/away'));
  console.log(await send(site + '/a', { headers: { authorization: 'Bearer t' } }));
  console.log(await send(site + '/a', { headers: { 'private-token': 't' } }));
  console.log(await send(site + '/a', { method: 'DELETE' }));
  console.log(await send('https://unlisted.test/'));
}
`;

const oracle = `http://localhost:${process.env.RIFTY_NO_COI_ORACLE_PORT ?? 5412}/unit-harness.html`;

for (const coi of [true, false])
  test(`a site without CORS answers through the host's proxy (COI ${coi})`, async ({ page }) => {
    test.setTimeout(120_000);
    const { port } = server.address() as AddressInfo;
    const open = [`https://open.test:${port}`, `https://next.test:${port}`];
    const corsProxy = {
      url: `https://proxy.test:${port}/cors/`,
      origins: ['https://site.test', 'https://files.test', ...open],
    };
    await page.goto(coi ? oracle : '/no-coi-harness.html');
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(coi);
    if (coi)
      await bootOwner(page, { workspaceId: 'cors-proxy', template: 'hidden-empty', corsProxy });
    const sdk = coi
      ? undefined
      : await page.evaluateHandle(
          async ({ root, corsProxy }) => {
            const { createSandbox } = (await import(
              `/@fs${root}/packages/rifty/src/index.ts`
            )) as typeof import('../../packages/rifty/src/index.ts');
            const sandbox = await createSandbox({
              requireCrossOriginIsolation: false,
              skipServiceWorker: true,
              toolchain: {
                workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
                corsProxy,
              },
            });
            await sandbox.fs.mkdir('/app', { recursive: true });
            return { sandbox, project: sandbox.project({ root: '/app' }) };
          },
          { root: process.cwd(), corsProxy },
        );
    const run = (line: string) =>
      !sdk
        ? execLine(page, line)
        : sdk.evaluate(async ({ project }, line) => {
            const { exitCode, stdout, stderr } = await project.run(line).completion;
            return { exit: exitCode, out: stdout + stderr };
          }, line);
    try {
      const write = `node -e "require('fs').writeFileSync('a.mjs', Buffer.from('${Buffer.from(PROGRAM).toString('base64')}', 'base64'))"`;
      expect(await run(write)).toEqual({ exit: 0, out: '' });
      seen.length = 0;
      const { exit, out } = await run(`node a.mjs ${corsProxy.url.slice(0, -1)}`);
      expect(exit, out).toBe(0);
      const refused = [
        /corsProxy\.redirect.*https:\/\/other\.test/,
        // Straight to a site that nobody finds.
        /https:\/\/site\.test.*`corsProxy` for this site only reads, and takes no login/,
        /https:\/\/site\.test.*`corsProxy` for this site only reads, and takes no login/,
        /https:\/\/site\.test.*`corsProxy` for this site only reads, and takes no login/,
        /https:\/\/unlisted\.test.*there is the host's `corsProxy` option/,
      ];
      const lines = out.split('\n').filter((line) => !/^\(|^$/.test(line));
      const expected = [
        '200 false https://site.test/a?b=c site.test/a?b=c',
        '200 site.test/a?b=c',
        '200 true https://files.test/new files.test/new',
        '200 files.test/new',
        // Asked by the program itself, the proxy is a site as any other.
        `200 false ${corsProxy.url}site.test/direct site.test/direct`,
        ...refused,
        ...refused,
      ];
      expect(lines, out).toHaveLength(expected.length);
      for (const [at, line] of expected.entries())
        if (typeof line === 'string') expect(lines[at]).toBe(line);
        else expect(lines[at]).toMatch(line);
      const moved = ['GET site.test/moved', 'GET files.test/new'];
      const away = ['GET site.test/away', 'GET other.test/'];
      expect(seen).toEqual([
        ...['GET site.test/a?b=c', 'GET site.test/a?b=c', ...moved, ...moved],
        ...['GET site.test/direct', ...away, ...away],
      ]);

      // With a login a listed site is asked itself; the site it sends on to gets no login, nor does the proxy.
      seen.length = 0;
      const moved2 = await run(
        `node -e "const u='${open[0]}/', headers={authorization:'Bearer t'};fetch(u,{headers}).then(async(r)=>{console.log(await r.text(), r.url);require('https').get(u,{headers},(r)=>r.on('data',(d)=>console.log(String(d))))})"`,
      );
      expect(moved2).toEqual({ exit: 0, out: `after ${open[1]}/\nafter\n` });
      const asked = ['open itself, Bearer t', 'next itself, no login'];
      expect(seen).toEqual([...asked, ...asked]);

      seen.length = 0;
      const clone = await run('git clone https://site.test/repo.git copy');
      expect(clone.exit, clone.out).toBe(0);
      expect((await run('cat copy/a')).out).toBe('cloned\n');
      expect(seen).toEqual([
        'GET site.test/repo.git/info/refs?service=git-upload-pack',
        'POST site.test/repo.git/git-upload-pack',
      ]);
      const push = await run('git -C copy push origin main:other');
      expect(push.exit).not.toBe(0);
      expect(push.out).toContain('only reads, and takes no login');
      // git gives the login once it is asked for.
      seen.length = 0;
      const login = await run('git ls-remote https://me:key@site.test/private.git');
      expect(login.exit).not.toBe(0);
      expect(login.out).toContain('RIFTY_GIT_CORS_PROXY');
      expect(login.out).not.toContain('key');
      const unlisted = await run('git ls-remote https://unlisted.test/repo.git');
      expect(unlisted.exit).not.toBe(0);
      expect(unlisted.out).toMatch(/git\.cors.*corsProxy/s);
      expect(seen).toEqual(['GET site.test/private.git/info/refs?service=git-upload-pack']);
    } finally {
      if (coi) await closeOwner(page);
      else await sdk?.evaluate(({ sandbox }) => sandbox.dispose());
    }
  });

test('no-COI: a composition without net has the proxy for fetch, in a child too', async ({
  page,
}) => {
  const { port } = server.address() as AddressInfo;
  await page.goto('/no-coi-harness.html');
  const outs = await page.evaluate(
    async ({ root, url }) => {
      const { createSandbox } = (await import(
        `/@fs${root}/packages/rifty/src/index.ts`
      )) as typeof import('../../packages/rifty/src/index.ts');
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${root}/tests/no-coi/fixtures/no-coi-without-net-worker.ts`,
          corsProxy: { url, origins: ['https://site.test'] },
        },
      });
      try {
        await sandbox.fs.writeFile(
          '/app/a.mjs',
          "const r = await fetch('https://site.test/a'); console.log(r.status, r.url, await r.text());",
        );
        await sandbox.fs.writeFile(
          '/app/parent.cjs',
          "require('node:child_process').fork('a.mjs', { stdio: 'inherit' });",
        );
        const project = sandbox.project({ root: '/app' });
        const outs: string[] = [];
        for (const file of ['a.mjs', 'parent.cjs']) {
          const { stdout, stderr } = await project.run(`node ${file}`).completion;
          outs.push(stdout + stderr);
        }
        return outs;
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), url: `https://proxy.test:${port}/cors` },
  );
  expect(outs).toEqual(Array(2).fill('200 https://site.test/a site.test/a\n'));
});
