import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createSecureServer } from 'node:http2';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootOwner, closeOwner, execLine } from '../browser-unit/fixtures.ts';
import { expect, test } from './fixtures/test.ts';

const args = [
  '--host-resolver-rules=MAP proxy.test 127.0.0.1, MAP host.test 127.0.0.1',
  '--no-proxy-server',
];
test.use({ launchOptions: { args }, ignoreHTTPSErrors: true });
test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium streams the POST over HTTP/2');

let home: string;
let server: ReturnType<typeof createSecureServer>;
const seen: string[] = [];
const authorization: string[] = [];

test.beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'rifty-git-proxy-'));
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
  git('-C', 'repo.git', 'config', 'http.receivepack', 'true');

  server = createSecureServer({ key: readFileSync(key), cert: readFileSync(cert) });
  server.on('request', async (req, res) => {
    const url = new URL(req.url, 'https://proxy.test');
    const match = /^\/(\w+)\/host\.test:\d+(\/repo\.git\/.*)/.exec(url.pathname);
    if (!match) return res.writeHead(404).end();
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-headers', '*, authorization');
    if (req.method === 'OPTIONS') return res.end();
    authorization.push(req.headers.authorization ?? 'none');
    seen.push(`${match[1]} ${req.method}`);
    if (match[1] === 'refuse') return res.writeHead(403).end();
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
        PATH_INFO: match[2],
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

const oracle = `http://localhost:${process.env.RIFTY_NO_COI_ORACLE_PORT ?? 5412}/unit-harness.html`;
function addresses() {
  const { port } = server.address() as AddressInfo;
  return { url: `https://host.test:${port}/repo.git`, proxy: `https://proxy.test:${port}` };
}

test('Workbench terminal proxy from initial state, command prefix and export', async ({ page }) => {
  const { url, proxy } = addresses();
  await page.goto(oracle);
  await bootOwner(page, {
    workspaceId: 'git-cors-env',
    template: 'hidden-empty',
    initialTerminalState: { cwd: '/', env: { RIFTY_GIT_CORS_PROXY: `${proxy}/embed` } },
  });
  try {
    for (const which of ['embed', 'override', 'session']) {
      if (which === 'session')
        expect((await execLine(page, `export RIFTY_GIT_CORS_PROXY=${proxy}/session`)).exit).toBe(0);
      seen.length = 0;
      const assignment = which === 'override' ? `RIFTY_GIT_CORS_PROXY=${proxy}/override ` : '';
      const result = await execLine(page, `${assignment}git clone ${url} ${which}`);
      expect(result.exit, result.out).toBe(0);
      expect(seen).toEqual([`${which} GET`, `${which} POST`]);
    }
  } finally {
    await closeOwner(page);
  }
});

for (const coi of [true, false]) {
  test(`git uses the command proxy (COI ${coi})`, async ({ page }) => {
    const { url, proxy } = addresses();
    const set = `RIFTY_GIT_CORS_PROXY=${proxy}/first`;
    await page.goto(coi ? oracle : '/no-coi-harness.html');
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(coi);
    if (coi) await bootOwner(page, { workspaceId: 'git-cors', template: 'hidden-empty' });
    const sdk = coi
      ? undefined
      : await page.evaluateHandle(async (root) => {
          const { createSandbox } = (await import(
            `/@fs${root}/packages/rifty/src/index.ts`
          )) as typeof import('../../packages/rifty/src/index.ts');
          const sandbox = await createSandbox({
            requireCrossOriginIsolation: false,
            skipServiceWorker: true,
            toolchain: {
              workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
            },
          });
          await sandbox.fs.mkdir('/app', { recursive: true });
          return { sandbox, project: sandbox.project({ root: '/app' }) };
        }, process.cwd());
    const run = (line: string, env?: Record<string, string>) => {
      seen.length = authorization.length = 0;
      return !sdk
        ? execLine(page, line)
        : sdk.evaluate(
            async ({ project }, { line, env }) => {
              const { exitCode, stdout, stderr } = await project.run(line, { env }).completion;
              return { exit: exitCode, out: stdout + stderr };
            },
            { line, env },
          );
    };
    const ok = async (line: string, env?: Record<string, string>) => {
      const result = await run(line, env);
      expect(result.exit, result.out).toBe(0);
      return result.out;
    };
    try {
      for (const command of [
        `${set} git clone ${url} prefix && cat prefix/a`,
        `export ${set}; git clone ${url} exported && cat exported/a`,
      ]) {
        expect(await ok(command)).toContain('cloned');
        expect(seen).toEqual(['first GET', 'first POST']);
      }
      // create-gatsby and @npmcli/git pass their flags after the destination.
      for (const [dest, argv] of [
        ['gatsby', ['clone', url, 'gatsby', '--recursive', '--depth=1', '--quiet']],
        ['npmgit', ['clone', '-b', 'main', url, 'npmgit', '--recurse-submodules', '--depth=1']],
      ] as const) {
        const child = `require("node:child_process").execFile("git",${JSON.stringify(argv)},(e,out,err)=>{if(e)throw e;console.log("cloned")})`;
        expect(await ok(`${set} node -e '${child}'`)).toContain('cloned');
        expect((await ok(`git -C ${dest} config submodule.active`)).trim()).toBe('.');
        expect((await ok(`cat ${dest}/a`)).trim()).toBe('cloned');
      }
      if (sdk) {
        await ok(`git clone ${url} sdk`, { RIFTY_GIT_CORS_PROXY: `${proxy}/sdk` });
        expect(seen).toEqual(['sdk GET', 'sdk POST']);
      }
      await ok('unset RIFTY_GIT_CORS_PROXY');
      await ok(`echo '{"scripts":{"refs":"git ls-remote ${url}"}}' > package.json`);
      const second = `RIFTY_GIT_CORS_PROXY=${proxy}/second`;
      for (const command of [
        `sh -c 'git ls-remote ${url}'`,
        'npm run refs',
        `node -e 'require("child_process").execFile("git",["ls-remote","${url}"],(err,out)=>{if(err)throw err;console.log(out)})'`,
        ...(coi
          ? [
              `node -e 'require("child_process").execFileSync("git",["ls-remote","${url}"],{stdio:"inherit"})'`,
            ]
          : []),
      ]) {
        expect(await ok(`${second} ${command}`)).toContain('refs/heads/main');
        expect(seen).toEqual(['second GET']);
      }
      await ok(
        'cd prefix && git config user.name tester && git config user.email t@example.com && cd ..',
      );
      await ok('mkdir prefix/sub');
      for (const via of ['first', 'second', 'third']) {
        for (const verb of [
          'fetch',
          'pull',
          `push origin main:refs/heads/${via}-${coi}`,
          'ls-remote origin',
        ]) {
          const git = {
            first: 'git',
            second: `${second} git`,
            third: `git -c http.corsProxy=${proxy}/third`,
          }[via];
          await ok(`cd prefix && ${git} ${verb} && cd ..`);
          expect(seen).toContain(`${via} GET`);
          if (verb.startsWith('push')) expect(seen).toContain(`${via} POST`);
          expect(new Set(seen.map((entry) => entry.split(' ')[0]))).toEqual(new Set([via]));
        }
      }
      expect(await ok(`cd prefix/sub && git ls-remote ${url} && cd ../..`)).toContain(
        'refs/heads/main',
      );
      expect(seen).toEqual(['first GET']);
      const direct = await run('cd prefix && RIFTY_GIT_CORS_PROXY= git ls-remote origin');
      expect(direct.exit).toBe(128);
      expect(direct.out).toContain('git.cors');
      expect(seen).toEqual([]);
      if (coi) await ok('cd ..');
      const auth = set.replace('proxy.test', 'private:secret@proxy.test');
      await ok(`${auth} git clone ${url} login`);
      expect(authorization).toEqual(
        Array(2).fill(`Basic ${Buffer.from('private:secret').toString('base64')}`),
      );
      expect(await ok('cat login/.git/config')).not.toMatch(/private|secret/);
      const failed = await run(`${auth.replace('/first', '/refuse')} git clone ${url} refused`);
      expect(failed.exit).toBe(128);
      expect(failed.out).not.toMatch(/private|secret/);
      expect(seen).toEqual(['refuse GET']);
      await ok('test ! -e refused');
      const both = url.replace('host.test', 'sender:password@host.test');
      await ok(`cd prefix && git config remote.origin.url ${both} && cd ..`);
      for (const verb of [
        `clone ${both} failed`,
        'fetch',
        'pull',
        'push origin main',
        'ls-remote origin',
      ]) {
        const conflict = await run(`cd prefix && ${auth} git ${verb}`);
        expect(conflict.exit).toBe(128);
        expect(conflict.out).toContain('Authorization');
        expect(conflict.out).not.toMatch(/private|secret|sender|password/);
        expect(seen).toEqual([]);
        if (coi) await ok('cd ..');
      }
      await ok('test ! -e prefix/failed');
    } finally {
      if (sdk) await sdk.evaluate(({ sandbox }) => sandbox.dispose());
      else await closeOwner(page);
    }
  });
}
