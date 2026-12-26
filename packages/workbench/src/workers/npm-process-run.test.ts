import { MemoryFsSync, setSyncMirror } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import type { NpmInstallMessage } from './npm-install-route.ts';
import { runNpmHere } from './npm-process-run.ts';

it.each([
  ['--loglevel=notice', 'notice'],
  ['--no-audit', 'silent'],
])('%s over loglevel=silent of .npmrc: the owner is told %s', async (flag, level) => {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/app', { recursive: true });
  fs.writeFileSync('/app/package.json', new TextEncoder().encode('{}'));
  fs.writeFileSync('/app/.npmrc', new TextEncoder().encode('loglevel=silent\n'));
  setSyncMirror(fs);
  const sent = await sentBy(['install', flag, 'ms']);
  expect(sent).toMatchObject({ op: 'start', env: { npm_config_loglevel: level } });
});

it('the owner is told of keys by their flags, and of the user’s file by its whole path', async () => {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/app/in', { recursive: true });
  fs.writeFileSync('/app/package.json', new TextEncoder().encode('{}'));
  setSyncMirror(fs);
  const key = '--//own.test/:_authToken=T';
  const env = { npm_config_userconfig: '../user.npmrc' };
  expect(await sentBy(['install', '-f', key, 'ms'], '/app/in', env)).toMatchObject({
    args: [
      'install',
      '--force=true',
      key,
      '--userconfig=/app/user.npmrc',
      expect.any(String),
      'ms',
    ],
    cwd: '/app',
    // As the caller wrote it: npm's scripts get that.
    env,
  });
});

async function sentBy(args: readonly string[], cwd = '/app', env = {}) {
  const sent: NpmInstallMessage[] = [];
  const proc = {
    cwd: () => cwd,
    env,
    on() {},
    removeListener() {},
    stdout: { write() {} },
    stderr: { write() {} },
  } as unknown as NodeJS.Process;
  const exit = await runNpmHere(args, proc, (message) => {
    sent.push(message);
    return message.op === 'start' ? { id: 1 } : { output: [], exit: 0 };
  });
  expect(exit).toBe(0);
  return sent[0];
}
