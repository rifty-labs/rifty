import { Shell } from '@riftydev/shell';
import { MemoryVfs } from '@riftydev/vfs';
import { createMemoryFs } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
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

const MONOREPO = {
  '/app/package.json': '{"name":"root","version":"1.0.0","workspaces":["ws/*"]}',
  '/app/ws/a/package.json': '{"name":"a","version":"1.0.0"}',
  '/app/ws/b/package.json': '{"name":"b","version":"1.0.0"}',
  '/app/ws/without/node_modules/keep': '',
  '/app/ws/without/sub/keep': '',
  '/app/node_modules/.bin/probe': '#!/usr/bin/env node\n',
};

/** The project's shell, npx as the Workbench's: `npm`, the host's npm exec. */
function monorepo(npm?: (args: string[]) => void) {
  const { fsSync } = createMemoryFs();
  for (const [path, text] of Object.entries(MONOREPO)) {
    fsSync.mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
    fsSync.writeFileSync(path, new TextEncoder().encode(text));
  }
  return new Shell({
    cwd: '/app',
    fileSystem: fsSync,
    npxContext: localNpxContext,
    ...(npm && {
      npxPackages: async (args) => {
        npm(args);
        return 0;
      },
    }),
    execBin: async (_path, _args, ctx) => {
      ctx.stdout.write(`bin cwd=${ctx.cwd} name=${ctx.env.npm_package_name}\n`);
      return 0;
    },
  });
}

describe('the packages a setting chooses go to npm exec, as `-w` does', () => {
  it.each([
    'npm_config_workspace=b npx probe x',
    'npm_config_workspaces=true npx probe x',
    'cd ws/a && npm_config_workspaces=false npx probe x',
    'cd ws/a && npm_config_include_workspace_root=true npx probe x',
    "printf 'workspace=b\\n' > .npmrc && npx probe x",
  ])('%s', async (line) => {
    const asked: string[][] = [];
    const { stdout, exitCode } = await monorepo((args) => asked.push(args)).run(line);
    expect({ stdout, exitCode, asked }).toEqual({
      stdout: '',
      exitCode: 0,
      asked: [['probe', 'x']],
    });
  });

  it('without npm exec it is refused by the setting', async () => {
    const { stderr, exitCode } = await monorepo().run('npm_config_workspace=b npx probe');
    expect({ exitCode, stderr }).toEqual({
      exitCode: 1,
      stderr: expect.stringContaining('npm.exec.workspace'),
    });
  });

  it.each([
    ['npm_config_workspaces=false npx probe', 'bin cwd=/app name=root\n'],
    ['cd ws/a && npx probe', 'bin cwd=/app/ws/a name=root\n'],
    // npm 11.21.3: a directory without package.json is no member; its prefix is itself.
    ['cd ws/without/sub && npx probe', 'bin cwd=/app/ws/without/sub name=undefined\n'],
  ])('%s runs in rifty', async (line, stdout) => {
    const asked: string[][] = [];
    const result = await monorepo((args) => asked.push(args)).run(line);
    expect({ stdout: result.stdout, asked }).toEqual({ stdout, asked: [] });
  });
});
