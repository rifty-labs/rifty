import { installHttpRegistry } from '@riftydev/net';
import { MemoryVfs } from '@riftydev/vfs';
import { expect, it } from 'vitest';
import { npmRegistry, npmSettingsEnv } from './npm-config.ts';

it('npm’s scripts learn a registry that is not npm’s default: the project’s, else the connected one', async () => {
  const vfs = new MemoryVfs();
  await vfs.mkdir('/app');
  const at = (env: Record<string, string> = {}) => npmRegistry(vfs, { cwd: '/app', env });
  expect(await at()).toBeUndefined();
  installHttpRegistry(
    JSON.stringify({ origin: 'https://packages.test', base: 'http://localhost/registry' }),
  );
  expect(await at()).toBe('https://packages.test/');
  await vfs.writeFile('/app/.npmrc', 'registry=https://${HOST}/npm\n');
  expect(await at({ HOST: 'own.test' })).toBe('https://own.test/npm');
  // It is in npm's environment as the caller wrote it.
  expect(await at({ npm_config_registry: 'https://env.test' })).toBeUndefined();
  await vfs.writeFile('/app/.npmrc', 'registry=https://registry.npmjs.org\n');
  expect(await at()).toBeUndefined();
});

it.each([
  // .npmrc, flag, the caller's variable; what npm 11.21.3 gives a script
  ['', undefined, undefined, undefined],
  ['', true, undefined, 'true'],
  ['', false, undefined, undefined],
  ['true', undefined, undefined, 'true'],
  ['true', false, undefined, ''],
  ['', undefined, 'true', undefined],
  ['true', undefined, 'false', undefined],
  ['', false, 'true', ''],
] as const)(
  'ignore-scripts: .npmrc %j, flag %j, variable %j',
  async (rc, flag, variable, given) => {
    const vfs = new MemoryVfs();
    await vfs.mkdir('/app');
    if (rc)
      await vfs.writeFile(
        '/app/.npmrc',
        `registry=https://registry.npmjs.org\nignore-scripts=${rc}\n`,
      );
    const env: Record<string, string> =
      variable === undefined ? {} : { npm_config_ignore_scripts: variable };
    const settings = await npmSettingsEnv(vfs, { cwd: '/app', env }, { 'ignore-scripts': flag });
    expect(settings.npm_config_ignore_scripts).toBe(given);
  },
);
