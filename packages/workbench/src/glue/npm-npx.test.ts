import { Shell } from '@riftydev/shell';
import { MemoryVfs } from '@riftydev/vfs';
import { LinkResolvingFsSync, createMemoryFs } from '@riftydev/vfs/internal';
import { describe, expect, it, vi } from 'vitest';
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

it('the first .bin that holds the name is first on PATH, though a parent runs it (npm 11.21.3)', async () => {
  const fsSync = new LinkResolvingFsSync(createMemoryFs().fsSync);
  // Recorded beside npm: `npx --no-install outer`, packages/shell/tests/bash-path-interpreter.test.ts.
  for (const [path, text, mode] of [
    ['/p/w/package.json', '{"name":"w","version":"1.0.0"}', 0o644],
    ['/p/w/node_modules/.bin/outer', '#!/bin/bash\necho ran\n', 0o644],
    ['/p/node_modules/.bin/outer', '#!/bin/bash\nhelper\n', 0o755],
    ['/p/w/node_modules/.bin/helper', '#!/bin/bash\necho helper of w\n', 0o755],
    ['/p/node_modules/.bin/helper', '#!/bin/bash\necho helper of the parent\n', 0o755],
  ] as const) {
    fsSync.mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
    fsSync.writeFileSync(path, new TextEncoder().encode(text), mode);
  }
  const shell = new Shell({
    cwd: '/p/w',
    env: { PATH: '/usr/bin:/bin', HOME: '/home/u' },
    fileSystem: fsSync,
    npxContext: localNpxContext,
    execBin: async () => 0,
  });
  const { exitCode, stdout, stderr } = await shell.run('npx --no-install outer');
  expect({ exitCode, stdout, stderr }).toEqual({
    exitCode: 0,
    stdout: 'helper of w\n',
    stderr: '',
  });
});

const MONOREPO = {
  '/app/package.json': '{"name":"root","version":"1.0.0","workspaces":["ws/*"]}',
  '/app/ws/a/package.json': '{"name":"a","version":"1.0.0"}',
  '/app/ws/a/sub/keep': '',
  '/app/ws/b/package.json': '{"name":"b","version":"1.0.0"}',
  '/app/ws/without/node_modules/keep': '',
  '/app/ws/without/sub/keep': '',
  '/app/node_modules/.bin/probe': '#!/usr/bin/env node\n',
  // Of two programs npm picks none; `b` has one of that name.
  '/app/node_modules/multi/package.json': '{"name":"multi","bin":{"x":"x.js","y":"y.js"}}',
  // `ws/l` is a link to `one/m`.
  '/app/linked/package.json': '{"name":"linked","workspaces":["ws/*","other/**"]}',
  '/app/linked/.npmrc': 'workspace[]=a\nworkspace[]=m\n',
  '/app/linked/ws/a/package.json': '{"name":"a"}',
  '/app/linked/one/m/package.json': '{"name":"m"}',
  // A project without workspaces.
  '/app/single/package.json': '{"name":"single","version":"1.0.0"}',
  '/app/single/node_modules/.bin/probe': '#!/usr/bin/env node\n',
};

/** The project's shell, npx as the Workbench's; `npm`: the host's npm exec, as with the image. */
function monorepo(npm?: (args: string[]) => void) {
  const fsSync = new LinkResolvingFsSync(createMemoryFs().fsSync);
  for (const [path, text] of Object.entries(MONOREPO)) {
    fsSync.mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
    fsSync.writeFileSync(path, new TextEncoder().encode(text));
  }
  fsSync.symlinkSync('../one/m', '/app/linked/ws/l');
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
      ctx.stdout.write(
        `bin cwd=${ctx.cwd} name=${ctx.env.npm_package_name} agent=${ctx.env.npm_config_user_agent}\n`,
      );
      return 0;
    },
  });
}

// npm 11.21.3 starts the program elsewhere, more than once, or not at all.
const CHOSEN = [
  ['npm_config_workspace=b npx probe x', 'workspace'],
  ['npm_config_workspaces=true npx probe x', 'workspaces'],
  ["printf 'workspace=b\\n' > .npmrc && npx probe x", 'workspace'],
  ["printf 'workspaces=true\\n' > .npmrc && npx probe x", 'workspaces'],
  ['cd ws/a && npm_config_workspace=b npx probe x', 'workspace'],
  ['cd ws/a && npm_config_workspaces=false npx probe x', 'workspaces'],
  ['cd ws/a && npm_config_include_workspace_root=true npx probe x', 'include-workspace-root'],
  [
    'cd ws/a && npm_config_workspaces=true npm_config_include_workspace_root=true npx probe x',
    'workspaces',
  ],
  // No workspaces found.
  ['cd single && npm_config_workspaces=true npx probe x', 'workspaces'],
  ['cd single && npm_config_workspace=x npx probe x', 'workspace'],
  ['cd ws/without/sub && npm_config_workspaces=true npx probe x', 'workspaces'],
  // The member's own name, but not it alone.
  ['cd ws/a && npm_config_workspace=a npm_config_workspaces=false npx probe x', 'workspace'],
  [
    'cd ws/a && npm_config_workspace=a npm_config_include_workspace_root=true npx probe x',
    'workspace',
  ],
  ["printf 'workspace[]=a\\nworkspace[]=b\\n' > .npmrc && cd ws/a && npx probe x", 'workspace'],
  // That word names a member below it too.
  [
    'echo \'{"name":"root","workspaces":["ws/**"]}\' > package.json && cd ws/a && mkdir a && echo \'{"name":"in"}\' > a/package.json && npm_config_workspace=a npx probe x',
    'workspace',
  ],
  // Several, one of them the root by `./` or a link beside `**`.
  [
    'echo \'{"name":"root","workspaces":["./","ws/*"]}\' > package.json && printf "workspace[]=a\\nworkspace[]=root\\n" > .npmrc && cd ws/a && npx probe x',
    'workspace',
  ],
  ['cd linked/ws/a && npx probe x', 'workspace'],
  // The directory of both.
  ['cd ws/a && npm_config_workspace=.. npx probe x', 'workspace'],
] as const;

describe('the packages a setting chooses go to npm exec, as `-w` does', () => {
  it.each(CHOSEN)('%s', async (line) => {
    const asked: string[][] = [];
    const { stdout, exitCode } = await monorepo((args) => asked.push(args)).run(line);
    expect({ stdout, exitCode, asked }).toEqual({
      stdout: '',
      exitCode: 0,
      asked: [['probe', 'x']],
    });
  });

  it.each(CHOSEN)('without npm exec, %s is refused by the setting', async (line, setting) => {
    const { stdout, stderr, exitCode } = await monorepo().run(line);
    expect({ stdout, exitCode, stderr }).toEqual({
      stdout: '',
      exitCode: 1,
      stderr: expect.stringContaining(`Not implemented: npm.exec.${setting}`),
    });
  });

  it('before what is wrong with the program here', async () => {
    const asked: string[][] = [];
    const shell = monorepo((args) => asked.push(args));
    expect(await shell.run('npm_config_workspace=b npx multi x')).toMatchObject({ exitCode: 0 });
    expect(asked).toEqual([['multi', 'x']]);
    expect(await shell.run('npx multi x')).toMatchObject({
      exitCode: 1,
      stderr: 'npm error could not determine executable to run\n',
    });
  });

  it.each([
    ['npx probe', false],
    ['npm_config_workspaces=false npx probe', false],
    ['cd ws/a && npx probe', true],
    ['npm_config_workspace=nope npm_config_include_workspace_root=true npx probe', true],
  ])('%s: the user agent says workspaces/%s', async (line, said) => {
    const { stdout } = await monorepo().run(line);
    expect(stdout).toContain(` workspaces/${said}\n`);
  });

  it('reads no directories for a root that names no members', async () => {
    const { vfs } = createMemoryFs();
    await vfs.mkdir('/app/sub/deep', { recursive: true });
    await vfs.writeFile('/app/package.json', '{"name":"root","workspaces":[]}');
    const read = vi.spyOn(vfs, 'readdir');
    const io = { stdout: { write() {} }, stderr: { write() {} } };
    const ctx = { ...io, cwd: '/app', env: { npm_config_workspaces: 'true' } };
    expect(await localNpxContext(vfs, ctx, 'probe', undefined, false)).toBe('workspaces');
    expect(read).not.toHaveBeenCalled();
  });

  it('asks nothing else of the settings for a package with no program to run', async () => {
    const line = "printf 'script-shell=/usr/bin/zsh\\n' > .npmrc && npx multi";
    expect(await monorepo().run(line)).toMatchObject({
      exitCode: 1,
      stderr: 'npm error could not determine executable to run\n',
    });
  });

  // npm 11.21.3 starts it once, where it would without the setting: rifty does, image or not.
  it.each([
    ['npm_config_workspaces=false npx probe', 'bin cwd=/app name=root\n'],
    ['npm_config_include_workspace_root=true npx probe', 'bin cwd=/app name=root\n'],
    [
      'npm_config_workspaces=false npm_config_include_workspace_root=true npx probe',
      'bin cwd=/app name=root\n',
    ],
    [
      "cd single && printf 'workspaces=false\\n' > .npmrc && npx probe",
      'bin cwd=/app/single name=single\n',
    ],
    [
      "cd single && printf 'include-workspace-root=true\\n' > .npmrc && npx probe",
      'bin cwd=/app/single name=single\n',
    ],
    ['cd ws/a && npx probe', 'bin cwd=/app/ws/a name=root\n'],
    ['cd ws/a && npm_config_workspaces=true npx probe', 'bin cwd=/app/ws/a name=root\n'],
    ['cd ws/a && npm_config_workspace=a npx probe', 'bin cwd=/app/ws/a name=root\n'],
    ['cd ws/a && npm_config_workspace=. npx probe', 'bin cwd=/app/ws/a name=root\n'],
    ['cd ws/a && npm_config_workspace=../a/ npx probe', 'bin cwd=/app/ws/a name=root\n'],
    ['cd ws/a && npm_config_workspace=/app/ws/a npx probe', 'bin cwd=/app/ws/a name=root\n'],
    ["printf 'workspace=\\n' > .npmrc && cd ws/a && npx probe", 'bin cwd=/app/ws/a name=root\n'],
    ['cd ws/a && mkdir a && npm_config_workspace=a npx probe', 'bin cwd=/app/ws/a name=root\n'],
    // A word is minimatch's: this one says every other member.
    ['rm -r ws/b && cd ws/a && npm_config_workspace=!x npx probe', 'bin cwd=/app/ws/a name=root\n'],
    [
      'echo \'{"name":"root","workspaces":["ws\\\\*"]}\' > package.json && cd ws/a && npm_config_workspace=a npx probe',
      'bin cwd=/app/ws/a name=root\n',
    ],
    // Named by its directory: `@` begins a scope only at the start of one.
    [
      'mkdir -p ws@1/m && echo "{}" > ws@1/m/package.json && echo \'{"name":"root","workspaces":["ws@1/*"]}\' > package.json && cd ws@1/m && npm_config_workspace=m npx probe',
      'bin cwd=/app/ws@1/m name=root\n',
    ],
    [
      'echo \'{"name":"root","workspaces":["./","ws/*"]}\' > package.json && npm_config_workspace=root npx probe',
      'bin cwd=/app name=root\n',
    ],
    // The root, its own member.
    [
      'echo \'{"name":"root","workspaces":["."]}\' > package.json && npm_config_workspaces=true npx probe',
      'bin cwd=/app name=root\n',
    ],
    // The root, with no member beside it.
    [
      'npm_config_workspace=nope npm_config_include_workspace_root=true npx probe',
      'bin cwd=/app name=root\n',
    ],
    [
      'cd single && npm_config_workspaces=true npm_config_include_workspace_root=true npx probe',
      'bin cwd=/app/single name=single\n',
    ],
    [
      "printf 'workspace=a\\n' > .npmrc && cd ws/a/sub && npx probe",
      'bin cwd=/app/ws/a name=root\n',
    ],
    [
      'cd ws/a && npm_config_workspace=a npm_config_workspaces=true npx probe',
      'bin cwd=/app/ws/a name=root\n',
    ],
    [
      'cd ws/a && npm_config_include_workspace_root=false npx probe',
      'bin cwd=/app/ws/a name=root\n',
    ],
    // npm 11.21.3: a directory without package.json is no member; its prefix is itself.
    ['cd ws/without/sub && npx probe', 'bin cwd=/app/ws/without/sub name=undefined\n'],
    [
      'cd ws/without/sub && npm_config_workspaces=false npx probe',
      'bin cwd=/app/ws/without/sub name=undefined\n',
    ],
  ])('%s runs in rifty', async (line, stdout) => {
    for (const image of [true, false]) {
      const asked: string[][] = [];
      const shell = monorepo(image ? (args) => asked.push(args) : undefined);
      const result = await shell.run(line);
      const { stdout: said } = result;
      expect(
        { stdout: said.replace(/ agent=.*/, ''), exitCode: result.exitCode, asked },
        String(image),
      ).toEqual({
        stdout,
        exitCode: 0,
        asked: [],
      });
    }
  });
});
