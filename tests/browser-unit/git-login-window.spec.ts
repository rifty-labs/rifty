import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createSecureServer } from 'node:http2';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

// A 401 from the page's own origin, where a CORS proxy often stands, makes Chromium open a login window of
// its own to a request that may carry credentials, and the request waits for it.
// Named hosts: loopback stays in the port registry. HTTP/2: Chromium streams the POST of a clone.
const args = [
  '--host-resolver-rules=MAP own.test 127.0.0.1, MAP other.test 127.0.0.1',
  '--no-proxy-server',
];
test.use({ launchOptions: { args }, ignoreHTTPSErrors: true });

const FILES = `/@fs${process.cwd()}/packages`;
/** Clones, in the realm that runs it, and says what came of it. */
const PROGRAM = (own: string) => `
export async function run({ url, corsProxy }) {
  globalThis.Buffer = (await import('${own}${FILES}/io/src/index.ts')).Buffer;
  const { makeGit } = await import('${own}${FILES}/git/src/index.ts');
  const { gitFsOf, memoryVfs } = await import('${own}${FILES}/git/tests/memory-fs.ts');
  const vfs = memoryVfs();
  try {
    await makeGit({ fs: gitFsOf(vfs), dir: '/c', corsProxy }).clone({ url });
    return await vfs.readFileText('/c/a');
  } catch (error) {
    return String(error);
  }
}
if (typeof document === 'undefined') onmessage = async (event) => postMessage(await run(event.data));
`;

let home = '';
let seen: string[] = [];
let vite = '';
let server: ReturnType<typeof createSecureServer>;

test.beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'rifty-git-login-'));
  const [key, cert] = [join(home, 'key'), join(home, 'cert')];
  const request = 'req -x509 -newkey rsa:2048 -nodes -subj /CN=own.test -days 1'.split(' ');
  execFileSync('openssl', [...request, '-keyout', key, '-out', cert], { stdio: 'pipe' });
  const name = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
  const git = (...rest: string[]) => execFileSync('git', [...name, ...rest], { cwd: home });
  git('init', '-q', '-b', 'main', 'work');
  execFileSync('sh', ['-c', 'echo cloned > work/a'], { cwd: home });
  git('-C', 'work', 'add', 'a');
  git('-C', 'work', 'commit', '-qm', 'one');
  git('clone', '-q', '--bare', 'work', 'repo.git');

  server = createSecureServer({ key: readFileSync(key), cert: readFileSync(cert) });
  server.on('request', async (req, res) => {
    const url = new URL(req.url, 'https://own.test');
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-headers', '*, authorization');
    if (req.method === 'OPTIONS') return res.end();
    if (url.pathname === '/program.js') {
      res.setHeader('content-type', 'text/javascript');
      // The page's own policy, or it may not start this as a worker.
      res.setHeader('cross-origin-embedder-policy', 'credentialless');
      return res.end(PROGRAM(`https://${req.authority}`));
    }
    // The proxy: `/proxy/<host>/<path>`. It wants the login `me:new`.
    const path = /^\/proxy\/[^/]*(\/.*)/.exec(url.pathname)?.[1];
    if (path === undefined) {
      const page = await fetch(vite + req.url);
      for (const [name, value] of page.headers)
        if (/^(content-type|cross-origin-.*)$/.test(name)) res.setHeader(name, value);
      res.statusCode = page.status;
      return res.end(Buffer.from(await page.arrayBuffer()));
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const basic = req.headers.authorization?.replace('Basic ', '');
    const login = basic === undefined ? 'no login' : Buffer.from(basic, 'base64').toString();
    seen.push(`${req.method} ${login}${req.headers.cookie ? ' and a cookie' : ''}`);
    if (login !== 'me:new') {
      res.writeHead(401, { 'www-authenticate': 'Basic realm="git"' });
      return res.end();
    }
    const answer = execFileSync('git', ['http-backend'], {
      input: Buffer.concat(chunks),
      env: {
        PATH: process.env.PATH,
        HOME: home,
        GIT_PROJECT_ROOT: home,
        GIT_HTTP_EXPORT_ALL: '1',
        PATH_INFO: path,
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: req.method,
        CONTENT_TYPE: req.headers['content-type'] ?? '',
        CONTENT_LENGTH: String(Buffer.concat(chunks).length),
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

for (const realm of ['page', 'worker', 'blob worker'] as const) {
  test(`a login raises no window of the browser (${realm})`, async ({ page, baseURL }) => {
    vite = baseURL!;
    const { port } = server.address() as AddressInfo;
    const own = `https://own.test:${port}`;
    // Of the page's user: git takes it nowhere.
    await page.context().addCookies([{ name: 'login', value: '1', url: own, httpOnly: true }]);
    await page.goto(`${own}/unit-harness.html`);

    let windows = 0;
    const cdp = await page.context().newCDPSession(page);
    cdp.on('Fetch.requestPaused', ({ requestId }) =>
      cdp.send('Fetch.continueRequest', { requestId }),
    );
    cdp.on('Fetch.authRequired', ({ requestId }) => {
      windows++;
      const authChallengeResponse = { response: 'CancelAuth' } as const;
      return cdp.send('Fetch.continueWithAuth', { requestId, authChallengeResponse });
    });
    const patterns = [{ urlPattern: '*/proxy/*' }];
    await cdp.send('Fetch.enable', { handleAuthRequests: true, patterns });

    const clone = async (proxy: string, login: string) => {
      [seen, windows] = [[], 0];
      const input = { url: `https://${login}@host.test/repo.git`, corsProxy: `${proxy}/proxy` };
      const out = await page.evaluate(
        async ({ realm, input }) => {
          const program = `${location.origin}/program.js`;
          if (realm === 'page') return (await import(program)).run(input);
          const text = [await (await fetch(program)).text()];
          const blob = URL.createObjectURL(new Blob(text, { type: 'text/javascript' }));
          const worker = new Worker(realm === 'worker' ? program : blob, { type: 'module' });
          return new Promise((done, fail) => {
            worker.onmessage = (event) => done(event.data);
            worker.onerror = (event) => fail(new Error(event.message));
            worker.postMessage(input);
          });
        },
        { realm, input },
      );
      return { out, seen, windows };
    };

    // As git: the login goes once the server asks.
    const login = 'me:new';
    for (const origin of [own, `https://other.test:${port}`])
      expect(await clone(origin, login)).toEqual({
        out: 'cloned\n',
        seen: ['GET no login', `GET ${login}`, `POST ${login}`],
        windows: 0,
      });
    const refused = await clone(own, 'me:old');
    expect(refused).toMatchObject({ seen: ['GET no login', 'GET me:old'], windows: 0 });
    expect(refused.out).toContain("Authentication failed for 'https://host.test/repo.git/'");
  });
}
