import { registerBuiltins } from '@riftydev/io';
import { baseBuiltins } from '@riftydev/runtime-js/internal/builtins/base';
import { MemoryFsSync, setSyncMirror } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import type { NpmInstallMessage } from './npm-install-route.ts';
import { runNpmHere } from './npm-process-run.ts';

// As every worker entry does.
registerBuiltins([baseBuiltins]);

it('the owner is given what the program gave npm, and reads its settings itself', async () => {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/app/in', { recursive: true });
  fs.writeFileSync('/app/package.json', new TextEncoder().encode('{}'));
  fs.writeFileSync(
    '/app/.npmrc',
    new TextEncoder().encode('@acme:registry=${npm_config_registry}'),
  );
  setSyncMirror(fs);
  const args = ['--registry', 'http://own.test/', 'i', '-f', '--//own.test/:_authToken=T', 'ms'];
  const env = { npm_config_userconfig: '../user.npmrc' };
  expect(await sentBy(args, '/app/in', env)).toEqual({ op: 'start', args, cwd: '/app/in', env });
});

it('its scripts measure into the directory it was given, wherever they run', async () => {
  const given = async (NODE_V8_COVERAGE: string) =>
    (await sentBy(['i', 'ms'], '/app/in', { NODE_V8_COVERAGE })) as unknown as { env: object };
  expect((await given('tmp')).env).toEqual({ NODE_V8_COVERAGE: '/app/in/tmp' });
  expect((await given('/cov')).env).toEqual({ NODE_V8_COVERAGE: '/cov' });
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
