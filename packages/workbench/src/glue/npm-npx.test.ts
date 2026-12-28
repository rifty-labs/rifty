import { MemoryVfs } from '@riftydev/vfs';
import { expect, it } from 'vitest';
import { localNpxContext } from './npm-npx.ts';

it('a configured custom script-shell cannot silently run as sh', async () => {
  const vfs = new MemoryVfs();
  await vfs.mkdir('/app');
  await vfs.writeFile('/app/.npmrc', 'script-shell=/custom/sh\n');
  const output = { write() {} };
  await expect(
    localNpxContext(
      vfs,
      { cwd: '/app', env: { PATH: '/usr/bin' }, stdout: output, stderr: output },
      'probe',
      '/app/node_modules/.bin',
      false,
    ),
  ).rejects.toThrow('npm.exec.script-shell');
});

it('npm 11.21.3 exits silently for an invalid loglevel', async () => {
  const vfs = new MemoryVfs();
  await vfs.mkdir('/app');
  let out = '';
  const stream = {
    write(chunk: string | Uint8Array) {
      out += chunk;
    },
  };
  const code = await localNpxContext(
    vfs,
    {
      cwd: '/app',
      env: { PATH: '/usr/bin', npm_config_loglevel: 'weird' },
      stdout: stream,
      stderr: stream,
    },
    'probe',
    '/app/node_modules/.bin',
    false,
  );
  expect({ code, out }).toEqual({ code: 1, out: '' });
});
