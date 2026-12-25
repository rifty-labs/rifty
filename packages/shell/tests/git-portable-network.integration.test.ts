/** Real terminal clone/pull path-policy proof over git-http-backend. */
import { Buffer } from 'node:buffer';
import { type ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { type PushArgs, makeGit, vfsToGitFs } from '@riftydev/git';
import { createHttpServer } from '@riftydev/net';
import { type VfsMutationGuard, type VfsMutationIntent, asyncVfs, syncMirror } from '@riftydev/vfs';
import { installMemoryFs, resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';

const ENV: Record<string, string> = {
  GIT_AUTHOR_NAME: 'rifty',
  GIT_AUTHOR_EMAIL: 'rifty@localhost',
  GIT_AUTHOR_DATE: '1600000000',
  GIT_COMMITTER_NAME: 'rifty',
  GIT_COMMITTER_EMAIL: 'rifty@localhost',
  GIT_COMMITTER_DATE: '1600000000',
};
const HOST_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_AUTHOR_DATE: '1600000000 +0000',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 't@example.com',
  GIT_COMMITTER_DATE: '1600000000 +0000',
  LC_ALL: 'C',
};
const CLAIM = 'node_modules/.rifty-install-stamp.json';

function gitHttpBackendAvailable(): boolean {
  try {
    const execPath = execFileSync('git', ['--exec-path']).toString().trim();
    return existsSync(join(execPath, 'git-http-backend'));
  } catch {
    return false;
  }
}

const AVAILABLE = gitHttpBackendAvailable();
if (!AVAILABLE) console.warn('[shell git integration] SKIPPED: git-http-backend unavailable');

type VirtualServer = ReturnType<typeof createHttpServer>;

/** Spawns the CGI; `bodyAfter` defers the bridge's request-body write until it settles. */
type CgiLauncher = (env: NodeJS.ProcessEnv) => {
  readonly cgi: ChildProcess;
  readonly bodyAfter?: Promise<void>;
};

const gitHttpBackend: CgiLauncher = (env) => ({ cgi: spawn('git', ['http-backend'], { env }) });

/**
 * Adverse order CI hit (EPIPE at `cgi.stdin.end`): git drops stdin — a GET never reads it —
 * before the bridge writes the body. The wrapper closes fd 0, signals on stderr, and stays
 * alive on fd 3 until the write is done, so the pipe's peer is gone but Node has not reaped it.
 */
const stdinClosedBeforeBody: CgiLauncher = (env) => {
  if (env.REQUEST_METHOD !== 'GET') return gitHttpBackend(env);
  const cgi = spawn('sh', ['-c', 'exec 0<&-; printf r >&2; git http-backend; read _ <&3'], {
    env,
    stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
  });
  const hold = cgi.stdio[3] as NodeJS.WritableStream;
  cgi.stdin?.once('close', () => hold.end());
  const bodyAfter = new Promise<void>((resolve) => cgi.stderr?.once('data', () => resolve()));
  return { cgi, bodyAfter };
};

/** What the bridge saw on CGI stdin: deferred body writes, EPIPEs, any other write error. */
interface StdinLedger {
  deferred: number;
  epipe: number;
  readonly faults: Error[];
}

/** Bridge rifty's in-process HTTP namespace to the real Git CGI. */
function startGitServer(
  projectRoot: string,
  launch: CgiLauncher = gitHttpBackend,
  /** Every request; with it the server wants a login, any. */
  asked?: string[],
): Promise<{ server: VirtualServer; port: number; stdin: StdinLedger }> {
  const ledger: StdinLedger = { deferred: 0, epipe: 0, faults: [] };
  const server = createHttpServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: unknown) => {
      if (typeof chunk === 'string' || chunk instanceof Uint8Array) {
        chunks.push(Buffer.from(chunk));
      }
    });
    req.on('error', () => {
      res.statusCode = 500;
      res.end();
    });
    req.on('end', () => {
      const basic = String(req.headers.authorization ?? '').replace(/^Basic /, '');
      asked?.push(`${req.method} ${Buffer.from(basic, 'base64').toString() || '-'}`);
      if (asked && basic === '') {
        res.statusCode = 401;
        res.end();
        return;
      }
      const url = new URL(req.url, 'http://localhost');
      const body = Buffer.concat(chunks);
      const { cgi, bodyAfter } = launch({
        ...process.env,
        GIT_PROJECT_ROOT: projectRoot,
        GIT_HTTP_EXPORT_ALL: '1',
        PATH_INFO: url.pathname,
        QUERY_STRING: url.searchParams.toString(),
        REQUEST_METHOD: req.method,
        CONTENT_TYPE: String(req.headers['content-type'] ?? ''),
        CONTENT_LENGTH: String(body.byteLength),
        GIT_PROTOCOL: String(req.headers['git-protocol'] ?? ''),
      });
      const stdin = cgi.stdin;
      const stdout = cgi.stdout;
      if (!stdin || !stdout) throw new Error('CGI spawned without stdio pipes');
      // As a CGI server (Apache mod_cgi: any stdin write error is "script stopped reading"): git
      // decides whether it reads the body — a GET never does — and its stdout stays the response.
      // EPIPE is that choice; any other error is a bridge fault, recorded for the test to refuse.
      stdin.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code === 'EPIPE') ledger.epipe += 1;
        else ledger.faults.push(error);
      });
      if (bodyAfter) {
        ledger.deferred += 1;
        void bodyAfter.then(() => stdin.end(body));
      } else stdin.end(body);

      let buffered = Buffer.alloc(0);
      let parsed = false;
      stdout.on('data', (chunk: Buffer) => {
        if (parsed) {
          res.write(chunk);
          return;
        }
        buffered = Buffer.concat([buffered, chunk]);
        const crlf = buffered.indexOf('\r\n\r\n');
        const lf = crlf === -1 ? buffered.indexOf('\n\n') : -1;
        const separator = crlf === -1 ? lf : crlf;
        if (separator === -1) return;
        const separatorLength = crlf === -1 ? 2 : 4;
        const head = buffered.subarray(0, separator).toString('utf8');
        const responseBody = buffered.subarray(separator + separatorLength);
        for (const line of head.split(/\r?\n/)) {
          const colon = line.indexOf(':');
          if (colon === -1) continue;
          const name = line.slice(0, colon);
          const value = line.slice(colon + 1).trim();
          if (name.toLowerCase() === 'status') {
            res.statusCode = Number.parseInt(value, 10) || 200;
          } else {
            res.setHeader(name, value);
          }
        }
        parsed = true;
        if (responseBody.byteLength > 0) res.write(responseBody);
      });
      stdout.on('end', () => res.end());
      cgi.on('error', () => {
        res.statusCode = 500;
        res.end();
      });
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, () => {
      server.off('error', reject);
      const port = server.address()?.port;
      if (port === undefined) {
        reject(new Error('virtual HTTP server did not bind'));
        return;
      }
      resolve({ server, port, stdin: ledger });
    });
  });
}

function rejectClaim(calls: string[][]): (paths: readonly string[]) => void {
  return (paths) => {
    calls.push([...paths]);
    const claim = paths.find((path) => path.endsWith(`/${CLAIM}`));
    if (claim !== undefined) {
      throw Object.assign(new Error(`EPERM: reserved install claim, '${claim}'`), {
        code: 'EPERM',
      });
    }
  };
}

afterEach(() => resetSyncMirror());

describe.skipIf(!AVAILABLE)('the password of an address', () => {
  /** An object of git is packed: its text shows only unpacked. */
  const contentOf = (path: string, bytes: Uint8Array): string =>
    (/objects\/[0-9a-f]{2}\//.test(path) ? inflateSync(bytes) : Buffer.from(bytes)).toString(
      'latin1',
    );

  // `git remote -v` and `.git/config` show it, as git's do.
  it.each([
    ['plain', 'http://me:s3cret@'],
    ['with an @', 'http://me:s3@cret@'],
    ['with a /', 'http://me:s3/cret@'],
    ['with a quote', 'http://me:s3"cret@'],
    ['with a space', 'http://me:s3 cret@'],
    ['after a scheme in capitals', 'HTTP://me:s3cret@'],
  ])('%s gets into no text, history or name', async (_, login) => {
    const hostRoot = mkdtempSync(join(tmpdir(), 'rifty-shell-git-srv-'));
    const work = join(hostRoot, 'work');
    const host = (...args: string[]) => execFileSync('git', args, { cwd: work, env: HOST_ENV });
    mkdirSync(work);
    host('init', '-b', 'main');
    writeFileSync(join(work, 'a'), 'base\n');
    host('add', '.');
    host('commit', '-m', 'base');
    const { server, port } = await startGitServer(hostRoot);
    try {
      installMemoryFs();
      const disk = syncMirror();
      disk.mkdirSync('/w', {});
      const outer = new Shell({ cwd: '/w', env: ENV });
      const cloned = await outer.run(`git clone http://localhost:${port}/work/.git repo`);
      expect(cloned, cloned.stderr).toMatchObject({ exitCode: 0 });
      host('checkout', '-b', 'other');
      writeFileSync(join(work, 'b'), 'theirs\n');
      host('add', '.');
      host('commit', '-m', 'theirs');
      const shell = new Shell({ cwd: '/w/repo', env: ENV });
      await shell.run("echo ours > c && git add c && git commit -m 'ours'");

      const url = `'${login}localhost:${port}/work/.git'`;
      const said: string[] = [];
      const run = async (at: Shell, line: string) => {
        const { exitCode, stdout, stderr } = await at.run(line);
        said.push(`$ ${line.replace(/me:.*cret@/, '')} => ${exitCode}\n${stdout}${stderr}`);
        return exitCode;
      };
      const pulled = await run(shell, `git pull ${url} other`);
      await run(shell, 'git log -n 3');
      await run(shell, `git fetch ${url} other`);
      await run(shell, `git push ${url} main:zz`);
      await run(shell, `git ls-remote ${url}`);
      for (const other of ['localhost:1/x.git', `localhost:${port}/none.git`]) {
        await run(shell, `git pull '${login}${other}' main`);
        await run(shell, `git ls-remote '${login}${other}'`);
        await run(outer, `git clone '${login}${other}' failed`);
      }
      // git shows a login with a / in it: to git it is a host and a path.
      const far = login.replace(/^http/i, 'ssh').replace('3/c', '3c');
      await run(shell, `git remote add far '${far}host/x.git' && git fetch far`);
      await run(shell, 'git pull far main');
      await run(shell, 'git push far main');
      await run(shell, `git remote add near ${url} && git fetch near other`);
      await run(shell, 'git pull near other');
      await run(shell, 'git push near main:zz');
      await run(shell, 'git ls-remote near');
      await run(shell, 'git push --tags near');
      await run(shell, `git push --repo=${url} --tags`);
      await run(outer, `git clone '${login}localhost:1'`);
      await run(outer, `git clone '${login}localhost:1/'`);
      await run(outer, `git clone --config=remote.origin.url=${url} http://localhost:1/x`);
      expect(said.join('\n')).not.toContain('cret');

      // git reads the remotes that were written.
      const config = join(hostRoot, 'config');
      writeFileSync(config, disk.readFileBytesSync('/w/repo/.git/config'));
      const setting = (name: string) =>
        host('config', '--file', config, `remote.${name}.url`).toString().trimEnd();
      expect([setting('far'), setting('near')]).toEqual([`${far}host/x.git`, url.slice(1, -1)]);

      const names = (dir: string): string[] =>
        disk.readdirSync(dir).flatMap(({ name }) => {
          const path = `${dir}/${name}`;
          return disk.statSync(path).isDirectory ? [path, ...names(path)] : [path];
        });
      const holds = names('/w').filter(
        (path) =>
          path.includes('cret') ||
          (disk.statSync(path).isFile &&
            contentOf(path, disk.readFileBytesSync(path)).includes('cret')),
      );
      expect(holds).toEqual(['/w/repo/.git/config']);
      if (login.startsWith('http') && !login.includes('/cret')) {
        expect(pulled).toBe(0);
        const { stdout } = await shell.run('git log');
        expect(stdout).toContain(`Merge branch 'other' of http://localhost:${port}/work/\n`);
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(hostRoot, { recursive: true, force: true });
    }
  });
});

it.skipIf(!AVAILABLE)('push --tags is asked for the login once, as one command', async () => {
  const hostRoot = mkdtempSync(join(tmpdir(), 'rifty-shell-git-srv-'));
  const host = (...args: string[]) =>
    execFileSync('git', ['-C', 'repo.git', ...args], { cwd: hostRoot, env: HOST_ENV }).toString();
  mkdirSync(join(hostRoot, 'repo.git'));
  host('init', '--bare', '-b', 'main');
  host('config', 'http.receivepack', 'true');
  const asked: string[] = [];
  const { server, port } = await startGitServer(hostRoot, gitHttpBackend, asked);
  try {
    installMemoryFs();
    syncMirror().mkdirSync('/w', {});
    const shell = new Shell({ cwd: '/w', env: ENV });
    const url = `http://me:good@localhost:${port}/repo.git`;
    const made = await shell.run(
      `git init -b main && echo a > a && git add a && git commit -m a && git remote add origin http://localhost:1/x && git config remote.origin.pushurl ${url}`,
    );
    expect(made, made.stderr).toMatchObject({ exitCode: 0 });
    // Without tags git asks the receiver all the same.
    const none = await shell.run('git push --tags origin');
    expect(none, none.stderr).toMatchObject({ exitCode: 0 });
    expect(asked.splice(0)).toEqual(['GET -', 'GET me:good']);
    expect(await shell.run('git push --tags absent')).toMatchObject({
      exitCode: 128,
      stderr: 'No configured push destination.\n',
    });
    await shell.run('git tag t1 && git tag t2');
    const pushed = await shell.run('git push --tags origin');
    expect(pushed, pushed.stderr).toMatchObject({ exitCode: 0 });
    expect(asked).toEqual([
      'GET -',
      ...['GET me:good', 'POST me:good'],
      ...['GET me:good', 'POST me:good'],
    ]);
    expect(host('tag')).toBe('t1\nt2\n');
    asked.length = 0;
    const both = await shell.run('git tag t3 && git push origin main --tags');
    expect(both, both.stderr).toMatchObject({ exitCode: 0 });
    expect(asked.filter((request) => request.endsWith(' -'))).toEqual(['GET -']);
    expect(host('for-each-ref', '--format=%(refname)')).toBe(
      'refs/heads/main\nrefs/tags/t1\nrefs/tags/t2\nrefs/tags/t3\n',
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(hostRoot, { recursive: true, force: true });
  }
});

describe.skipIf(!AVAILABLE)('terminal Git real smart-HTTP portable preflight', () => {
  it('keeps pull and clone worktrees atomic when a fetched tree contains a reserved claim', async () => {
    const hostRoot = mkdtempSync(join(tmpdir(), 'rifty-shell-git-srv-'));
    const work = join(hostRoot, 'work');
    mkdirSync(work);
    execFileSync('git', ['init', '--bare', '-b', 'main', 'guarded.git'], {
      cwd: hostRoot,
      env: HOST_ENV,
    });
    execFileSync('git', ['init', '-b', 'main'], { cwd: work, env: HOST_ENV });
    writeFileSync(join(work, 'a.txt'), 'initial\n');
    execFileSync('git', ['add', 'a.txt'], { cwd: work, env: HOST_ENV });
    execFileSync('git', ['commit', '-m', 'initial'], { cwd: work, env: HOST_ENV });
    execFileSync('git', ['remote', 'add', 'origin', join(hostRoot, 'guarded.git')], {
      cwd: work,
      env: HOST_ENV,
    });
    execFileSync('git', ['push', 'origin', 'main'], { cwd: work, env: HOST_ENV });

    const { server, port, stdin } = await startGitServer(hostRoot);
    try {
      installMemoryFs();
      const vfs = asyncVfs();
      if (!vfs) throw new Error('no async vfs');
      await vfs.mkdir('/workspace', { recursive: true });
      const url = `http://localhost:${port}/guarded.git`;
      const setup = new Shell({ cwd: '/workspace', env: ENV });
      const initialClone = await setup.run(`git clone ${url} repo`);
      expect(initialClone.exitCode, initialClone.stderr).toBe(0);

      writeFileSync(join(work, 'a.txt'), 'remote\n');
      mkdirSync(join(work, 'node_modules'));
      writeFileSync(join(work, CLAIM), 'foreign claim\n');
      execFileSync('git', ['add', '-f', 'a.txt', CLAIM], { cwd: work, env: HOST_ENV });
      execFileSync('git', ['commit', '-m', 'guarded'], { cwd: work, env: HOST_ENV });
      execFileSync('git', ['push', 'origin', 'main'], { cwd: work, env: HOST_ENV });

      const local = makeGit({ fs: vfsToGitFs(syncMirror()), dir: '/workspace/repo' });
      const head = await local.resolveRef('HEAD');
      const status = await local.status();
      const index = await vfs.readFile('/workspace/repo/.git/index');
      const pullCalls: string[][] = [];
      const pullBatches: VfsMutationIntent[][] = [];
      const pullGuard: VfsMutationGuard = async (intents, apply) => {
        pullBatches.push([...intents]);
        return await apply();
      };
      const pulling = new Shell({
        cwd: '/workspace/repo',
        env: ENV,
        mutationGuard: pullGuard,
        assertPortablePaths: rejectClaim(pullCalls),
      });

      const pull = await pulling.run('git pull origin main');

      expect(pull.exitCode).toBe(128);
      expect(pull.stderr).toContain('EPERM');
      expect(pullCalls).toEqual([['/workspace/repo/a.txt', `/workspace/repo/${CLAIM}`]]);
      expect(pullBatches).toEqual([
        [
          { kind: 'write', path: '/workspace/repo/.git' },
          {
            kind: 'replace-contents',
            path: '/workspace/repo',
            prepare: [
              '.git/objects',
              '.git/refs/remotes',
              '.git/refs/tags',
              '.git/shallow',
              '.git/packed-refs',
            ],
          },
        ],
      ]);
      expect(await vfs.readFileText('/workspace/repo/a.txt')).toBe('initial\n');
      expect(await vfs.exists(`/workspace/repo/${CLAIM}`)).toBe(false);
      expect(await local.resolveRef('HEAD')).toBe(head);
      expect(await local.status()).toEqual(status);
      expect(await vfs.readFile('/workspace/repo/.git/index')).toEqual(index);

      const cloneCalls: string[][] = [];
      const cloneBatches: VfsMutationIntent[][] = [];
      const cloneGuard: VfsMutationGuard = async (intents, apply) => {
        cloneBatches.push([...intents]);
        return await apply();
      };
      const cloning = new Shell({
        cwd: '/workspace',
        env: ENV,
        mutationGuard: cloneGuard,
        assertPortablePaths: rejectClaim(cloneCalls),
      });

      const clone = await cloning.run(`git clone ${url} rejected`);

      expect(clone.exitCode).toBe(128);
      expect(clone.stderr).toContain('EPERM');
      expect(cloneCalls).toEqual([['/workspace/rejected/a.txt', `/workspace/rejected/${CLAIM}`]]);
      expect(cloneBatches).toEqual([[{ kind: 'write', path: '/workspace/rejected' }]]);
      expect(await vfs.exists('/workspace/rejected/a.txt')).toBe(false);
      expect(await vfs.exists(`/workspace/rejected/${CLAIM}`)).toBe(false);
      expect(await vfs.exists('/workspace/rejected/.git')).toBe(false);
      expect(stdin.faults).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(hostRoot, { recursive: true, force: true });
    }
  });

  it('a push that sent something names the pre-push hook it skipped', async () => {
    const hostRoot = mkdtempSync(join(tmpdir(), 'rifty-shell-git-srv-'));
    const host = (...args: string[]) =>
      execFileSync('git', args, { cwd: hostRoot, env: HOST_ENV }).toString();
    host('init', '--bare', '-b', 'main', 'sink.git');
    host('-C', 'sink.git', 'config', 'http.receivepack', 'true');
    const { server, port, stdin } = await startGitServer(hostRoot);
    try {
      installMemoryFs();
      const fs = syncMirror();
      fs.mkdirSync('/repo', { recursive: true });
      fs.writeFileSync('/repo/a.txt', new TextEncoder().encode('a\n'));
      const shell = new Shell({ cwd: '/repo', env: ENV });
      for (const line of ['git init', 'git add a.txt', 'git commit -m sent'])
        expect((await shell.run(line)).exitCode, line).toBe(0);
      await shell.run(`git remote add origin http://localhost:${port}/sink.git`);
      fs.mkdirSync('/repo/.git/hooks', { recursive: true });
      for (const hook of ['pre-push', 'reference-transaction']) {
        fs.writeFileSync(`/repo/.git/hooks/${hook}`, new TextEncoder().encode('#!/bin/sh\n'));
        fs.chmodSync(`/repo/.git/hooks/${hook}`, 0o755);
      }
      const pushed = await shell.run('git push origin main');
      expect(pushed.exitCode, pushed.stderr).toBe(0);
      expect(pushed.stderr).toContain(
        'git hooks do not run in rifty: skipped pre-push (.git/hooks)',
      );
      expect(host('-C', 'sink.git', 'log', '--format=%s', 'main')).toBe('sent\n');
      expect(stdin.faults).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(hostRoot, { recursive: true, force: true });
    }
  });

  it('takes a branch of the server by its bare name after a clone', async () => {
    const hostRoot = mkdtempSync(join(tmpdir(), 'rifty-shell-git-srv-'));
    const work = join(hostRoot, 'work');
    mkdirSync(work);
    const host = (...args: string[]) => execFileSync('git', args, { cwd: work, env: HOST_ENV });
    const commit = (text: string) => {
      writeFileSync(join(work, 'a.txt'), text);
      host('add', 'a.txt');
      host('commit', '-m', text.trim());
    };
    host('init', '-b', 'main');
    commit('main\n');
    host('checkout', '-b', 'feature/x');
    commit('feature\n');
    host('checkout', 'main');
    host('clone', '--bare', '.', join(hostRoot, 'served.git'));
    const { server, port, stdin } = await startGitServer(hostRoot);
    try {
      installMemoryFs();
      const fs = syncMirror();
      fs.mkdirSync('/workspace', { recursive: true });
      const shell = new Shell({ cwd: '/workspace', env: ENV });
      const clone = await shell.run(`git clone http://localhost:${port}/served.git repo`);
      expect(clone.exitCode, clone.stderr).toBe(0);
      const checkout = await shell.run('cd repo && git checkout feature/x && cat a.txt');
      expect(checkout).toMatchObject({
        exitCode: 0,
        stdout: "branch 'feature/x' set up to track 'origin/feature/x'.\nfeature\n",
        stderr: "Switched to a new branch 'feature/x'\n",
      });
      expect(stdin.faults).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(hostRoot, { recursive: true, force: true });
    }
  });

  /** `line` typed in a clone, on `topic` that follows `origin/main` and is one commit ahead. */
  async function pushes(line: string, call?: PushArgs) {
    const hostRoot = mkdtempSync(join(tmpdir(), 'rifty-shell-git-srv-'));
    const env = { ...HOST_ENV, HOME: hostRoot, GIT_CONFIG_NOSYSTEM: '1' };
    const host = (command: string, cwd = hostRoot) =>
      spawnSync('sh', ['-c', command], { cwd, env, encoding: 'utf8' });
    host(
      `git init -q -b main seed; cd seed; echo 1 > a; git add a; git commit -qm one; cd ..
       for side in git rifty; do for name in origin fork; do
         git clone -q --bare seed $side/$name.git
         git -C $side/$name.git config http.receivepack true
       done; done
       git -C rifty/fork.git update-ref -d refs/heads/main; git -C git/fork.git update-ref -d refs/heads/main`,
    );
    const { server, port, stdin } = await startGitServer(join(hostRoot, 'rifty'));
    try {
      installMemoryFs();
      syncMirror().mkdirSync('/w', { recursive: true });
      const setup = (url: string) =>
        `git clone -q ${url}/origin.git r; cd r; git remote add fork ${url}/fork.git; git tag v1
         git checkout -q -b topic origin/main; echo 2 > a; git add a; git commit -q -m two`;
      const shell = new Shell({ cwd: '/w', env: ENV });
      const url = `http://localhost:${port}`;
      for (const step of setup(url).split(/[;\n]/)) {
        const { exitCode, stderr } = await shell.run(step.trim().replace(/ -q\b/, ''));
        expect(exitCode, `${step}: ${stderr}`).toBe(0);
      }
      const url2 = join(hostRoot, 'git');
      host(setup(url2));
      const [before] = line.split('; ');
      const run = await shell.run(call ? (before as string) : line);
      if (call) {
        const g = makeGit({ fs: vfsToGitFs(syncMirror()), dir: '/w/r' });
        await g.push(call).catch(() => {
          run.exitCode = 128;
        });
      }
      const git = host(line, join(hostRoot, 'r'));
      const refs = (side: string) =>
        host(
          `for name in origin fork; do echo $name; git -C ${side}/$name.git for-each-ref --format='%(refname) %(objecttype) %(subject)'; done`,
        ).stdout;
      expect(stdin.faults).toEqual([]);
      return {
        git: { refs: refs('git'), ok: git.status === 0 },
        rifty: { refs: refs('rifty'), ok: run.exitCode === 0 },
        code: [git.status, run.exitCode],
        err: [git.stderr, run.stderr],
      };
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(hostRoot, { recursive: true, force: true });
    }
  }

  it.each([
    'git push origin topic',
    'git push origin HEAD',
    'git push origin refs/heads/topic',
    'git push origin topic:main',
    'git push origin HEAD:x',
    'git push origin main:x; git push origin :x',
    'git push origin v1',
    'git push origin topic --tags',
    'git push origin topic:x --tags',
    'git push origin main:x; git push origin :x --tags',
    'git push origin nowhere --tags',
    'git push origin v1; git push origin :v1 --tags',
    'git push -f origin topic:refs/tags/v1 --tags',
    'git push origin v1; git push -f origin topic:v1 --tags',
    'git push origin v1; git push origin :tags/v1 --tags',
    'git push origin topic:refs/heads/v1; git push origin :v1 --tags',
    'git push origin v1; git push origin topic:v1',
    'git push origin v1:main',
    'git push origin v1:refs/tags/v2',
    'git push origin topic:main:extra',
    'git tag topic main; git push origin topic:x',
    'git checkout --detach; git push origin HEAD:x',
    'git checkout --detach; git push origin main:x; git push origin :x',
    'git push origin :nowhere',
    'git push origin :refs/heads/nowhere',
    'git checkout -b a.b/c; git push origin a.b/c',
    'git checkout -b config; git push origin config',
    'git push "" topic',
    'git tag -d v1; git push origin topic --tags',
    'git push --tags',
    'git tag topic; git push origin topic',
    'git push origin topic; git commit --amend -m three; git push origin topic',
    'git push origin topic; git commit --amend -m three; git push -f origin topic',
    'git checkout --detach; git push origin HEAD',
    'git checkout --detach; git push origin HEAD:main',
    'git push fork',
    'git config branch.topic.pushRemote fork; git push',
    'git config remote.pushDefault fork; git push',
    'git config branch.topic.remote fork; git push --tags',
    'git config branch.topic.remote fork; git config branch.topic.merge refs/heads/topic; git push',
    'git config push.default current; git push',
    'git config push.default upstream; git push',
    'git config push.default upstream; git push origin topic',
    'git config push.default upstream; git push origin HEAD',
    'git config push.default matching; git push origin topic',
    'git config remote.origin.mirror false; git push origin topic',
    'git config remote.origin.mirror true; git push origin topic:main',
    'git config remote.origin.push main:x; git push origin topic',
    'git config remote.origin.push topic:x; git push origin topic',
    'git config remote.origin.push refs/heads/topic:x; git push origin HEAD',
    'git checkout main; echo 3 > a; git add a; git commit -m three; git push',
  ])('%s: the server has the refs git leaves there', async (line) => {
    const { git, rifty } = await pushes(line);
    expect(rifty).toEqual(git);
  });

  it.each<[PushArgs, string]>([
    [{}, 'git config push.default simple; git push'],
    [{ ref: 'topic' }, 'git config push.default simple; git push origin topic'],
    [{ remoteRef: 'x' }, 'git config push.default simple; git push origin HEAD:x'],
    [{ remoteRef: 'x' }, 'git config push.default upstream; git push origin HEAD:x'],
    [{ ref: 'topic', delete: true }, 'git push origin topic; git push origin :topic'],
  ])('push(%j) of the package: as %s', async (call, line) => {
    const { git, rifty } = await pushes(line, call);
    expect(rifty).toEqual(git);
  });

  it.each([
    'git push',
    'git push origin',
    'git push -f',
    'git checkout -b alone; git push',
    'git checkout --detach; git push',
    'git config push.default nothing; git push',
    'git config push.default upstream; git push fork',
  ])('%s: refused before anything is sent, as git does', async (line) => {
    const { git, rifty, code, err } = await pushes(line);
    expect(rifty).toEqual(git);
    expect(code).toEqual([128, 128]);
    expect(err[1]?.slice(err[1].indexOf('fatal:')).trimEnd()).toBe(
      err[0]?.slice(err[0].indexOf('fatal:')).trimEnd(),
    );
  });

  it.each([
    ['git config push.default matching; git push', 'git.push.default=matching'],
    [
      'git config remote.origin.push refs/heads/topic:x; git push origin topic',
      'git.push.remote.push',
    ],
    ['git config remote.origin.push HEAD:x; git push', 'git.push.remote.push'],
    // git makes the tag `x`.
    ['git push origin v1:x', 'not a full refname'],
    ['git config remote.origin.mirror true; git push', 'git.push.remote.mirror'],
    [
      'git checkout -b alone; git config push.autoSetupRemote true; git push',
      'git.push.autoSetupRemote',
    ],
  ])('%s: refused by name, nothing is sent', async (line, name) => {
    const { rifty, err } = await pushes(line);
    expect(err[1]).toContain(name);
    expect(rifty).toEqual({ ok: false, refs: 'origin\nrefs/heads/main commit one\nfork\n' });
  });

  it('clones when git closes stdin before the bridge writes the request body', async () => {
    const hostRoot = mkdtempSync(join(tmpdir(), 'rifty-shell-git-srv-'));
    const work = join(hostRoot, 'work');
    mkdirSync(work);
    execFileSync('git', ['init', '--bare', '-b', 'main', 'plain.git'], {
      cwd: hostRoot,
      env: HOST_ENV,
    });
    execFileSync('git', ['init', '-b', 'main'], { cwd: work, env: HOST_ENV });
    writeFileSync(join(work, 'a.txt'), 'served\n');
    execFileSync('git', ['add', 'a.txt'], { cwd: work, env: HOST_ENV });
    execFileSync('git', ['commit', '-m', 'initial'], { cwd: work, env: HOST_ENV });
    execFileSync('git', ['push', join(hostRoot, 'plain.git'), 'main'], {
      cwd: work,
      env: HOST_ENV,
    });

    const { server, port, stdin } = await startGitServer(hostRoot, stdinClosedBeforeBody);
    try {
      installMemoryFs();
      const vfs = asyncVfs();
      if (!vfs) throw new Error('no async vfs');
      await vfs.mkdir('/workspace', { recursive: true });
      const shell = new Shell({ cwd: '/workspace', env: ENV });
      const clone = await shell.run(`git clone http://localhost:${port}/plain.git repo`);
      expect(clone.exitCode, clone.stderr).toBe(0);
      expect(await vfs.readFileText('/workspace/repo/a.txt')).toBe('served\n');
      // Every forced GET hit the closed pipe: the seam reached the handler, not a quiet path.
      expect(stdin.deferred).toBeGreaterThan(0);
      expect(stdin.epipe).toBe(stdin.deferred);
      expect(stdin.faults).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(hostRoot, { recursive: true, force: true });
    }
  });
});
