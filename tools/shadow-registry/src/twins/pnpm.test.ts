import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { hasNativePnpm, pinnedPnpm } from './pnpm.ts';

/** `pnpm <args>` 12.31.0 in `/w/a`, a package of the workspace `/w`. */
function wanted(
  packageManager: unknown,
  {
    args = [],
    env = {},
    yaml = '',
    own = '12.31.0',
  }: { args?: string[]; env?: Record<string, string>; yaml?: string; own?: string } = {},
) {
  const fs = new MemoryFsSync();
  const write = (path: string, text: string) => {
    fs.mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
    fs.writeFileSync(path, new TextEncoder().encode(text));
  };
  write('/w/pnpm-workspace.yaml', yaml);
  write('/w/package.json', JSON.stringify({ packageManager }));
  write('/w/a/package.json', '{"packageManager":"pnpm@12.10.0"}');
  write('/other/package.json', '{"packageManager":"pnpm@12.20.0"}');
  return pinnedPnpm(fs, own, { argv: ['node', 'pnpm', ...args], env, cwd: () => '/w/a' });
}

it.each([
  ['/p/src/deep', [], '12.20.0'],
  ['/p/own/src', [], '12.31.0'],
  ['/p/own', ['-C', '..', 'run', 'v'], '12.20.0'],
  // `--dir` is the project's own directory: pnpm looks no higher.
  ['/p', ['--dir', 'src', 'run', 'v'], '12.31.0'],
])('no workspace, in %s %j: %s', (cwd, args, version) => {
  const fs = new MemoryFsSync();
  for (const dir of ['/p/src/deep', '/p/own/src']) fs.mkdirSync(dir, { recursive: true });
  const write = (path: string, text: string) =>
    fs.writeFileSync(path, new TextEncoder().encode(text));
  write('/p/package.json', '{"packageManager":"pnpm@12.20.0"}');
  write('/p/own/package.json', '{"name":"own"}');
  const proc = { argv: ['node', 'pnpm', ...args], env: {}, cwd: () => cwd };
  expect(pinnedPnpm(fs, '12.31.0', proc)).toBe(version);
});

describe('the pnpm a project pins', () => {
  it.each([
    ['pnpm@12.30.1', {}, '12.30.1'],
    ['pnpm@12.29.0+sha512.0a1b', {}, '12.29.0'],
    ['pnpm@12.9.1', {}, '12.9.1'],
    ['pnpm@12.9.2', {}, '12.9.2'],
    [undefined, {}, '12.31.0'],
    ['yarn@4.19.0', {}, '12.31.0'],
    ['pnpm@^12.0.0', {}, '12.31.0'],
    [{ name: 'pnpm' }, {}, '12.31.0'],
    ['pnpm@12.30.1', { args: ['-C', '/other', 'install'] }, '12.20.0'],
    ['pnpm@12.30.1', { args: ['--dir=../../other', 'install'] }, '12.20.0'],
    ['pnpm@12.30.1', { env: { npm_config_manage_package_manager_versions: 'false' } }, '12.31.0'],
    ['pnpm@12.30.1', { yaml: 'packages: [a]\npmOnFail: ignore\n' }, '12.31.0'],
    // Native pnpm 12.31.0: where its own options end and a script's begin.
    ['pnpm@12.30.1', { args: ['install', '-C/other'] }, '12.20.0'],
    ['pnpm@12.30.1', { args: ['add', 'semver', '--dir', '/other'] }, '12.20.0'],
    ['pnpm@12.30.1', { args: ['--filter', 'a', 'run', 'v', '--dir', '/other'] }, '12.30.1'],
    ['pnpm@12.30.1', { args: ['run', '--dir', '/other', 'v'] }, '12.20.0'],
    ['pnpm@12.30.1', { args: ['exec', '-C', '/other', 'tsc'] }, '12.20.0'],
    ['pnpm@12.30.1', { args: ['run', 'v', '--dir', '/other'] }, '12.30.1'],
    ['pnpm@12.30.1', { args: ['run', 'v', '--', '-C', '/other'] }, '12.30.1'],
    ['pnpm@12.30.1', { args: ['run', '--', 'v', '-C', '/other'] }, '12.30.1'],
    ['pnpm@12.30.1', { args: ['exec', 'tsc', '-C', '/other'] }, '12.30.1'],
    ['pnpm@12.30.1', { args: ['test', '--dir', '/other'] }, '12.30.1'],
    ['pnpm@12.30.1', { args: ['run', 'v', '--pm-on-fail=ignore'] }, '12.30.1'],
    // And how it is told not to switch.
    ['pnpm@12.30.1', { yaml: '"pmOnFail": \'warn\' # why\n' }, '12.31.0'],
    ['pnpm@12.30.1', { yaml: '{pmOnFail: error}\n' }, '12.31.0'],
    ['pnpm@12.30.1', { yaml: 'pmOnFail: download\n' }, '12.30.1'],
    ['pnpm@12.30.1', { env: { PNPM_CONFIG_PM_ON_FAIL: 'ignore' } }, '12.31.0'],
    ['pnpm@12.30.1', { env: { pnpm_config_pm_on_fail: 'error' } }, '12.31.0'],
    ['pnpm@12.30.1', { env: { npm_config_pm_on_fail: 'ignore' } }, '12.30.1'],
    [
      'pnpm@12.30.1',
      { env: { pnpm_config_pm_on_fail: 'download' }, yaml: 'pmOnFail: ignore\n' },
      '12.30.1',
    ],
    ['pnpm@12.30.1', { env: { NPM_CONFIG_MANAGE_PACKAGE_MANAGER_VERSIONS: 'False' } }, '12.31.0'],
    ['pnpm@12.30.1', { env: { pnpm_config_manage_package_manager_versions: '0' } }, '12.31.0'],
    ['pnpm@12.30.1', { env: { npm_config_manage_package_manager_versions: 'no' } }, '12.30.1'],
    ['pnpm@12.30.1', { args: ['--pm-on-fail=ignore', 'install'] }, '12.31.0'],
    ['pnpm@12.30.1', { args: ['--pm-on-fail', 'warn', 'install'] }, '12.31.0'],
    ['pnpm@12.30.1', { args: ['--config.pmOnFail=ignore', 'install'] }, '12.31.0'],
  ])('%j %j: %s', (pin, options, version) => {
    expect(wanted(pin, options)).toBe(version);
  });

  it.each([
    ['pnpm@12.0.0', {}, /set "packageManager": "pnpm@12\.9\.1" in \/w\/package\.json/],
    ['pnpm@12.9.0', {}, /"pnpm@12\.9\.1"/],
    ['pnpm@11.29.1', {}, /pins pnpm 11\.29\.1 .* run npx pnpm@11\.29\.1/],
    [undefined, { own: '12.5.0' }, /from 12\.9\.1 on/],
    [
      'pnpm@13.0.0-alpha.0',
      {},
      /pins pnpm 13\.0\.0-alpha\.0, .* releases of pnpm 12 alone, from 12\.9\.1 on/,
    ],
    [undefined, { own: '13.0.0-alpha.0' }, /releases of pnpm 12 alone, from 12\.9\.1 on/],
  ])('%j %j is refused by name', (pin, options, text) => {
    expect(() => wanted(pin, options)).toThrow(text);
  });

  it('is native from 12 on', () => {
    expect(
      ['9.15.0', '10.33.4', '11.29.1', '12.0.0', '12.31.0', '13.0.0-alpha.0'].map(hasNativePnpm),
    ).toEqual([false, false, false, true, true, true]);
  });
});
