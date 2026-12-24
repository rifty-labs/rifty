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
  const sent: NpmInstallMessage[] = [];
  const proc = {
    cwd: () => '/app',
    env: {},
    on() {},
    removeListener() {},
    stdout: { write() {} },
    stderr: { write() {} },
  } as unknown as NodeJS.Process;
  const exit = await runNpmHere(['install', flag, 'ms'], proc, (message) => {
    sent.push(message);
    return message.op === 'start' ? { id: 1 } : { output: [], exit: 0 };
  });
  expect(exit).toBe(0);
  expect(sent[0]).toMatchObject({ op: 'start', env: { npm_config_loglevel: level } });
});
