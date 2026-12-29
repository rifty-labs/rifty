import { spawnSync } from 'node:child_process';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { hasNativePnpm, pinnedPnpm, pnpmSource } from './pnpm.ts';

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

describe('a crash of the wasm build', () => {
  const entry = (error: string) =>
    `const runWasm = async () => { throw Object.assign(new Error('${error}'), { name: '${error === 'other' ? 'Error' : 'RuntimeError'}' }); };
const artifact = '';
process.exitCode = await runWasm(artifact, { executable: '', args: [''] })
`;
  const run = (error: string) => {
    const scope = { dir: '/t', pkg: { name: '@pnpm/wasm', version: '12.30.1' } };
    const source = pnpmSource('/t/dist/pnpm.mjs', scope, entry(error)) as string;
    return spawnSync(process.execPath, ['--input-type=module', '-e', source], { encoding: 'utf8' });
  };
  it('is told with the version and what to do, status 1', () => {
    const { status, stderr } = run('memory access out of bounds');
    expect(status).toBe(1);
    expect(stderr).toBe(
      'pnpm 12.30.1 crashed: memory access out of bounds in its WebAssembly build. The fault is in pnpm itself, Node has it too. What it was doing is not finished: run the command again.\n',
    );
  });
  it('leaves any other error as it is', () => {
    expect(run('other').stderr).toContain('Error: other');
  });
});
