/**
 * Real smart-HTTP clone integration (Task 4.4). Proves the clone→VFS path is
 * faithful end-to-end over a REAL `git http-backend` CGI served on `node:http`:
 * real refs negotiation, real packfile, real checkout, canonical objects — NO
 * mock of the transport or the http client.
 *
 * Drives OUR facade `makeGit().clone()`. The default rifty http plugin routes
 * loopback `http://localhost:*` through @riftydev/net's in-process port
 * registry (not real TCP), so it can't reach a real localhost server; we
 * therefore INJECT isomorphic-git's `http/node` client (real TCP) via the
 * `http` option. The facade still owns the call (transport guard, corsProxy
 * resolution, mapGitNetworkError) — only the wire client is swapped.
 *
 * Capability-gated: if real git / git-http-backend is unavailable (CI without
 * the binary) the suite SKIPS loudly (console.warn) rather than false-failing.
 * The skip path never masks a real failure — it only triggers when the binary
 * is genuinely missing.
 */
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { type MemoryVfs, VfsError } from '@riftydev/vfs';
// `nodeHttp`: real-TCP node http client. Different structural shape from
// rifty's GitHttp plugin (it's isomorphic-git's stock client) — cast at the
// test boundary below; the facade only forwards it to git.clone, so the wire
// behaviour is genuine.
import nodeHttp from 'isomorphic-git/http/node';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { GitFs } from '../src/fs-adapter.ts';
import { type Git, makeGit } from '../src/git.ts';
import type { GitHttp } from '../src/http-plugin.ts';
import type { GitAuthProvider } from '../src/types.ts';
import { gitFsOf, memoryVfs } from './memory-fs.ts';

/** Every file under `dir` with its bytes. */
async function snapshot(vfs: MemoryVfs, dir: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const { name, isDirectory } of await vfs.readdir(dir)) {
    const path = `${dir}/${name}`;
    if (isDirectory) Object.assign(files, await snapshot(vfs, path));
    else files[path] = Buffer.from(await vfs.readFile(path)).toString('hex');
  }
  return files;
}

/** Real git + git-http-backend usable on this host? */
function gitHttpBackendAvailable(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
  } catch {
    return false; // no git at all
  }
  try {
    // git-http-backend is a CGI binary that lives in git's exec-path. Its
    // presence as a file is the robust signal: invoking it with no
    // REQUEST_METHOD prints a 500 to stdout but exits 0 on some platforms, so
    // an exit-code probe is unreliable.
    const execPath = execFileSync('git', ['--exec-path']).toString().trim();
    return existsSync(join(execPath, 'git-http-backend'));
  } catch {
    return false;
  }
}

const AVAILABLE = gitHttpBackendAvailable();
if (!AVAILABLE) {
  console.warn('[git integration] SKIPPED: real git/http-backend unavailable');
}

/** Deterministic identity + dates → a stable HEAD sha we can assert exactly. */
const FIXED = {
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_AUTHOR_DATE: '1600000000 +0000',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 't@example.com',
  GIT_COMMITTER_DATE: '1600000000 +0000',
  LC_ALL: 'C',
};
const AUTHOR = {
  name: 'Test',
  email: 't@example.com',
  timestamp: 1_600_000_000,
  timezoneOffset: 0,
};
const CLAIM = 'node_modules/.rifty-install-stamp.json';

function assertNoClaim(paths: readonly string[]): void {
  const claim = paths.find((path) => path.endsWith(`/${CLAIM}`));
  if (claim === undefined) return;
  throw Object.assign(new Error(`EPERM: reserved install claim, '${claim}'`), { code: 'EPERM' });
}

/**
 * Bridge `node:http` ⇄ `git http-backend` (a CGI). Spawns the CGI per request
 * with the standard GIT_* env, pipes the request body into stdin, and parses
 * the CGI's `Header: value` block (terminated by a blank line) off stdout into
 * real HTTP response headers/status before streaming the rest as the body.
 */
function startGitServer(
  projectRoot: string,
  /** Every request; with it the server wants a login, any. */
  asked?: { url: string; login: string | undefined }[],
): Promise<{ server: http.Server; port: number }> {
  const server = http.createServer((req, res) => {
    // As a CORS proxy the server is asked for `/proxy/<host>/<path>`.
    const u = new URL((req.url ?? '/').replace(/^\/proxy\/[^/]*/, ''), 'http://localhost');
    if (asked) {
      const basic = req.headers.authorization?.replace(/^Basic /, '');
      const login = basic && Buffer.from(basic, 'base64').toString('latin1');
      asked.push({ url: req.url ?? '', login });
      if (login === undefined) {
        req.resume();
        res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="git"' }).end();
        return;
      }
    }
    const cgi = spawn('git', ['http-backend'], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: projectRoot,
        GIT_HTTP_EXPORT_ALL: '1',
        PATH_INFO: u.pathname,
        QUERY_STRING: u.searchParams.toString(),
        REQUEST_METHOD: req.method ?? 'GET',
        CONTENT_TYPE: req.headers['content-type'] ?? '',
        CONTENT_LENGTH: req.headers['content-length'] ?? '',
        // git gzips a request over 1 KB.
        HTTP_CONTENT_ENCODING: req.headers['content-encoding'] ?? '',
        GIT_PROTOCOL: (req.headers['git-protocol'] as string) ?? '',
      },
    });
    req.pipe(cgi.stdin);
    let buf = Buffer.alloc(0);
    let parsed = false;
    cgi.stdout.on('data', (c: Buffer) => {
      if (parsed) {
        res.write(c);
        return;
      }
      buf = Buffer.concat([buf, c]);
      const sep = buf.indexOf('\r\n\r\n');
      if (sep === -1) return;
      const head = buf.subarray(0, sep).toString('utf8');
      const body = buf.subarray(sep + 4);
      let status = 200;
      for (const line of head.split('\r\n')) {
        const i = line.indexOf(':');
        if (i === -1) continue;
        const k = line.slice(0, i);
        const v = line.slice(i + 1).trim();
        if (k.toLowerCase() === 'status') status = Number.parseInt(v, 10) || 200;
        else res.setHeader(k, v);
      }
      res.statusCode = status;
      parsed = true;
      if (body.length) res.write(body);
    });
    cgi.stdout.on('end', () => res.end());
    cgi.stderr.on('data', () => {});
    cgi.on('error', () => {
      if (!res.headersSent) res.statusCode = 500;
      res.end();
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, port });
    }),
  );
}

// Cast nodeHttp to the facade's GitHttp shape at the test boundary — see file
// header. `makeGit` forwards `http` verbatim to git.clone, so the real client
// drives the wire while OUR facade owns the call path.
const HTTP = nodeHttp as unknown as GitHttp;

const pushTo = async (g: Git, ...specs: string[]) =>
  g.push(await g.pushTarget({ repository: 'origin', specs }));

describe.skipIf(!AVAILABLE)('git smart-HTTP clone integration', () => {
  let server: http.Server;
  let port: number;
  let reposDir: string;
  let workDir: string;
  let guardedWorkDir: string;
  let expectedSha: string;

  beforeAll(async () => {
    // Bare repo the server will serve. `-b main` pins its symbolic HEAD to
    // refs/heads/main REGARDLESS of the host's `init.defaultBranch` — without it
    // a box defaulting to `master` (CI) leaves HEAD → refs/heads/master while only
    // `main` is pushed, so the clone follows a danging HEAD → "Could not find HEAD".
    reposDir = mkdtempSync(join(tmpdir(), 'rifty-git-srv-'));
    execFileSync('git', ['init', '--bare', '-b', 'main', 'repo.git'], { cwd: reposDir });

    // Working repo: one deterministic commit, pushed to the bare repo.
    workDir = mkdtempSync(join(tmpdir(), 'rifty-git-work-'));
    const env = { ...process.env, ...FIXED };
    execFileSync('git', ['init', '-b', 'main'], { cwd: workDir, env });
    writeFileSync(join(workDir, 'readme.txt'), 'clone me\n');
    execFileSync('git', ['add', 'readme.txt'], { cwd: workDir, env });
    execFileSync('git', ['commit', '-m', 'initial'], { cwd: workDir, env });
    execFileSync('git', ['remote', 'add', 'origin', join(reposDir, 'repo.git')], {
      cwd: workDir,
      env,
    });
    execFileSync('git', ['push', 'origin', 'main'], { cwd: workDir, env });

    // The canonical HEAD sha — end-to-end object fidelity is "the clone's HEAD
    // resolves to exactly this".
    expectedSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workDir, env })
      .toString()
      .trim();

    // A second remote carries a safe branch and a later main commit whose
    // ordinary path sorts before a reserved claim. It drives both clone and
    // pull all-or-nothing preflight over the real smart-HTTP transport.
    execFileSync('git', ['init', '--bare', '-b', 'main', 'guarded.git'], { cwd: reposDir });
    guardedWorkDir = mkdtempSync(join(tmpdir(), 'rifty-git-guarded-work-'));
    execFileSync('git', ['init', '-b', 'main'], { cwd: guardedWorkDir, env });
    writeFileSync(join(guardedWorkDir, 'a.txt'), 'safe\n');
    execFileSync('git', ['add', 'a.txt'], { cwd: guardedWorkDir, env });
    execFileSync('git', ['commit', '-m', 'safe'], { cwd: guardedWorkDir, env });
    execFileSync('git', ['remote', 'add', 'origin', join(reposDir, 'guarded.git')], {
      cwd: guardedWorkDir,
      env,
    });
    execFileSync('git', ['push', 'origin', 'main:main', 'main:safe'], {
      cwd: guardedWorkDir,
      env,
    });
    execFileSync('git', ['checkout', '-b', 'ordinary'], { cwd: guardedWorkDir, env });
    writeFileSync(join(guardedWorkDir, 'a.txt'), 'ordinary update\n');
    execFileSync('git', ['add', 'a.txt'], { cwd: guardedWorkDir, env });
    execFileSync('git', ['commit', '-m', 'ordinary'], { cwd: guardedWorkDir, env });
    execFileSync('git', ['push', 'origin', 'ordinary'], { cwd: guardedWorkDir, env });
    execFileSync('git', ['checkout', 'main'], { cwd: guardedWorkDir, env });
    writeFileSync(join(guardedWorkDir, 'a.txt'), 'unsafe\n');
    mkdirSync(join(guardedWorkDir, 'node_modules'), { recursive: true });
    writeFileSync(join(guardedWorkDir, CLAIM), 'foreign claim\n');
    execFileSync('git', ['add', 'a.txt', CLAIM], { cwd: guardedWorkDir, env });
    execFileSync('git', ['commit', '-m', 'reserved claim'], { cwd: guardedWorkDir, env });
    execFileSync('git', ['push', 'origin', 'main'], { cwd: guardedWorkDir, env });

    const started = await startGitServer(reposDir);
    server = started.server;
    port = started.port;
  });

  afterAll(() => {
    server?.close();
    if (reposDir) rmSync(reposDir, { recursive: true, force: true });
    if (workDir) rmSync(workDir, { recursive: true, force: true });
    if (guardedWorkDir) rmSync(guardedWorkDir, { recursive: true, force: true });
  });

  it('clones a real smart-HTTP repo into the VFS (canonical objects)', async () => {
    const vfs = memoryVfs();
    const g = makeGit({ fs: gitFsOf(vfs), dir: '/c', http: HTTP, corsProxy: '' });

    await g.clone({ url: `http://127.0.0.1:${port}/repo.git`, singleBranch: true });

    expect(await vfs.exists('/c/.git')).toBe(true);
    expect(await vfs.readFileText('/c/readme.txt')).toBe('clone me\n');
    // The cloned HEAD must equal the bare repo's HEAD sha bit-for-bit — proves
    // refs negotiation, packfile, and checkout all preserved canonical objects.
    expect(await g.resolveRef('HEAD')).toBe(expectedSha);
  });

  // The host's own settings stay out.
  const alone = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const hostGit = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, env: { ...process.env, ...FIXED, ...alone } }).toString();

  it('a clone by `ref` takes that ref, by `branch` a branch or else a tag', async () => {
    const bare = join(reposDir, 'names.git');
    hostGit(reposDir, 'clone', '-q', '--bare', 'repo.git', bare);
    hostGit(bare, 'tag', 'v1', 'main');
    const url = `http://127.0.0.1:${port}/names.git`;
    const head = async (args: { ref?: string; branch?: string }) => {
      const vfs = memoryVfs();
      await makeGit({ fs: gitFsOf(vfs), dir: '/c', http: HTTP, corsProxy: '' }).clone({
        url,
        ...args,
      });
      return (await vfs.readFileText('/c/.git/HEAD')).trim();
    };
    const oid = hostGit(bare, 'rev-parse', 'main').trim();
    await expect(head({ ref: 'refs/heads/v1' })).rejects.toThrow('refs/heads/v1');
    expect(await head({ branch: 'v1' })).toBe(oid);
    expect(await head({ ref: 'refs/tags/v1' })).toBe(oid);
    expect(await head({ ref: oid })).toBe(oid);
    expect(await head({ ref: 'HEAD' })).toBe('ref: refs/heads/main');
    expect(await head({ ref: 'refs/heads/main' })).toBe('ref: refs/heads/main');
  });

  it.each(['a"b', 'fix#1', 'a;b', 'main'])(
    'a clone of branch %s holds the settings of git, and pull follows it',
    async (branch) => {
      const name = `follow-${Buffer.from(branch).toString('hex')}`;
      const at = (end: string) => join(reposDir, name + end);
      const [bare, work, twin] = [at('.git'), at('-work'), at('-twin')] as const;
      hostGit(reposDir, 'clone', '-q', '--bare', 'repo.git', bare);
      if (branch !== 'main') hostGit(bare, 'branch', branch, 'main');
      // From the directory: the server runs in this process, which waits for git here.
      hostGit(reposDir, 'clone', '-q', '-b', branch, bare, work);
      hostGit(reposDir, 'clone', '-q', '-b', branch, bare, twin);
      const vfs = memoryVfs();
      const g = makeGit({ fs: gitFsOf(vfs), dir: '/c', http: HTTP, corsProxy: '' });
      const url = `http://127.0.0.1:${port}/${name}.git`;
      await g.clone({ url, ref: branch });

      writeFileSync(join(reposDir, 'ours'), await vfs.readFileText('/c/.git/config'));
      const listed = (file: string) =>
        hostGit(reposDir, 'config', '--file', file, '--list').split('\n').sort();
      const theirs = listed(join(twin, '.git/config'));
      expect(listed('ours').filter((line) => /^(branch|remote)/.test(line))).toEqual(
        theirs
          .filter((line) => /^(branch|remote)/.test(line))
          .map((line) =>
            line.startsWith('remote.origin.url=') ? `remote.origin.url=${url}` : line,
          ),
      );

      writeFileSync(join(work, 'readme.txt'), 'pulled\n');
      hostGit(work, 'commit', '-qam', 'next');
      hostGit(work, 'push', '-q', 'origin', 'HEAD');
      await g.pull({ author: AUTHOR });
      expect(await vfs.readFileText('/c/readme.txt')).toBe('pulled\n');
    },
  );

  it('pull takes the branch it follows beside a branch and a remote named as its keys', async () => {
    const bare = join(reposDir, 'keys.git');
    hostGit(reposDir, 'clone', '-q', '--bare', 'repo.git', bare);
    const g = makeGit({ fs: gitFsOf(memoryVfs()), dir: '/c', http: HTTP, corsProxy: '' });
    await g.clone({ url: `http://127.0.0.1:${port}/keys.git` });
    await g.branch({ op: 'rename', from: 'main', to: 'work' });
    await g.branch({ op: 'create', name: 'work.merge', start: 'origin/main' });
    await g.branch({ op: 'create', name: 'work.remote', start: 'origin/main' });
    await g.addRemote('origin.url', 'http://127.0.0.1:1/');
    for (const branch of ['main', 'work']) {
      const tree = hostGit(bare, 'rev-parse', 'main^{tree}').trim();
      const next = hostGit(bare, 'commit-tree', '-m', branch, '-p', expectedSha, tree).trim();
      hostGit(bare, 'update-ref', `refs/heads/${branch}`, next);
    }
    await g.pull({ author: AUTHOR });
    expect(await g.resolveRef('HEAD')).toBe(hostGit(bare, 'rev-parse', 'main').trim());
  });

  it('a remote named as the fetch lines of another is refused by name, and pull goes on', async () => {
    const vfs = memoryVfs();
    const g = makeGit({ fs: gitFsOf(vfs), dir: '/c', http: HTTP, corsProxy: '' });
    await g.clone({ url: `http://127.0.0.1:${port}/repo.git` });
    const refusal = "git.remote.name ('origin.fetch' beside 'origin')";
    await expect(g.addRemote('origin.fetch', 'http://127.0.0.1:1/')).rejects.toThrow(refusal);
    await g.pull({ author: AUTHOR });
    // Written by git.
    const config = await vfs.readFileText('/c/.git/config');
    await vfs.writeFile('/c/.git/config', `${config}[remote "origin.fetch"]\n\turl = u\n`);
    await expect(g.fetch()).rejects.toThrow(refusal);
    await expect(g.pull({ author: AUTHOR })).rejects.toThrow(refusal);
    expect(await g.listRemotes()).toHaveLength(2);
  });

  it('another command uses the saved proxy unless explicitly disabled', async () => {
    const fs = gitFsOf(memoryVfs());
    const repo = { fs, dir: '/c', http: HTTP };
    const url = 'http://127.0.0.1:1/repo.git';
    const corsProxy = `http://127.0.0.1:${port}/proxy`;
    await makeGit({ ...repo, corsProxy }).clone({ url });
    vi.stubGlobal('__RIFTY_GIT_CORS_PROXY__', 'http://127.0.0.1:1/other');
    try {
      await makeGit(repo).fetch();
      await expect(makeGit({ ...repo, corsProxy: '' }).fetch()).rejects.toThrow('ECONNREFUSED');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a proxy login never reaches config or errors, even on a failed clone', async () => {
    const vfs = memoryVfs();
    await vfs.mkdir('/f/.git', { recursive: true });
    const corsProxy = 'http://private:secret@127.0.0.1:1/proxy';
    const g = makeGit({ fs: gitFsOf(vfs), dir: '/f', http: HTTP, corsProxy });
    await expect(g.clone({ url: 'https://h.example/r' })).rejects.toThrow(
      /^(?!.*(?:private|secret)).+$/s,
    );
    expect(await vfs.readFileText('/f/.git/config')).not.toMatch(/private|secret/);
  });

  describe('the login of a proxy', () => {
    const url = 'https://h.example/r';
    /** Answers `status`, or fails with the address in its text as `fetch` may. */
    const proxied = async (corsProxy: string, status?: number, onAuth?: GitAuthProvider) => {
      const vfs = memoryVfs();
      await vfs.mkdir('/f/.git', { recursive: true });
      const asked: string[] = [];
      const http = {
        async request({ url }: { url: string }) {
          asked.push(url);
          if (status === undefined) throw new TypeError(`Failed to fetch ${url}`);
          return { url, method: 'GET', statusCode: status, headers: {}, body: [] };
        },
      } as unknown as GitHttp;
      const g = makeGit({ fs: gitFsOf(vfs), dir: '/f', http, corsProxy, onAuth });
      return { vfs, asked, g };
    };
    const noLogin = /^(?!.*(?:private|sec|ret@)).+$/s;

    it.each([
      ['https:/private:secret@proxy.test', 'https://proxy.test'],
      ['https:private:secret@proxy.test/a/', 'https://proxy.test/a'],
      ['https:/private:sec%zzret@proxy.test', 'https://proxy.test'],
      // As a browser's address bar gives it.
      ['https://proxy.test/', 'https://proxy.test'],
      ['https://private:sec%zz\\ret@proxy.test', 'https://proxy.test'],
      ['https://private@proxy.test/?url=', 'https://proxy.test/?url='],
      ['/git-proxy', '/git-proxy'],
    ])('%s is saved and shown without it', async (corsProxy, saved) => {
      const { vfs, asked, g } = await proxied(corsProxy);
      await expect(g.clone({ url })).rejects.toThrow(noLogin);
      expect(await g.getConfig('http.corsProxy')).toBe(saved);
      expect(await vfs.readFileText('/f/.git/config')).toMatch(noLogin);
      await expect(g.fetch()).rejects.toThrow(noLogin);
      await expect(g.lsRemote({ url })).rejects.toThrow(noLogin);
      expect(asked).toHaveLength(3);
      // `node:http` decodes the login.
      expect(() => asked.map(decodeURIComponent)).not.toThrow();
      expect(asked[0]).toMatch(/[^/:][/=]h\.example\/r\/info/);
    });

    it.each([
      'https://private:sec/ret@proxy.test',
      'private:sec@proxy.test',
      'https://sec?ret@p.test',
      'https:/sec?ret@p.test',
      'proxy.test',
      'localhost:8080/p',
    ])('%s is refused before a write or a request', async (corsProxy) => {
      const { vfs, asked, g } = await proxied(corsProxy);
      for (const run of [g.clone({ url }), g.fetch({ url }), g.lsRemote({ url })]) {
        const error = await run.catch((error: Error) => error);
        expect(String(error)).toMatch(/git proxy|%3F/);
        expect(String(error)).toMatch(noLogin);
      }
      expect(asked).toEqual([]);
      expect(await vfs.readdir('/f/.git')).toEqual([]);
    });

    it('is refused beside one of the repository, not beside an empty one', async () => {
      const { asked, g } = await proxied('https://private:secret@proxy.test');
      for (const slashes of ['//', '///'])
        await expect(g.clone({ url: `https:${slashes}me:pw@h.example/r` })).rejects.toThrow(
          'git.cors.logins',
        );
      expect(asked).toEqual([]);
      await expect(g.lsRemote({ url: 'https://@h.example/r' })).rejects.toThrow('Failed to fetch');
    });

    it('is not replaced by the login `onAuth` gives', async () => {
      const onAuth = () => ({ username: 'sender', password: 'password' });
      const { asked, g } = await proxied('https://private:secret@proxy.test', 401, onAuth);
      await expect(g.lsRemote({ url })).rejects.toThrow('git.cors.logins');
      expect(asked).toHaveLength(1);
    });
  });

  it('a clone reads the saved proxy before the realm’s, which it does not save', async () => {
    const fs = gitFsOf(memoryVfs());
    const url = 'http://127.0.0.1:1/repo.git';
    const asked: { url: string; login: string | undefined }[] = [];
    const locked = await startGitServer(reposDir, asked);
    vi.stubGlobal('__RIFTY_GIT_CORS_PROXY__', `http://me:s3@127.0.0.1:${locked.port}/proxy`);
    try {
      const g = makeGit({ fs, dir: '/realm', http: HTTP });
      await g.clone({ url });
      expect(await g.getConfig('http.corsProxy')).toBeUndefined();
      await g.fetch();
      expect(new Set(asked.map(({ login }) => login))).toEqual(new Set(['me:s3']));

      asked.length = 0;
      const saved = makeGit({ fs, dir: '/saved', http: HTTP });
      await saved.init();
      await saved.setConfig('http.corsProxy', `http://127.0.0.1:${port}/proxy`);
      await saved.clone({ url });
      expect(asked).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
      locked.server.close();
    }
  });

  it('a clone into an empty .git fills it, and a failed one leaves it with its settings', async () => {
    const vfs = memoryVfs();
    for (const dir of ['/c', '/f']) await vfs.mkdir(`${dir}/.git`, { recursive: true });
    const git = (dir: string, corsProxy: string) =>
      makeGit({ fs: gitFsOf(vfs), dir, http: HTTP, corsProxy });
    await git('/c', '').clone({ url: `http://127.0.0.1:${port}/repo.git` });
    expect(await vfs.readFileText('/c/readme.txt')).toBe('clone me\n');

    // Nothing listens on port 1.
    const failed = git('/f', 'http://127.0.0.1:1/a#b');
    await expect(failed.clone({ url: 'https://h.example/r' })).rejects.toThrow();
    expect(await failed.getConfig('http.corsProxy')).toBe('http://127.0.0.1:1/a#b');
    expect(await failed.listRemotes()).toEqual([{ remote: 'origin', url: 'https://h.example/r' }]);
    // Again, with the remote there already.
    await expect(failed.clone({ url: 'https://h.example/r' })).rejects.toThrow('ECONNREFUSED');
  });

  it.each([undefined, '+refs/heads/*:refs/remotes/company/*'])(
    'a clone takes an origin with the fetch line %s',
    async (fetch) => {
      const g = makeGit({ fs: gitFsOf(memoryVfs()), dir: '/c', http: HTTP, corsProxy: '' });
      const url = `http://127.0.0.1:${port}/repo.git`;
      await g.init();
      await g.setConfig('remote.origin.url', url);
      if (fetch) await g.setConfig('remote.origin.fetch', fetch);
      await g.clone({ url });
      expect(await g.getConfig('remote.origin.fetch')).toBe('+refs/heads/*:refs/remotes/origin/*');
      expect(await g.resolveRef('HEAD')).toBe(expectedSha);
    },
  );

  it('a clone that could not write what its branch follows is whole the next time', async () => {
    const bare = join(reposDir, 'again.git');
    hostGit(reposDir, 'clone', '-q', '--bare', 'repo.git', bare);
    let full = true;
    const { promises } = gitFsOf(memoryVfs());
    const fs: GitFs = {
      promises: {
        ...promises,
        async writeFile(path, data, options) {
          if (full && String(data).includes('[branch ')) {
            throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
          }
          await promises.writeFile(path, data, options);
        },
      },
    };
    const g = makeGit({ fs, dir: '/c', http: HTTP, corsProxy: '' });
    const url = `http://127.0.0.1:${port}/again.git`;
    await expect(g.clone({ url })).rejects.toThrow('ENOSPC');
    full = false;
    const tree = hostGit(bare, 'rev-parse', 'HEAD^{tree}').trim();
    const next = hostGit(bare, 'commit-tree', '-m', 'next', '-p', 'HEAD', tree).trim();
    hostGit(bare, 'update-ref', 'HEAD', next);
    await g.clone({ url });
    expect(await g.resolveRef('HEAD')).toBe(next);
    expect(await g.getConfig('branch.main.remote')).toBe('origin');
  });

  it.each([
    ['no name', []],
    ['a tag', ['tag', 'loose']],
    ['an annotated tag', ['tag', '-a', '-m', 'x', 'loose']],
  ])('a clone of a remote whose HEAD is a commit with %s is on it, as in git', async (_, tag) => {
    const name = `loose${tag.length}.git`;
    const bare = join(reposDir, name);
    hostGit(reposDir, 'clone', '-q', '--bare', 'repo.git', bare);
    const tree = hostGit(bare, 'rev-parse', 'HEAD^{tree}').trim();
    const loose = hostGit(bare, 'commit-tree', '-m', 'loose', '-p', 'HEAD', tree).trim();
    hostGit(bare, 'update-ref', '--no-deref', 'HEAD', loose);
    if (tag.length) hostGit(bare, ...tag);
    for (const singleBranch of [false, true]) {
      const g = makeGit({ fs: gitFsOf(memoryVfs()), dir: '/c', http: HTTP, corsProxy: '' });
      await g.clone({ url: `http://127.0.0.1:${port}/${name}`, singleBranch });
      expect(await g.resolveRef('HEAD')).toBe(loose);
      expect(await g.currentBranch()).toBeUndefined();
      expect(await g.listBranches()).toEqual([]);
    }
  });

  it('pop in a clone keeps a file a rule names in another case', async () => {
    const vfs = memoryVfs();
    const g = makeGit({ fs: gitFsOf(vfs), dir: '/c', http: HTTP, corsProxy: '' });
    const url = `http://127.0.0.1:${port}/repo.git`;
    await g.clone({ url, singleBranch: true });
    const cwd = join(workDir, 'case');
    const env = { ...process.env, ...FIXED, ...alone };
    // From the directory: the server runs in this process, which waits for git here.
    execFileSync('git', ['clone', '-q', join(reposDir, 'repo.git'), cwd], { env });
    const write = async (path: string, text: string) => {
      writeFileSync(join(cwd, path), text);
      await vfs.writeFile(`/c/${path}`, text);
    };
    await g.setConfig('user.name', AUTHOR.name);
    await g.setConfig('user.email', AUTHOR.email);
    await write('todo', 'stashed');
    execFileSync('git', ['add', 'todo'], { cwd, env });
    execFileSync('git', ['stash'], { cwd, env });
    await g.add('todo');
    await g.stash('push');
    await write('.gitignore', 'TODO\n');
    await write('todo', 'mine');

    const refusal = 'untracked working tree files would be overwritten';
    expect(() => execFileSync('git', ['stash', 'pop'], { cwd, env, stdio: 'pipe' })).toThrow(
      refusal,
    );
    await expect(g.stash('pop')).rejects.toThrow(refusal);
    expect(await vfs.readFileText('/c/todo')).toBe('mine');
  });

  it('rejects a real clone target before writing its earlier ordinary file', async () => {
    const vfs = memoryVfs();
    const g = makeGit({
      fs: gitFsOf(vfs),
      dir: '/c',
      http: HTTP,
      corsProxy: '',
      assertPortablePaths: assertNoClaim,
    });

    await expect(
      g.clone({ url: `http://127.0.0.1:${port}/guarded.git`, singleBranch: true }),
    ).rejects.toMatchObject({ code: 'EPERM' });

    expect(await vfs.exists('/c/a.txt')).toBe(false);
    expect(await vfs.exists(`/c/${CLAIM}`)).toBe(false);
    expect(await vfs.exists('/c/.git')).toBe(false);
  });

  /** A bare copy of repo.git, and a push of one more commit to it. */
  const movingRemote = (name: string) => {
    const env = { ...process.env, ...FIXED };
    const bare = join(reposDir, name);
    execFileSync('git', ['clone', '-q', '--bare', 'repo.git', name], { cwd: reposDir });
    const advance = () => {
      const work = mkdtempSync(join(reposDir, 'work-'));
      execFileSync('git', ['clone', '-q', bare, work], { env });
      writeFileSync(join(work, 'readme.txt'), 'moved\n');
      execFileSync('git', ['commit', '-qam', 'moved'], { cwd: work, env });
      execFileSync('git', ['push', '-q', 'origin', 'main'], { cwd: work, env });
    };
    return { url: `http://127.0.0.1:${port}/${name}`, advance };
  };

  it.each([
    ['readFile', '/c/.git/objects'],
    // The clean-up meets this one too.
    ['readdir', '/c/.git/objects/pack'],
  ] as const)(
    '[fault: torn-state] a clone after one that failed at %s checks out what the remote has now',
    async (verb, broken) => {
      const { url, advance } = movingRemote(`moving-${verb}.git`);
      const vfs = memoryVfs();
      const fs = gitFsOf(vfs);
      const g = makeGit({ fs, dir: '/c', http: HTTP, corsProxy: '' });
      const failure = new VfsError('EIO', broken, 'injected');
      const call = fs.promises[verb] as (path: string, ...rest: unknown[]) => Promise<never>;
      const spy = vi.spyOn(fs.promises, verb).mockImplementation(async (path, ...rest) => {
        if (path?.startsWith(broken)) throw failure;
        return call(path as string, ...rest);
      });
      await expect(g.clone({ url, singleBranch: true })).rejects.toBe(failure);
      spy.mockRestore();

      advance();
      await g.clone({ url, singleBranch: true });
      expect(await vfs.readFileText('/c/readme.txt')).toBe('moved\n');
    },
  );

  it('[fault: torn-state] a clone after one whose clean-up failed refuses, never takes the old commit', async () => {
    const { url, advance } = movingRemote('moving-stuck.git');
    const vfs = memoryVfs();
    const fs = gitFsOf(vfs);
    const g = makeGit({ fs, dir: '/c', http: HTTP, corsProxy: '' });
    const failure = new VfsError('EIO', '/c/.git/objects', 'injected');
    const { readFile } = fs.promises;
    vi.spyOn(fs.promises, 'readFile').mockImplementation(async (path, opts) => {
      if (!path?.startsWith(failure.path)) return readFile(path, opts);
      vi.spyOn(fs.promises, 'unlink').mockRejectedValue(new VfsError('EACCES', '/c', 'stuck'));
      throw failure;
    });
    await expect(g.clone({ url, singleBranch: true })).rejects.toBe(failure);
    vi.restoreAllMocks();

    advance();
    await expect(g.clone({ url, singleBranch: true })).rejects.toThrow(
      "destination path '/c' already exists and is not an empty directory.",
    );
  });

  it.each([
    ['a branch', '.git/refs/heads/main', 'already exists'],
    ['a remote branch', '.git/refs/remotes/origin/main', 'already exists'],
    ['a tag', '.git/refs/tags/v1', 'already exists'],
    ['packed refs', '.git/packed-refs', 'already exists'],
    ['an index', '.git/index', 'already exists'],
    ['refs that cannot be listed', undefined, 'injected'],
  ] as const)('refuses to clone into a .git with %s', async (_, ref, message) => {
    const vfs = memoryVfs();
    const fs = gitFsOf(vfs);
    const g = makeGit({ fs, dir: '/c', http: HTTP, corsProxy: '' });
    await g.init();
    if (ref) {
      await vfs.mkdir(`/c/${ref}`.replace(/\/[^/]*$/, ''), { recursive: true });
      await vfs.writeFile(`/c/${ref}`, `${'1'.repeat(40)}\n`);
    } else {
      await vfs.writeFile('/c/.git/refs/heads/main', `${expectedSha}\n`);
      const { stat, lstat } = fs.promises;
      const broken = (read: typeof stat) => async (path: string) => {
        if (path === '/c/.git/refs/heads/main') throw new VfsError('EIO', path, 'injected');
        return read(path);
      };
      vi.spyOn(fs.promises, 'stat').mockImplementation(broken(stat));
      vi.spyOn(fs.promises, 'lstat').mockImplementation(broken(lstat));
    }
    const request = vi.spyOn(nodeHttp, 'request');
    const url = `http://127.0.0.1:${port}/repo.git`;
    await expect(g.clone({ url, singleBranch: true })).rejects.toThrow(message);
    expect(request).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('refuses to clone into a worktree whose .git is a file', async () => {
    const vfs = memoryVfs();
    const g = makeGit({ fs: gitFsOf(vfs), dir: '/c', http: HTTP, corsProxy: '' });
    await g.init();
    const url = `http://127.0.0.1:${port}/repo.git`;
    await vfs.mkdir('/w', {});
    await vfs.writeFile('/w/.git', 'gitdir: /c/.git\n');
    const linked = makeGit({ fs: gitFsOf(vfs), dir: '/w', http: HTTP, corsProxy: '' });
    await expect(linked.clone({ url, singleBranch: true })).rejects.toThrow('already exists');
  });

  it('refuses to clone over a repository before any request or write', async () => {
    const vfs = memoryVfs();
    const fs = gitFsOf(vfs);
    const url = `http://127.0.0.1:${port}/repo.git`;
    const g = makeGit({ fs, dir: '/c', http: HTTP, corsProxy: '' });
    await g.init();
    await g.clone({ url, singleBranch: true });
    await vfs.writeFile('/c/readme.txt', 'my work\n');

    const request = vi.spyOn(nodeHttp, 'request');
    const verbs = ['writeFile', 'unlink', 'mkdir', 'rmdir', 'symlink', 'chmod'] as const;
    const writes = verbs.map((verb) => vi.spyOn(fs.promises, verb));
    const before = await snapshot(vfs, '/c');
    await expect(g.clone({ url, singleBranch: true })).rejects.toThrow('already exists');
    expect(request).not.toHaveBeenCalled();
    for (const write of writes) expect(write).not.toHaveBeenCalled();
    expect(await snapshot(vfs, '/c')).toEqual(before);
    vi.restoreAllMocks();
  });

  it('does not claim cleanup ownership of a pre-existing clone gitdir', async () => {
    const vfs = memoryVfs();
    await vfs.mkdir('/owned/.git', { recursive: true });
    await vfs.writeFile('/owned/.git/sentinel', 'caller-owned\n');
    const g = makeGit({
      fs: gitFsOf(vfs),
      dir: '/owned',
      http: HTTP,
      corsProxy: '',
      assertPortablePaths: assertNoClaim,
    });

    await expect(
      g.clone({ url: `http://127.0.0.1:${port}/guarded.git`, singleBranch: true }),
    ).rejects.toMatchObject({ code: 'EPERM' });

    expect(await vfs.readFileText('/owned/.git/sentinel')).toBe('caller-owned\n');
    expect(await vfs.exists('/owned/a.txt')).toBe(false);
  });

  it('fetches then rejects a real pull target before changing HEAD or worktree bytes', async () => {
    const vfs = memoryVfs();
    const g = makeGit({
      fs: gitFsOf(vfs),
      dir: '/p',
      http: HTTP,
      corsProxy: '',
      assertPortablePaths: assertNoClaim,
    });
    const url = `http://127.0.0.1:${port}/guarded.git`;
    await g.clone({ url, ref: 'safe', singleBranch: true });
    const safeHead = await g.resolveRef('HEAD');

    await expect(
      g.pull({ url, ref: 'safe', remoteRef: 'main', singleBranch: true, author: AUTHOR }),
    ).rejects.toMatchObject({ code: 'EPERM' });

    expect(await vfs.readFileText('/p/a.txt')).toBe('safe\n');
    expect(await vfs.exists(`/p/${CLAIM}`)).toBe(false);
    expect(await g.resolveRef('HEAD')).toBe(safeHead);
  });

  it('applies an accepted two-phase pull over real smart-HTTP', async () => {
    const vfs = memoryVfs();
    const g = makeGit({
      fs: gitFsOf(vfs),
      dir: '/p',
      http: HTTP,
      corsProxy: '',
      assertPortablePaths: assertNoClaim,
    });
    const url = `http://127.0.0.1:${port}/guarded.git`;
    await g.clone({ url, ref: 'safe', singleBranch: true });
    const before = await g.resolveRef('HEAD');

    await g.pull({ url, ref: 'safe', remoteRef: 'ordinary', singleBranch: true, author: AUTHOR });

    expect(await vfs.readFileText('/p/a.txt')).toBe('ordinary update\n');
    expect(await g.resolveRef('HEAD')).not.toBe(before);
  });

  describe.each([
    ['no path policy', undefined],
    ['a path policy', assertNoClaim],
  ])('a pull over uncommitted work, %s', (_, assertPortablePaths) => {
    async function cloned() {
      const vfs = memoryVfs();
      const g = makeGit({
        fs: gitFsOf(vfs),
        dir: '/p',
        http: HTTP,
        corsProxy: '',
        ...(assertPortablePaths ? { assertPortablePaths } : {}),
      });
      const url = `http://127.0.0.1:${port}/guarded.git`;
      await g.clone({ url, ref: 'safe', singleBranch: true });
      const pull = (ref = 'safe') =>
        g.pull({ url, ref, remoteRef: 'ordinary', singleBranch: true, author: AUTHOR });
      return { vfs, g, pull, head: await g.resolveRef('HEAD') };
    }

    it('keeps what is not in its way', async () => {
      const { vfs, g, pull, head } = await cloned();
      await vfs.writeFile('/p/n', 'staged\n');
      await g.add('n');
      await vfs.writeFile('/p/u', 'untracked\n');
      await pull();
      expect(await vfs.readFileText('/p/a.txt')).toBe('ordinary update\n');
      expect(await g.resolveRef('HEAD')).not.toBe(head);
      expect(await g.status()).toMatchObject([
        { filepath: 'a.txt', status: '111' },
        { filepath: 'n', status: '022' },
        { filepath: 'u', status: '020' },
      ]);
    });

    it('refuses to write over an edit', async () => {
      const { vfs, g, pull, head } = await cloned();
      await vfs.writeFile('/p/a.txt', 'mine\n');
      const index = await vfs.readFile('/p/.git/index');
      await expect(pull()).rejects.toMatchObject({
        name: 'MergeRefusedError',
        fastForward: true,
        cause: { refusals: [{ why: 'changed', files: ['a.txt'] }] },
      });
      expect(await vfs.readFileText('/p/a.txt')).toBe('mine\n');
      expect(await vfs.readFile('/p/.git/index')).toEqual(index);
      expect(await g.resolveRef('HEAD')).toBe(head);
    });

    it('stops at a conflict before it merges', async () => {
      const { vfs, g, pull } = await cloned();
      await vfs.writeFile('/p/a.txt', 'mine\n');
      await g.add('a.txt');
      const mine = await g.commit({ message: 'mine', author: AUTHOR });
      await expect(pull()).rejects.toMatchObject({ reason: 'diverged' });
      await g.setConfig('pull.rebase', 'false');
      await expect(pull()).rejects.toThrow(
        'git.pull.conflict (the merge was not started and your files are as they were: rifty cannot stop at a conflict. Conflicts: a.txt)',
      );
      expect(await vfs.readFileText('/p/a.txt')).toBe('mine\n');
      expect(await g.resolveRef('HEAD')).toBe(mine);
    });

    // `git pull <url> ordinary` on `safe`.
    it('merges another branch into the current one', async () => {
      const { vfs, g, pull } = await cloned();
      await pull('ordinary');
      expect(await vfs.readFileText('/p/a.txt')).toBe('ordinary update\n');
      expect(await g.currentBranch()).toBe('safe');
    });
  });

  it('git pull origin safe into a new repository', async () => {
    const vfs = memoryVfs();
    const g = makeGit({ fs: gitFsOf(vfs), dir: '/p', http: HTTP, corsProxy: '' });
    await vfs.mkdir('/p', { recursive: true });
    await g.init();
    await g.addRemote('origin', `http://127.0.0.1:${port}/guarded.git`);
    await vfs.writeFile('/p/a.txt', 'mine\n');
    const pull = () => g.pull({ remote: 'origin', ref: 'safe', author: AUTHOR });
    await expect(pull()).rejects.toMatchObject({ name: 'MergeRefusedError' });
    expect(await vfs.readFileText('/p/a.txt')).toBe('mine\n');
    await vfs.writeFile('/p/b.txt', 'mine\n');
    await vfs.rm('/p/a.txt');
    await pull();
    expect(await vfs.readFileText('/p/a.txt')).toBe('safe\n');
    expect(await g.currentBranch()).toBe('main');
    expect(await g.resolveRef('HEAD')).toBe(await g.resolveRef('refs/remotes/origin/safe'));
  });

  // The server is in this process: the host's git runs beside it.
  it.each([
    ['a branch', 'ordinary', "Merge branch 'ordinary' of "],
    ['HEAD', 'HEAD', 'Merge http'],
    ['nothing', undefined, 'Merge http'],
  ])(
    "names the address of %s in the merge commit as the host's git does",
    async (_, ref, start) => {
      const host = mkdtempSync(join(tmpdir(), 'rifty-pull-'));
      try {
        const env = { PATH: process.env.PATH, HOME: host, GIT_CONFIG_NOSYSTEM: '1', ...FIXED };
        const native = (...args: string[]) =>
          new Promise<string>((resolve, reject) => {
            const run = spawn('git', args, { cwd: host, env });
            let out = '';
            run.stdout.on('data', (chunk) => {
              out += chunk;
            });
            run.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`${code}`))));
          });
        const at = `127.0.0.1:${port}/guarded.git`;
        await native('clone', '-q', '-b', 'safe', `http://${at}`, '.');
        writeFileSync(join(host, 'mine'), 'mine\n');
        await native('add', '.');
        await native('commit', '-qm', 'mine');
        const address = `http://me:s3"cret@${at}`;
        await native('pull', '-q', '--no-rebase', address, ...(ref ? [ref] : []));

        const vfs = memoryVfs();
        const g = makeGit({ fs: gitFsOf(vfs), dir: '/p', http: HTTP, corsProxy: '' });
        await g.clone({ url: `http://${at}`, ref: 'safe' });
        await vfs.writeFile('/p/mine', 'mine\n');
        await g.add('mine');
        await g.commit({ message: 'mine', author: AUTHOR });
        await g.pull({ url: address, ref, author: AUTHOR, rebase: false });
        const [last] = await g.log({ depth: 1 });
        const theirs = await native('log', '-1', '--format=%s');
        // The branch's name after it is not this row's.
        const said = (message = '') => message.trim().replace(/ into safe$/, '');
        expect(said(last?.message)).toBe(said(theirs));
        expect(theirs.startsWith(start), theirs).toBe(true);
        expect(theirs).toContain(`http://127.0.0.1:${port}/guarded`);
      } finally {
        rmSync(host, { recursive: true });
      }
    },
  );

  it.each([
    ['origin ordinary', { remote: 'origin', ref: 'ordinary' }, 'ordinary update\n'],
    ['<url> ordinary', { url: 'guarded.git', ref: 'ordinary' }, 'ordinary update\n'],
    ['<url>', { url: 'guarded.git' }, 'unsafe\n'],
    ['origin', { remote: 'origin' }, 'safe\n'],
  ])('git pull %s merges what it names, whatever a branch follows', async (_, named, merged) => {
    const vfs = memoryVfs();
    const g = makeGit({ fs: gitFsOf(vfs), dir: '/p', http: HTTP, corsProxy: '' });
    const url = `http://127.0.0.1:${port}/guarded.git`;
    await g.clone({ url, ref: 'safe' });
    const config = await vfs.readFileText('/p/.git/config');
    const follows = '[branch "ordinary"]\n\tremote = origin\n\tmerge = refs/heads/main\n';
    await vfs.writeFile('/p/.git/config', `${config}\n${follows}`);
    await g.pull({ ...named, ...('url' in named ? { url } : {}), author: AUTHOR });
    expect(await vfs.readFileText('/p/a.txt')).toBe(merged);
    expect(await g.currentBranch()).toBe('safe');
  });

  it('a fetch before the first commit takes the remote of the branch, and writes its refs alone', async () => {
    const g = makeGit({ fs: gitFsOf(memoryVfs()), dir: '/p', http: HTTP, corsProxy: '' });
    await g.init();
    await g.addRemote('origin', `http://127.0.0.1:${port}/repo.git`);
    await g.addRemote('far', `http://127.0.0.1:${port}/guarded.git`);
    await g.setConfig(`branch.${await g.currentBranch()}.remote`, 'far');
    await g.fetch();
    await expect(g.resolveRef('refs/remotes/far/safe')).resolves.toMatch(/^[0-9a-f]{40}$/);
    await expect(g.resolveRef('refs/remotes/origin/safe')).rejects.toThrow();
  });

  it.each([
    ['remote.pushDefault', 'pushdefault.git'],
    ['branch.main.pushRemote', 'pushremote.git'],
  ])('a push by %s writes the refs of the remote it went to', async (key, bare) => {
    execFileSync('git', ['clone', '-q', '--bare', 'repo.git', bare], { cwd: reposDir });
    execFileSync('git', ['-C', bare, 'config', 'http.receivepack', 'true'], { cwd: reposDir });
    const g = makeGit({ fs: gitFsOf(memoryVfs()), dir: '/p', http: HTTP, corsProxy: '' });
    await g.clone({ url: `http://127.0.0.1:${port}/repo.git` });
    await g.addRemote('far', `http://127.0.0.1:${port}/${bare}`);
    await g.setConfig(key, 'far');
    const mine = await g.commit({ message: 'mine', author: AUTHOR });
    await g.push(await g.pushTarget({}));
    expect(await g.resolveRef('refs/remotes/far/main')).toBe(mine);
    expect(await g.resolveRef('refs/remotes/origin/main')).toBe(expectedSha);
  });

  it.each([
    ['remote.pushDefault', 'an address'],
    ['branch.main.pushRemote', 'an address'],
    ['branch.main.remote', '.'],
  ])('push and fetch <url> where %s is %s', async (key, value) => {
    const bare = `${key}.git`;
    execFileSync('git', ['clone', '-q', '--bare', 'repo.git', bare], { cwd: reposDir });
    execFileSync('git', ['-C', bare, 'config', 'http.receivepack', 'true'], { cwd: reposDir });
    const url = `http://127.0.0.1:${port}/${bare}`;
    const g = makeGit({ fs: gitFsOf(memoryVfs()), dir: '/p', http: HTTP, corsProxy: '' });
    await g.clone({ url });
    const cloned = await g.resolveRef('HEAD');
    await g.setConfig(key, value === '.' ? value : url);
    const mine = await g.commit({ message: 'mine', author: AUTHOR });
    const push = async (spec: string) =>
      g.push(await g.pushTarget({ repository: url, specs: [spec] }));
    const [sent, ...more] = await push('main');
    expect([sent?.dst, more]).toEqual(['refs/heads/main', []]);
    const there = execFileSync('git', ['-C', bare, 'rev-parse', 'main'], { cwd: reposDir });
    expect(there.toString().trim()).toBe(mine);
    await push('main:x');
    await push(':x');
    await g.fetch({ url });
    expect(await g.resolveRevision('FETCH_HEAD')).toBe(mine);
    // git too, though the address is origin's: `git-small-verbs.integration.test.ts` compares it.
    expect(await g.resolveRef('refs/remotes/origin/main')).toBe(cloned);
  });

  it.each([
    ['a mail as the name', 'user%40mail.com:secret'],
    ['an encoded @ : and /', 'me:s%40e%3Ac%2Fr%20t'],
    ['a second :', 'me:sec:ret:'],
    ['letters beyond ASCII', 'me:п%D0%B0роль'],
    ['a name alone', 'TOKEN'],
    ['a password alone', ':secret'],
  ])('the login of an address reaches the server as from git: %s', async (_, login) => {
    const root = mkdtempSync(join(tmpdir(), 'rifty-git-login-'));
    const asked: { url: string; login: string | undefined }[] = [];
    const started = await startGitServer(root, asked);
    const logins = () => new Set(asked.splice(0).flatMap((request) => request.login ?? []));
    try {
      execFileSync('git', ['clone', '--bare', workDir, 'repo.git'], { cwd: root });
      execFileSync('git', ['config', 'http.receivepack', 'true'], { cwd: join(root, 'repo.git') });
      const url = `http://${login}@127.0.0.1:${started.port}/repo.git`;
      const env = { ...process.env, ...FIXED, HOME: root, GIT_CONFIG_NOSYSTEM: '1' };
      // Asynchronous: the server is in this process.
      const host = (cwd: string, ...args: string[]) =>
        promisify(execFile)('git', args, { cwd, env: { ...env, GIT_TERMINAL_PROMPT: '0' } });
      await host(root, 'clone', url, 'host');
      const sent = logins();
      expect(sent.size).toBe(1);

      for (const corsProxy of ['', `http://127.0.0.1:${started.port}/proxy`]) {
        const vfs = memoryVfs();
        const g = makeGit({ fs: gitFsOf(vfs), dir: '/c', http: HTTP, corsProxy });
        await g.clone({ url });
        expect(await g.getConfig('remote.origin.url')).toBe(url);
        expect(await host(join(root, 'host'), 'config', 'remote.origin.url')).toMatchObject({
          stdout: `${url}\n`,
        });
        await g.fetch({ remote: 'origin' });
        await g.pull({ remote: 'origin', ref: 'main', author: AUTHOR });
        await pushTo(g, 'main:refs/heads/pushed');
        await g.lsRemote({ url });
        const urls = asked.map((request) => request.url);
        expect(urls.filter((path) => path.startsWith('/proxy/') !== (corsProxy !== ''))).toEqual(
          [],
        );
        expect(
          urls.filter((path) => !/^(\/proxy\/127\.0\.0\.1:\d+)?\/repo\.git\//.test(path)),
        ).toEqual([]);
        expect(logins()).toEqual(sent);
      }
    } finally {
      started.server.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  describe('a login goes to the server once it asks, as from git', () => {
    type Wants = 'nothing' | 'all' | 'a POST' | 'a push';
    let root: string;
    let origin: string;
    let login: http.Server;
    let wants: Wants = 'nothing';
    let refusal = 401;
    let bodies: string[] = [];
    const log: string[] = [];
    /** The log since the last call; git asks in more steps, so repeats count once. */
    const asked = () => log.splice(0).filter((line, at, all) => line !== all[at - 1]);
    const host = (cwd: string, ...args: string[]) =>
      promisify(execFile)('git', args, {
        cwd,
        env: {
          ...process.env,
          ...FIXED,
          HOME: root,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_TERMINAL_PROMPT: '0',
        },
      });

    beforeAll(async () => {
      root = mkdtempSync(join(tmpdir(), 'rifty-git-asked-'));
      await host(root, 'clone', '--bare', workDir, 'repo.git');
      await host(join(root, 'repo.git'), 'config', 'http.receivepack', 'true');
      const backend = await startGitServer(root);
      login = http.createServer((req, res) => {
        const basic = req.headers.authorization?.replace(/^Basic /, '');
        const sent = basic && Buffer.from(basic, 'base64').toString('latin1');
        const push = req.url?.includes('receive-pack') === true;
        const need = { nothing: false, all: true, 'a POST': req.method === 'POST', 'a push': push };
        const path = (req.url ?? '').replace(/^\/proxy\/[^/]*/, '');
        const refused = need[wants] && sent !== 'me:good';
        log.push(`${req.method} ${push ? 'push' : 'read'} ${sent ?? '-'} ${refused ? 401 : 200}`);
        const body = createHash('sha256');
        req.on('data', (chunk) => body.update(chunk));
        req.once('end', () => bodies.push(`${sent ?? '-'} ${body.digest('hex')}`));
        if (refused) {
          const scheme = { 'WWW-Authenticate': 'Basic realm="git"', 'Content-Type': 'text/html' };
          // After the body: git, too, repeats a request the server has read.
          req.once('end', () => res.writeHead(refusal, scheme).end('no'));
          return;
        }
        const { method, headers } = req;
        const on = http.request({ port: backend.port, path, method, headers }, (answer) => {
          res.writeHead(answer.statusCode ?? 500, answer.headers);
          answer.pipe(res);
        });
        req.pipe(on);
      });
      await new Promise<void>((resolve) => login.listen(0, '127.0.0.1', resolve));
      login.once('close', () => backend.server.close());
      origin = `127.0.0.1:${(login.address() as { port: number }).port}`;
    });
    afterAll(() => {
      login.close();
      rmSync(root, { recursive: true, force: true });
    });

    const cases = (['nothing', 'all', 'a POST', 'a push'] as const).flatMap((what) =>
      ['good', 'old'].flatMap((password) =>
        ['', '/proxy'].map((proxy) => [what, password, proxy] as const),
      ),
    );
    it.each(cases)(
      'the server wants it for %s, the password is %s%s',
      async (what, password, proxy) => {
        const url = `http://me:${password}@${origin}/repo.git`;
        const name = `${what}-${password}-${proxy.slice(1)}`.replace(/ /g, '-');
        const vfs = memoryVfs();
        const corsProxy = proxy && `http://${origin}${proxy}`;
        const g = makeGit({ fs: gitFsOf(vfs), dir: '/c', http: HTTP, corsProxy });
        wants = 'nothing';
        await host(root, 'clone', url, name);
        await g.clone({ url });
        const at = join(root, name);
        const oid = await g.commit({ message: name, author: AUTHOR });
        await host(at, 'commit', '--allow-empty', '-m', name);
        await host(workDir, 'commit', '--allow-empty', '-m', name);
        await host(workDir, 'push', join(root, 'repo.git'), 'HEAD:main');
        wants = what;
        asked();

        const both: [string, () => Promise<unknown>, () => Promise<unknown>][] = [
          ['ls-remote', () => host(at, 'ls-remote', 'origin'), () => g.lsRemote({ url })],
          [
            'clone',
            () => host(root, 'clone', url, `${name}2`),
            () =>
              makeGit({ fs: gitFsOf(memoryVfs()), dir: '/d', http: HTTP, corsProxy }).clone({
                url,
              }),
          ],
          ['fetch', () => host(at, 'fetch', 'origin'), () => g.fetch({ remote: 'origin' })],
          [
            'push',
            () => host(at, 'push', 'origin', `HEAD:h-${name}`),
            () => pushTo(g, `main:refs/heads/r-${name}`),
          ],
        ];
        expect(oid).toMatch(/^[0-9a-f]{40}$/);
        for (const [command, git, rifty] of both) {
          const expected = await git().then(
            () => 'ok',
            () => 'failed',
          );
          const requests = asked();
          const got = await rifty().then(
            () => 'ok',
            () => 'failed',
          );
          expect.soft([command, got, ...asked()]).toEqual([command, expected, ...requests]);
        }
      },
    );

    const facade = (more: Partial<Parameters<typeof makeGit>[0]> = {}) => {
      const vfs = memoryVfs();
      return {
        vfs,
        g: makeGit({ fs: gitFsOf(vfs), dir: '/c', http: HTTP, corsProxy: '', ...more }),
      };
    };

    it('a push over 1 MiB is repeated byte for byte', async () => {
      const { vfs, g } = facade();
      wants = 'nothing';
      await g.clone({ url: `http://me:good@${origin}/repo.git` });
      await vfs.writeFile('/c/big', randomBytes(3 << 20));
      await g.add('big');
      const oid = await g.commit({ message: 'big', author: AUTHOR });
      wants = 'a POST';
      bodies = [];
      await pushTo(g, 'main:refs/heads/big');
      const [first, second] = bodies.slice(-2).map((line) => line.split(' '));
      expect([first?.[0], second?.[0]]).toEqual(['-', 'me:good']);
      expect(second?.[1]).toBe(first?.[1]);
      const { stdout } = await host(join(root, 'repo.git'), 'rev-parse', 'big');
      expect(stdout.trim()).toBe(oid);
      await host(join(root, 'repo.git'), 'fsck', '--strict');
    });

    it('one address refused opens nothing to the next command', async () => {
      const { g } = facade();
      wants = 'all';
      const url = `http://me:good@${origin}/repo.git`;
      await g.lsRemote({ url });
      wants = 'nothing';
      asked();
      await g.lsRemote({ url });
      expect(asked()).toEqual(['GET read - 200', 'POST read - 200']);
    });

    it('a push asks one address, though the config names another meanwhile', async () => {
      const there: string[] = [];
      const another = origin.replace('127.0.0.1', 'localhost');
      const { g, vfs } = facade({
        http: {
          async request(req) {
            there.push(new URL(req.url).host);
            if (wants === 'all' && req.method === 'POST') {
              const config = await vfs.readFileText('/c/.git/config');
              await vfs.writeFile('/c/.git/config', config.replace(origin, another));
            }
            return HTTP.request(req);
          },
        },
      });
      wants = 'nothing';
      await g.clone({ url: `http://me:good@${origin}/repo.git` });
      await g.createTag({ name: 'one-address' });
      there.length = 0;
      wants = 'all';
      await pushTo(g, 'main:refs/heads/one-address', 'refs/tags/one-address');
      expect(await g.getConfig('remote.origin.url')).toContain(another);
      expect(there).toEqual(Array(6).fill(origin));
    });

    it('a push of tags alone leaves the branch, as from git', async () => {
      const { g } = facade();
      wants = 'nothing';
      const url = `http://me:good@${origin}/repo.git`;
      await g.clone({ url });
      const bare = join(root, 'repo.git');
      const main = async () => (await host(bare, 'rev-parse', 'main')).stdout;
      const before = await main();
      await g.commit({ message: 'ahead', author: AUTHOR });
      for (const name of ['alone-1', 'alone-2']) await g.createTag({ name });
      const sent = await g.push(await g.pushTarget({ repository: 'origin', tags: true }));
      const made = sent.filter(({ status }) => status === 'new').map(({ dst }) => dst);
      expect(made).toEqual(['refs/tags/alone-1', 'refs/tags/alone-2']);
      expect(await main()).toBe(before);
      expect((await host(bare, 'tag', '--list', 'alone-*')).stdout).toBe('alone-1\nalone-2\n');
      await host(root, 'clone', url, 'tags-alone');
      const at = join(root, 'tags-alone');
      await host(at, 'commit', '--allow-empty', '-m', 'ahead');
      await host(at, 'tag', 'alone-3');
      await host(at, 'push', 'origin', '--tags');
      expect(await main()).toBe(before);
    });

    it('a refused login is said as by git, without the login', async () => {
      const { g } = facade();
      wants = 'all';
      // An error that says «shallow» is of a push from a shallow clone, but for an address.
      for (const path of ['repo.git', 'repo.git/', 'repo.git//', 'shallow.git']) {
        const url = `http://me:o%40ld@${origin}/${path}`;
        const git = await host(root, 'ls-remote', url).catch((error) => String(error.stderr));
        const rifty = await g.lsRemote({ url }).catch((error) => `fatal: ${error.message}\n`);
        expect(rifty).toBe(git);
        const shown = `http://${origin}/${path.replace(/\/?$/, '/')}`;
        expect(rifty).toBe(`fatal: Authentication failed for '${shown}'\n`);
      }
    });

    it('`onAuth` is asked once, after the login of the address', async () => {
      const url = `http://me:old@${origin}/repo.git`;
      wants = 'all';
      const sent = async (password: string) => {
        asked();
        const { g } = facade({ onAuth: () => ({ username: 'me', password }) });
        const done = await g.lsRemote({ url }).then(
          () => 'ok',
          (error) => error.name,
        );
        return [done, ...asked()];
      };
      const refused = ['GET read - 401', 'GET read me:old 401'];
      expect(await sent('good')).toEqual([
        'ok',
        ...refused,
        'GET read me:good 200',
        'POST read me:good 200',
      ]);
      expect(await sent('bad')).toEqual([
        'AuthenticationFailedError',
        ...refused,
        'GET read me:bad 401',
      ]);
    });

    it.each([
      ['203, a page to sign in at (Azure DevOps to a browser), as a 401', 203, 'ok'],
      ['407, the proxy that wants a login of its own, not', 407, 'failed'],
    ] as const)('%s', async (_, status, outcome) => {
      const { g } = facade({ corsProxy: `http://${origin}/proxy` });
      wants = 'all';
      refusal = status;
      asked();
      const done = await g
        .lsRemote({ url: `http://me:good@${origin}/repo.git` })
        .then(
          () => 'ok',
          () => 'failed',
        )
        .finally(() => {
          refusal = 401;
        });
      expect(done).toBe(outcome);
      expect(asked().some((line) => line.includes('me:good'))).toBe(outcome === 'ok');
    });
  });
});
