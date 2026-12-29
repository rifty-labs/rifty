/**
 * The server's list of refs breaks off, for the host's git and for rifty's: one real HTTP server
 * before `git http-backend`. rifty asks through the host's `fetch`, as in a page.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Shell } from '../src/index.ts';
import { gitHttpBackendAvailable } from './_git-http-server.ts';
import { ENV, Repo, native, root, save, state } from './_host-git.ts';

interface Answer {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}
type Send = (answer: Answer, res: ServerResponse) => void;

const plainly: Send = ({ status, headers, body }, res) => res.writeHead(status, headers).end(body);
let send: Send = plainly;

function serve(req: IncomingMessage, res: ServerResponse): void {
  const { pathname, search } = new URL(req.url ?? '', 'http://x');
  const cgi = spawn('git', ['http-backend'], {
    env: {
      PATH: process.env.PATH,
      GIT_PROJECT_ROOT: root,
      GIT_HTTP_EXPORT_ALL: '1',
      PATH_INFO: pathname,
      QUERY_STRING: search.slice(1),
      REQUEST_METHOD: req.method,
      CONTENT_TYPE: req.headers['content-type'] ?? '',
      HTTP_CONTENT_ENCODING: String(req.headers['content-encoding'] ?? ''),
      GIT_PROTOCOL: String(req.headers['git-protocol'] ?? ''),
    },
  });
  cgi.stdin.on('error', () => {});
  req.pipe(cgi.stdin);
  const parts: Buffer[] = [];
  cgi.stdout.on('data', (part: Buffer) => parts.push(part));
  cgi.on('close', () => {
    const all = Buffer.concat(parts);
    const end = all.indexOf('\r\n\r\n');
    const lines = all.subarray(0, end).toString().split('\r\n');
    const { Status = '200', ...headers } = Object.fromEntries(
      lines.map((line) => line.split(': ', 2) as [string, string]),
    );
    send({ status: Number.parseInt(Status), headers, body: all.subarray(end + 4) }, res);
  });
}

const server = createServer(serve);
let real = '';
beforeAll(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  real = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { fetch } = globalThis;
  // Only the name is looked up here: rifty keeps loopback to its own servers.
  vi.stubGlobal('fetch', (to: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(to, init);
    const url = request.url.replace('http://git.test', real);
    return fetch(url, new Request(url, request));
  });
});
afterAll(() => {
  vi.unstubAllGlobals();
  server.closeAllConnections();
  server.close();
});

/** Beside {@link native}, which holds the server up. */
const host = (cwd: string, line: string) =>
  new Promise<{ code: number | null; out: string; err: string }>((done) => {
    const env = {
      ...ENV,
      PATH: process.env.PATH,
      HOME: root,
      GIT_TERMINAL_PROMPT: '0',
      LC_ALL: 'C',
    };
    const run = spawn('git', line.split(' '), { cwd, env });
    let [out, err] = ['', ''];
    run.stdout.on('data', (text) => {
      out += text;
    });
    run.stderr.on('data', (text) => {
      err += text;
    });
    run.on('close', (code) => done({ code, out, err }));
  });

/** Lists end inside the line of `ref`, before it or before their last flush. */
const CUTS: Record<string, (ref: string) => Send> = {
  // The name ends with what a flush looks like.
  'inside a line': (ref) => cutAt(ref, (from, line) => from + line - 1),
  'between two lines': (ref) => cutAt(ref, (from) => from),
  'before the end': (ref) => cutAt(ref, (_, __, all) => all - 4),
  // No cut: a packet no list has, and a flush where none is before a cut list.
  'by a packet of no kind': (ref) =>
    altered(ref, (body, from) => [body.subarray(0, from), '0003', body.subarray(from)]),
  'by the end of an answer': (ref) =>
    altered(ref, (body, from) => [body.subarray(0, from), '0002', body.subarray(from)]),
  'after a flush': (ref) => altered(ref, (body, from) => ['0000', body.subarray(0, from)]),
  'by a lost connection': (ref) => cutAt(ref, (from) => from, true),
};
let hits = 0;
function cutAt(ref: string, to: (from: number, line: number, all: number) => number, lost = false) {
  const cut: Send = (answer, res) => {
    const { status, headers, body } = answer;
    const found = new RegExp(`....[0-9a-f]{40} ${ref}\n`).exec(body.toString('latin1'));
    if (!found) return plainly(answer, res);
    hits++;
    const part = body.subarray(0, to(found.index, found[0].length, body.length));
    if (!lost) return plainly({ status, headers, body: part }, res);
    res.writeHead(status, { ...headers, 'Content-Length': String(body.length) });
    res.write(part, () => setTimeout(() => res.destroy(), 20));
  };
  return cut;
}

function altered(ref: string, to: (body: Buffer, from: number) => (Buffer | string)[]): Send {
  return (answer, res) => {
    const from = answer.body.toString('latin1').search(new RegExp(`....[0-9a-f]{40} ${ref}\n`));
    if (from < 0) return plainly(answer, res);
    hits++;
    const parts = to(answer.body, from).map((part) => Buffer.from(part));
    plainly({ ...answer, body: Buffer.concat(parts) }, res);
  };
}

const LINES: [line: string, ref: string][] = [
  ['fetch -p', 'refs/heads/z0000'],
  ['fetch -p --prune-tags', 'refs/tags/z0000'],
  ['pull', 'refs/heads/z0000'],
  ['ls-remote origin', 'refs/heads/z0000'],
  ['push origin main:new', 'refs/heads/z0000'],
  ['clone --depth 1 URL new', 'refs/tags/z0000'],
  ['clone --depth 1 URL new', 'refs/heads/z0000'],
  ['clone URL new', 'refs/heads/z0000'],
];

function upstream(name: string): Repo {
  const up = new Repo(join(root, name));
  up.mkdir('.').git('init', '-q', '-b', 'main').write('a', '1\n').git('add', '.');
  up.git('commit', '-qm', 'one').git('config', 'http.receivepack', 'true');
  return up;
}

async function shellIn(line: string) {
  const shell = new Shell({ cwd: '/', env: ENV });
  const { exitCode, stderr } = await shell.run(line);
  expect(exitCode, `${line}: ${stderr}`).toBe(0);
  return shell;
}

describe.runIf(gitHttpBackendAvailable())('a list of refs that breaks off', () => {
  it.each(
    Object.keys(CUTS).flatMap((cut, n) =>
      LINES.map(([line, ref], m) => [cut, line, ref, `cut${n}${m}`] as const),
    ),
  )('%s: git %s, at %s', async (cut, line, ref, name) => {
    const up = upstream(name).git('branch', 'z0000').git('tag', 'z0000');
    send = plainly;
    installMemoryFs();
    const mine = join(root, `${name}-host`);
    expect((await host(root, `clone -q ${real}/${name}/.git ${mine}`)).code).toBe(0);
    const shell = await shellIn(`git clone http://git.test/${name}/.git r && cd r && ls`);
    up.write('a', '2\n').git('commit', '-qam', 'two');
    save('/r', join(root, `${name}-0`));
    const [was, git, there] = [state(join(root, `${name}-0`)), state(mine), state(up.dir)];

    const asked = (url: string) => line.replace('URL', `${url}/${name}/.git`);
    hits = 0;
    send = (CUTS[cut] as (ref: string) => Send)(ref);
    // git's `pull` says 1 for a fetch that failed.
    expect((await host(mine, asked(real))).code).toBe(line === 'pull' ? 1 : 128);
    expect(hits, 'git was sent a cut list').toBeGreaterThan(0);
    hits = 0;
    const run = await shell.run(`git ${asked('http://git.test')}`);
    expect(hits, 'rifty was sent a cut list').toBeGreaterThan(0);
    expect(run).toMatchObject({ exitCode: 128, stdout: '' });
    save('/r', join(root, `${name}-1`));
    expect(state(join(root, `${name}-1`))).toEqual(was);
    expect(state(mine)).toEqual(git);
    expect(state(up.dir)).toEqual(there);
  });
});

/** A proxy with a limit of its own ends a pack in the middle, or drops the connection there. */
const PACKS: Record<string, { at: number; lost: boolean }> = {
  'ends early': { at: 0.5, lost: false },
  'ends before its checksum': { at: 1, lost: false },
  'loses the connection': { at: 0.5, lost: true },
};
describe.runIf(gitHttpBackendAvailable())('a pack that breaks off', () => {
  it.each(
    Object.keys(PACKS).flatMap((cut, n) =>
      ['clone URL new', 'clone --depth 1 URL new', 'fetch', 'pull'].map(
        (line, m) => [cut, line, `pack${n}${m}`] as const,
      ),
    ),
  )('%s: git %s', async (cut, line, name) => {
    const up = upstream(name);
    send = plainly;
    installMemoryFs();
    const mine = join(root, `${name}-host`);
    expect((await host(root, `clone -q ${real}/${name}/.git ${mine}`)).code).toBe(0);
    const shell = await shellIn(`git clone http://git.test/${name}/.git r && cd r && ls`);
    up.write('big', randomBytes(300_000).toString('hex'))
      .git('add', '.')
      .git('commit', '-qm', 'two');
    save('/r', join(root, `${name}-0`));
    const [was, git] = [state(join(root, `${name}-0`)), state(mine)];

    const { at, lost } = PACKS[cut] as { at: number; lost: boolean };
    let hits = 0;
    send = (answer, res) => {
      const { status, headers, body } = answer;
      if (!body.includes('PACK')) return plainly(answer, res);
      hits++;
      const part = body.subarray(0, at === 1 ? body.length - 30 : body.length * at);
      if (!lost) return plainly({ status, headers, body: part }, res);
      res.writeHead(status, { ...headers, 'Content-Length': String(body.length) });
      res.write(part, () => setTimeout(() => res.destroy(), 20));
    };
    const asked = (url: string) => line.replace('URL', `${url}/${name}/.git`);
    expect((await host(mine, asked(real))).code).toBe(line === 'pull' ? 1 : 128);
    const run = await shell.run(`git ${asked('http://git.test')}`);
    expect(hits, 'both were sent a cut pack').toBe(2);
    expect(run).toMatchObject({ exitCode: 128, stdout: '' });
    expect(run.stderr).toMatch(/--depth 1/);
    save('/r', join(root, `${name}-1`));
    expect(state(join(root, `${name}-1`))).toEqual(was);
    expect(state(mine)).toEqual(git);
    send = plainly;
    expect(await shell.run(`git ${asked('http://git.test')}`), 'then whole').toMatchObject({
      exitCode: 0,
    });
  });
});

/** Answers that are no broken list: `ls-remote` as git's, or rifty's words. */
const OTHERS: Record<string, { sends: Send; code: number; says?: string }> = {
  'in pieces': {
    code: 0,
    sends: async ({ status, headers, body }, res) => {
      res.writeHead(status, headers);
      for (let at = 0; at < body.length; at += 7) {
        res.write(body.subarray(at, at + 7));
        await new Promise((next) => setImmediate(next));
      }
      res.end();
    },
  },
  compressed: {
    code: 0,
    sends: ({ status, headers, body }, res) =>
      plainly(
        { status, headers: { ...headers, 'Content-Encoding': 'gzip' }, body: gzipSync(body) },
        res,
      ),
  },
  'a page': {
    code: 128,
    says: 'Remote did not reply using the "smart" HTTP protocol. Expected "001e# service=git-upload-pack" but received: <html>Sign in</html>\n',
    sends: (_, res) =>
      plainly(
        {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
          body: Buffer.from('<html>Sign in</html>'),
        },
        res,
      ),
  },
  'words that begin with hexadecimal digits': {
    code: 128,
    says: 'Remote did not reply using the "smart" HTTP protocol. Expected "001e# service=git-upload-pack" but received: Access denied\n',
    sends: (_, res) =>
      plainly(
        {
          status: 200,
          headers: { 'Content-Type': 'text/plain' },
          body: Buffer.from('Access denied'),
        },
        res,
      ),
  },
  'nothing at all': {
    code: 128,
    says: 'Empty response from git server.\n',
    sends: ({ headers }, res) => plainly({ status: 200, headers, body: Buffer.alloc(0) }, res),
  },
  'not there': {
    code: 128,
    says: 'HTTP Error: 404 Not Found\n',
    sends: (_, res) => plainly({ status: 404, headers: {}, body: Buffer.from('gone') }, res),
  },
  'not allowed': {
    code: 128,
    says: 'HTTP Error: 401 Unauthorized\n',
    sends: (_, res) =>
      plainly(
        { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="x"' }, body: Buffer.alloc(0) },
        res,
      ),
  },
  'an error of the server': {
    code: 128,
    says: 'remote error: no such one\n',
    sends: ({ headers }, res) =>
      plainly({ status: 200, headers, body: Buffer.from('0013ERR no such one') }, res),
  },
};
describe.runIf(gitHttpBackendAvailable())('other answers in place of a list', () => {
  it.each(Object.entries(OTHERS))('%s', async (what, { sends, code, says }) => {
    const name = `other${Object.keys(OTHERS).indexOf(what)}`;
    upstream(name).git('branch', 'z0000').git('tag', 'light');
    send = sends;
    installMemoryFs();
    const git = await host(root, `ls-remote ${real}/${name}/.git`);
    const run = await new Shell({ cwd: '/', env: ENV }).run(
      `git ls-remote http://git.test/${name}/.git`,
    );
    expect(run.exitCode).toBe(code);
    if (code === 0) expect(run.stdout.split('\n').sort()).toEqual(git.out.split('\n').sort());
    if (says) expect(run.stderr).toBe(says);
  });

  it('a repository without a commit on a server that knows no version 2', async () => {
    const name = 'old-empty';
    new Repo(join(root, name)).mkdir('.').git('init', '-q', '-b', 'main');
    // Such a server lists nothing, and has no answer to `ls-refs`.
    send = ({ status, headers, body }, res) => {
      const list = body.subarray(0, 5).toString() === '001e#' || body.includes('version 2');
      const none = Buffer.from(list ? '001e# service=git-upload-pack\n00000000' : '');
      plainly({ status, headers, body: none }, res);
    };
    installMemoryFs();
    const git = await host(root, `ls-remote ${real}/${name}/.git`);
    const shell = new Shell({ cwd: '/', env: ENV });
    expect(git).toMatchObject({ code: 0, out: '' });
    expect(await shell.run(`git ls-remote http://git.test/${name}/.git`)).toMatchObject({
      ...{ exitCode: 0, stdout: '', stderr: '' },
    });
    await shellIn(`git clone http://git.test/${name}/.git r`);
  });

  it('a repository without a commit', async () => {
    const up = new Repo(join(root, 'empty'));
    up.mkdir('.').git('init', '-q', '-b', 'main').git('config', 'http.receivepack', 'true');
    up.git('config', 'receive.denyCurrentBranch', 'ignore');
    send = plainly;
    installMemoryFs();
    const shell = await shellIn('git clone http://git.test/empty/.git r && cd r && ls');
    for (const line of ['git ls-remote origin', 'git fetch -p'])
      expect(await shell.run(line), line).toMatchObject({ exitCode: 0, stdout: '' });
    const pushed = await shell.run(
      'echo 1 > a; git add a; git commit -m one; git push origin main',
    );
    expect(pushed.exitCode, pushed.stderr).toBe(0);
    expect(native(up.dir, ['log', '--format=%s', 'main']).out).toBe('one\n');
  });
});
