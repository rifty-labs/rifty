/** A login the server refuses: what the terminal prints, beside git. */
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHttpServer } from '@riftydev/net';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs, resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';

const ENV = {
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.com',
};

interface Answer {
  statusCode: number;
  setHeader(name: string, value: string): unknown;
  end(body: string): unknown;
}
const refuse = (_req: unknown, res: Answer) => {
  res.statusCode = 401;
  res.setHeader('WWW-Authenticate', 'Basic realm="r"');
  res.end('');
};
// The same answers for git over a socket and for rifty over its own network.
const real = createServer(refuse);
const virtual = createHttpServer(refuse);
let host = '';

beforeEach(async () => {
  host = mkdtempSync(join(tmpdir(), 'git-login-refused-'));
  installMemoryFs();
  syncMirror().mkdirSync('/w', {});
  syncMirror().writeFileSync('/w/a', new Uint8Array());
  writeFileSync(join(host, 'a'), '');
  await new Promise<void>((done) => real.listen(0, 'localhost', done));
  await new Promise<void>((done) => virtual.listen(0, done));
});
afterEach(() => {
  real.close();
  virtual.close();
  resetSyncMirror();
  rmSync(host, { recursive: true, force: true });
});

const git = (args: readonly string[]) =>
  new Promise<{ code: number; text: string }>((done) => {
    const env = {
      ...process.env,
      ...ENV,
      LC_ALL: 'C',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
    };
    execFile('git', args, { cwd: host, env }, (error, stdout, stderr) =>
      done({ code: Number(error?.code ?? 0), text: stdout + stderr }),
    );
  });

it('is told as by git, without the name and the password', async () => {
  const shell = new Shell({ cwd: '/w', env: ENV });
  const rifty = async (args: readonly string[]) => {
    const { exitCode, stdout, stderr } = await shell.run(`git ${args.join(' ')}`);
    return { code: exitCode, text: stdout + stderr };
  };
  const run = async (tool: typeof git, port: number) => {
    const url = `http://me:old@localhost:${port}/repo.git`;
    for (const args of [
      ['init', '-q', '-b', 'main'],
      ['add', 'a'],
      ['commit', '-m', 'one'],
      ['remote', 'add', 'origin', url],
    ])
      expect(await tool(args), args.join(' ')).toMatchObject({ code: 0 });
    const said: Record<string, { code: number; text: string }> = {};
    for (const args of [
      ['clone', url, 'copy'],
      ['ls-remote', 'origin'],
      ['fetch', 'origin'],
      ['pull', 'origin', 'main'],
      ['push', 'origin', 'main'],
      ['push', '--tags', 'origin'],
    ]) {
      const { code, text } = await tool(args);
      said[args[0] === 'clone' ? 'clone' : args.join(' ')] = {
        code,
        text: text.replaceAll(`:${port}/`, ':PORT/'),
      };
    }
    return said;
  };

  const as = await run(git, (real.address() as AddressInfo).port);
  expect(as['fetch origin']).toEqual({
    code: 128,
    text: "fatal: Authentication failed for 'http://localhost:PORT/repo.git/'\n",
  });
  expect(await run(rifty, virtual.address()?.port ?? 0)).toEqual(as);
});
