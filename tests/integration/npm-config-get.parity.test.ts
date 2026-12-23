import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Shell } from '@riftydev/shell';
import { resetSyncMirror, syncMirror } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { createNpmScriptShellCommand } from '../../packages/workbench/src/glue/npm-shell-command.ts';
import { SyncMirrorVfs } from '../../packages/workbench/src/glue/sync-mirror-vfs.ts';

interface Row {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly files?: Readonly<Record<string, string>>;
}

const PROJECT = { 'app/package.json': '{"name":"app"}' };
const WORKSPACES = {
  'app/package.json': '{"name":"root","private":true,"workspaces":["a"]}',
  'app/.npmrc': 'registry=https://root.example/',
  'app/a/package.json': '{"name":"a","version":"1.0.0"}',
  'app/a/.npmrc': 'registry=https://a.example/',
};
const npmrc = (text: string) => ({ ...PROJECT, 'app/.npmrc': text });

async function both(args: string, { cwd = 'app', env = {}, files = PROJECT }: Row) {
  const root = mkdtempSync(join(tmpdir(), 'rifty-npm-config-'));
  try {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    mkdirSync(join(root, cwd), { recursive: true });
    const native = spawnSync('npm', args.split(' '), {
      cwd: join(root, cwd),
      env: { PATH: process.env.PATH, HOME: join(root, 'home'), ...env },
      encoding: 'utf8',
    });

    resetSyncMirror();
    const fileSystem = syncMirror();
    const vfs = new SyncMirrorVfs();
    for (const [path, text] of Object.entries({ [`${cwd}/.keep`]: '', ...files })) {
      await vfs.mkdir(dirname(`/${path}`), { recursive: true });
      await vfs.writeFile(`/${path}`, text);
    }
    const shell = new Shell({ cwd: `/${cwd}`, env: { HOME: '/home', ...env }, fileSystem });
    shell.registerCommand('npm', createNpmScriptShellCommand({ vfs }));
    const rifty = await shell.run(`npm ${args}`, { onChunk: () => {} });
    return {
      npm: { stdout: native.stdout, exitCode: native.status },
      rifty: { stdout: rifty.stdout, exitCode: rifty.exitCode },
      stderr: { npm: native.stderr, rifty: rifty.stderr },
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const ALL =
  'registry https-proxy ignore-scripts min-release-age preid save-exact tag-version-prefix';

describe('npm config get, beside the npm on PATH', () => {
  it.each<[string, string, Row]>([
    ['defaults', `config get ${ALL}`, {}],
    ['one key', 'config get registry', {}],
    ['short forms', 'get registry', {}],
    ['c', 'c get registry', {}],
    ['np', 'config get tag-version-prefix --workspaces=false', {}],
    ['storybook', 'config get registry --workspaces=false --include-workspace-root', {}],
    ['a scope without a registry', 'config get @s:registry', {}],
    [
      'the project file, from a subdirectory',
      'config get registry @s:registry preid',
      {
        cwd: 'app/src',
        files: npmrc(
          'registry=https://r.example/npm\n@s:registry = "https://s.example/"\npreid=a ; b\npreid=rc\\;1 # c\n',
        ),
      },
    ],
    [
      'the project file over the user file',
      'config get registry preid save-exact',
      {
        files: {
          ...npmrc('registry=https://p.example/\nsave-exact='),
          'home/.npmrc': 'registry=https://u.example/\npreid=user',
        },
      },
    ],
    [
      'the environment over the files, an empty one skipped',
      'config get registry save-exact https-proxy preid @s:registry',
      {
        env: {
          NPM_CONFIG_REGISTRY: 'https://e.example',
          npm_config_save_exact: 'true',
          npm_config_https_proxy: 'http://p:1',
          npm_config_preid: '',
          'npm_config_@s:registry': 'https://q.example',
        },
        files: npmrc('registry=https://r.example/\npreid=rc'),
      },
    ],
    [
      'values as written',
      'config get @s:registry https-proxy min-release-age ignore-scripts',
      { files: npmrc('@s:registry\nhttps-proxy=null\nmin-release-age=07\nignore-scripts=yes') },
    ],
    [
      'variables',
      'config get preid tag-version-prefix @s:registry',
      {
        env: { Q: '1' },
        files: npmrc('preid=${Q}-${NONE}\ntag-version-prefix=${NONE?}x\n@s:registry=\\\\${Q}'),
      },
    ],
    [
      'quotes and sections',
      'config get preid tag-version-prefix',
      { files: npmrc('preid = \'"a"\'\ntag-version-prefix=""\n[s]\npreid=z') },
    ],
    ['a secret', 'config get https-proxy', { files: npmrc('https-proxy=http://u:p@h:1') }],
    ['a workspace root', 'config get registry', { files: WORKSPACES }],
    [
      'a workspace with --no-workspaces',
      'config get registry --no-workspaces',
      { cwd: 'app/a', files: WORKSPACES },
    ],
  ])('%s', async (_, args, row) => {
    const { npm, rifty } = await both(args, row);
    expect(rifty).toEqual(npm);
  });

  it('says why a secret is not printed, as npm', async () => {
    const { stderr } = await both('config get registry', {
      files: npmrc('registry=https://u:p@h/'),
    });
    const line = 'The registry option is protected, and cannot be retrieved in this way';
    expect(stderr.npm).toContain(line);
    expect(stderr.rifty).toContain(line);
  });

  it('refuses in a workspace without --no-workspaces, as npm', async () => {
    const { npm, rifty, stderr } = await both('config get registry', {
      cwd: 'app/a',
      files: WORKSPACES,
    });
    expect(rifty).toEqual(npm);
    expect(rifty.exitCode).toBe(1);
    expect(stderr.npm).toContain('ENOWORKSPACES');
    expect(stderr.rifty).toContain('npm.workspaces');
  });

  it.each([
    ['config', 'npm.config.help'],
    ['config list', 'npm.config.list'],
    ['config get', 'npm.config.list'],
    ['config set registry=x', 'npm.config.set'],
    ['config get prefix', 'npm.config.get.key'],
    ['config get registry -g', 'npm.config.get.flag'],
  ])('npm %s refuses by name', async (args, name) => {
    resetSyncMirror();
    const vfs = new SyncMirrorVfs();
    const shell = new Shell({ cwd: '/' });
    shell.registerCommand('npm', createNpmScriptShellCommand({ vfs }));
    const result = await shell.run(`npm ${args}`, { onChunk: () => {} });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(name);
  });
});
