import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createSecureServer } from 'node:http2';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

const claim = 'node_modules/.rifty-install-stamp.json';
// Chromium streams upload-pack POSTs over HTTP/2. Route the test host to Git's CGI on loopback.
test.use({
  launchOptions: { args: ['--host-resolver-rules=MAP git.test 127.0.0.1', '--no-proxy-server'] },
  ignoreHTTPSErrors: true,
});
function upstream(home: string) {
  const key = join(home, 'git.key');
  const cert = join(home, 'git.crt');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-subj',
      '/CN=git.test',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '1',
    ],
    { stdio: 'pipe' },
  );
  return createSecureServer(
    { key: readFileSync(key), cert: readFileSync(cert) },
    async (req, res) => {
      const url = new URL(req.url, 'https://git.test');
      res.setHeader('access-control-allow-origin', '*');
      res.setHeader('access-control-allow-headers', '*');
      res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
      if (req.method === 'OPTIONS') return res.end();
      if (!['/upstream.git/info/refs', '/upstream.git/git-upload-pack'].includes(url.pathname)) {
        res.statusCode = 404;
        return res.end();
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const input = Buffer.concat(chunks);
      const response = execFileSync('git', ['http-backend'], {
        input,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_PROJECT_ROOT: home,
          GIT_HTTP_EXPORT_ALL: '1',
          PATH_INFO: url.pathname,
          QUERY_STRING: url.search.slice(1),
          REQUEST_METHOD: req.method,
          CONTENT_TYPE: req.headers['content-type'] ?? '',
          CONTENT_LENGTH: String(input.length),
        },
      });
      const split = response.indexOf('\r\n\r\n');
      const type = /Content-Type: ([^\r\n]+)/i.exec(response.subarray(0, split).toString())?.[1];
      if (type) res.setHeader('content-type', type);
      res.end(response.subarray(split + 4));
    },
  );
}

for (const template of ['hidden-empty', 'typescript'] as const) {
  test(`Git changes files at the project mount without replacing it (${template})`, async ({
    page,
  }) => {
    const home = mkdtempSync(join(tmpdir(), 'rifty-git-mount-'));
    const cwd = join(home, 'repo');
    const server = upstream(home);
    const env = {
      HOME: home,
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 't@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 't@example.com',
      GIT_EDITOR: 'true',
      // No detached `maintenance run --auto` after a commit: its `objects/maintenance.lock` comes
      // and goes under the seed's walk of `.git` (ENOENT).
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'maintenance.auto',
      GIT_CONFIG_VALUE_0: 'false',
      LC_ALL: 'C',
    };
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();
    const write = (name: string, content: string) => writeFileSync(join(cwd, name), content);
    try {
      mkdirSync(cwd);
      git('init', '-q', '-b', 'main');
      write('.gitignore', '*\n!tool\n!.gitignore\n');
      write('tool', 'base\n');
      git('add', '-f', 'tool', '.gitignore');
      git('commit', '-qm', 'base');
      const base = git('rev-parse', 'HEAD');
      git('checkout', '-qb', 'feature');
      write('tool', 'changed\n');
      git('commit', '-qam', 'feature');
      if (template === 'hidden-empty') {
        git('checkout', '-qb', 'large');
        mkdirSync(join(cwd, 'bulk'));
        for (let i = 0; i < 1000; i++) write(`bulk/${i}`, 'bulk\n');
        git('add', '-f', 'bulk');
        git('commit', '-qm', 'large');
        git('checkout', '-q', 'feature');
      }
      git('checkout', '-qb', 'reserved');
      mkdirSync(join(cwd, 'node_modules'));
      write(claim, 'foreign');
      write('tool', 'partial\n');
      write('package.json', '{"name":"incoming"}\n');
      git('add', '-f', claim, 'tool', 'package.json');
      git('commit', '-qm', 'reserved');
      git('checkout', '-q', 'main');
      git('clone', '-q', '--bare', '.', join(home, 'upstream.git'));
      git(
        '-C',
        join(home, 'upstream.git'),
        'update-ref',
        'refs/heads/main',
        git('rev-parse', 'feature'),
      );
      // Supply native Git's object database and index, with a separate terminal remote.
      const seed: Record<string, string> = {};
      for (const name of readdirSync(cwd, {
        recursive: true,
        encoding: 'utf8',
        withFileTypes: true,
      })) {
        if (!name.isFile()) continue;
        const path = join(name.parentPath, name.name);
        if (!path.includes('/.git/hooks/'))
          seed[path.slice(cwd.length + 1)] = readFileSync(path).toString('base64');
      }
      git('remote', 'add', 'origin', join(home, 'upstream.git'));
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string')
        throw new Error('Missing Git HTTP server address');
      const remote = `https://git.test:${address.port}/upstream.git`;
      await gotoHarness(page);
      await bootOwner(page, {
        workspaceId: `bu-git-root-${template}`,
        template,
        persistence: 'ephemeral',
      });
      const run = async (cmd: string) => {
        const { exit, out } = await execLine(page, cmd);
        expect(exit, `${cmd} ${out}`).toBe(0);
        return out.trim();
      };
      const file = async (path: string, contents: string) =>
        writeOwnerFile(page, `/scratch/${path}`, contents);
      await file(
        'seed.cjs',
        `const fs=require('node:fs'), path=require('node:path');
for (const [p,data] of Object.entries(${JSON.stringify(seed)})) {
 fs.mkdirSync(path.dirname(p),{recursive:true}); fs.writeFileSync(p,Buffer.from(data,'base64'));
}
console.log(process.cwd());`,
      );
      expect(await run('node seed.cjs')).toBe('/home/project');
      await file(
        'state.cjs',
        `const fs=require('node:fs'); const claim='${claim}';
console.log(JSON.stringify([fs.existsSync('node_modules'),fs.existsSync(claim)?fs.readFileSync(claim,'utf8'):null,fs.readFileSync('.git/index').toString('base64'),fs.readFileSync('.git/HEAD','utf8')]));`,
      );
      const state = async () =>
        JSON.parse(await run('node state.cjs')) as [boolean, string | null, string, string];
      const [modules, stamp] = await state();
      expect(modules).toBe(template === 'typescript');
      expect(!!stamp).toBe(modules);
      await run(`git remote add origin ${remote}`);
      const compare = async (command: string) => {
        git(...command.split(' '));
        await run(`git ${command}`);
        expect(await run('cat tool'), command).toBe(readFileSync(join(cwd, 'tool'), 'utf8').trim());
        expect(await run('git branch'), command).toBe(git('branch'));
      };
      const dirty = async () => {
        write('tool', 'dirty\n');
        await file('tool', 'dirty\n');
      };
      for (const command of [
        'checkout -- tool',
        'restore tool',
        'checkout -- .',
        'restore .',
        'reset --hard HEAD',
      ]) {
        await dirty();
        await compare(command);
      }
      for (const op of ['apply', 'pop']) {
        await dirty();
        await compare('stash push -m edit');
        // The line git reads: without `<>` it passes over the stash.
        expect(await run('cat .git/logs/refs/stash')).toMatch(
          / <[^<>]+> \d+ [+-]\d{4}\tOn main: edit$/,
        );
        await compare(`stash ${op}`);
        await compare('reset --hard HEAD');
      }
      await compare('switch feature');
      await compare('checkout main');
      await compare('merge feature');
      await compare(`reset --hard ${base}`);
      await compare('cherry-pick feature');
      await compare('revert HEAD');
      await compare(`reset --hard ${base}`);
      const patch =
        'diff --git a/tool b/tool\n--- a/tool\n+++ b/tool\n@@ -1 +1 @@\n-base\n+patched\n';
      write('patch.diff', patch);
      await file('patch.diff', patch);
      await compare('apply patch.diff');
      await compare('reset --hard HEAD');
      await compare('pull origin main');
      const before = await state();
      expect(before.slice(0, 2)).toEqual([modules, stamp]);
      for (const command of [
        'checkout reserved',
        'restore --source reserved -- package.json .',
        'checkout reserved -- node_modules',
      ]) {
        const refused = await execLine(page, `git ${command}`);
        expect(refused.exit, command).not.toBe(0);
        expect(refused.out, command).toContain('EPERM');
        expect(refused.out, command).toContain(claim);
        expect(await state(), command).toEqual(before);
        expect(await run('cat tool')).toBe('changed');
      }
      if (template === 'hidden-empty') {
        const measured = await page.evaluate(async (url) => {
          const fixture = await import(/* @vite-ignore */ url);
          const post = MessagePort.prototype.postMessage;
          let requests = 0;
          MessagePort.prototype.postMessage = function (message, ...rest: unknown[]) {
            if (message?.kind === 'ipc:message') requests++;
            Reflect.apply(post, this, [message, ...rest]);
          };
          try {
            const { exit, out } = await fixture.executeProjectLine('git switch large');
            return { exit, out, requests };
          } finally {
            MessagePort.prototype.postMessage = post;
          }
        }, sealedWorkbenchFixtureUrl);
        expect(measured.exit, measured.out).toBe(0);
        expect(measured.requests).toBe(1);
        await file(
          'verify.cjs',
          `const fs=require('node:fs');for(let i=0;i<1000;i++)if(fs.readFileSync('bulk/'+i,'utf8')!=='bulk\\n')throw Error(String(i));`,
        );
        await run('node verify.cjs');
      }
      await run('git restore --source reserved -- package.json');
      expect(await run('cat package.json')).toBe('{"name":"incoming"}');
      if (stamp) expect((await state())[1]).not.toEqual(stamp);
      await closeOwner(page);
    } finally {
      server.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
}
