import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeGit, vfsToGitFs } from '@riftydev/git';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs, resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it, onTestFinished } from 'vitest';
import { git } from '../src/commands/git.ts';
import { makeCtx } from './_ctx.ts';

afterEach(() => resetSyncMirror());

async function pair(rules = 'src\n') {
  installMemoryFs();
  const disk = syncMirror();
  const facade = makeGit({ fs: vfsToGitFs(disk), dir: '/r' });
  const home = mkdtempSync(join(tmpdir(), 'rifty-tracked-'));
  onTestFinished(() => rmSync(home, { recursive: true }));
  const cwd = join(home, 'r');
  mkdirSync(join(cwd, 'src'), { recursive: true });
  disk.mkdirSync('/r/src', { recursive: true });
  const env = {
    GIT_AUTHOR_NAME: 'T',
    GIT_AUTHOR_EMAIL: 't@example.com',
    GIT_COMMITTER_NAME: 'T',
    GIT_COMMITTER_EMAIL: 't@example.com',
  };
  const native = (...args: string[]) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: 'pipe',
      env: { ...env, PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1' },
    });
  const run = async (...args: string[]) => {
    const { ctx, out, err } = makeCtx({ cwd: '/r', env });
    const code = await git(args, ctx);
    expect(code, `${args.join(' ')} ${err()}${out()}`).toBe(0);
    return out();
  };
  const both = async (...args: string[]) => {
    native(...args);
    await run(...args);
  };
  const write = (name: string, content: string) => {
    writeFileSync(join(cwd, name), content);
    disk.writeFileSync(`/r/${name}`, new TextEncoder().encode(content));
  };
  const check = async () => {
    expect(await run('status', '--porcelain')).toBe(native('status', '--porcelain'));
    expect(await facade.listFiles()).toEqual(native('ls-files').trimEnd().split('\n'));
    for (const name of ['src/a', 'src/other']) {
      expect(new TextDecoder().decode(disk.readFileBytesSync(`/r/${name}`))).toBe(
        readFileSync(join(cwd, name), 'utf8'),
      );
    }
  };
  native('init', '-q', '-b', 'main');
  await run('init');
  write('src/a', 'first\none\nlast\n');
  write('.gitignore', rules);
  await both('add', '-f', 'src/a', '.gitignore');
  await both('commit', '-m', 'base');
  write('src/a', 'first\ntwo\nlast\n');
  write('src/other', 'untracked\n');
  return { native, run, both, check, write, facade, cwd };
}

it('status keeps a tracked edit under an ignored directory', async () => {
  await (await pair()).check();
});

it.each(['diff', 'diff --stat', 'diff HEAD', 'diff --name-only'])(
  '%s includes the tracked edit alone',
  async (command) => {
    const { native, run } = await pair();
    const args = command.split(' ');
    // The shell patch renderer omits Git's object-id header.
    expect(await run(...args)).toBe(native(...args).replace(/^index .*\n/m, ''));
  },
);

it.each(['add .', 'add -A', 'add -u', 'add src/a', 'commit -a -m edit'])(
  '%s updates only tracked paths in an ignored directory',
  async (command) => {
    const { both, check } = await pair(command === 'add src/a' ? 'src/a\nsrc/other\n' : 'src\n');
    await both(...command.split(' '));
    await check();
  },
);

it('checkout from HEAD replaces the staged and worktree copies', async () => {
  const { both, check, write } = await pair();
  await both('add', '-f', 'src/a');
  write('src/a', 'third\n');
  await both('checkout', 'HEAD', '--', 'src/a');
  await check();
});

it('stash push and pop round-trip the tracked edit only', async () => {
  const { both, check } = await pair();
  await both('stash', 'push', '-m', 'edit');
  await check();
  await both('stash', 'pop');
  await check();
});

it.each(['.', 'src'])('recursive facade add %s stages only the tracked edit', async (path) => {
  const { facade, native, check } = await pair();
  native('add', '.');
  await facade.add(path);
  await check();
});

it.each(['add -u', 'commit -a -m edit'])(
  '%s includes edits to a force-added file before its first commit',
  async (command) => {
    const { both, check, write } = await pair();
    await both('add', '-f', 'src/other');
    write('src/other', 'updated\n');
    await both(...command.split(' '));
    await check();
  },
);

it('stash keeps a tracked data file named info/exclude', async () => {
  const { both, check, write, cwd } = await pair();
  mkdirSync(join(cwd, 'info'));
  syncMirror().mkdirSync('/r/info', {});
  write('info/exclude', 'data\n');
  await both('add', 'info/exclude');
  await both('commit', '-m', 'data');
  write('info/exclude', 'new data\n');
  await both('stash', 'push', '-m', 'data');
  await check();
  await both('stash', 'pop');
  await check();
});

it.each(['add .', 'add -A', 'add -u', 'commit -a -m edit'])(
  '%s removes a missing force-added path from the index',
  async (command) => {
    const { both, facade, write, cwd, native, run } = await pair();
    write('src/missing', 'new\n');
    await both('add', '-f', 'src/missing');
    rmSync(join(cwd, 'src/missing'));
    syncMirror().rmSync('/r/src/missing', {});
    await both(...command.split(' '));
    expect(await run('status', '--porcelain')).toBe(native('status', '--porcelain'));
    expect(await facade.listFiles()).toEqual(native('ls-files').trimEnd().split('\n'));
  },
);
