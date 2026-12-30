import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it, onTestFinished } from 'vitest';
import { Shell } from '../src/index.ts';
import { gitHttpBackendAvailable, startGitServer } from './_git-http-server.ts';
import { quote } from './_host-git.ts';

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'git-settings-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const fs = new MemoryFsSync();
  const path = (file: string) => join(root, file);
  const env: Record<string, string> = {
    HOME: path('home'),
    XDG_CONFIG_HOME: path('xdg'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: root,
    LC_ALL: 'C',
  };
  for (const dir of ['home', 'xdg/git', 'a', 'b']) {
    mkdirSync(path(dir), { recursive: true });
    fs.mkdirSync(path(dir), { recursive: true });
  }
  const write = (name: string, text: string) => {
    writeFileSync(path(name), text);
    fs.writeFileSync(path(name), Buffer.from(text));
  };
  const run = async (args: string[], sub = 'a') => {
    const cwd = path(sub);
    const result = spawnSync('git', args, {
      cwd,
      env: { ...env, PATH: process.env.PATH },
      encoding: 'utf8',
    });
    const actual = await new Shell({ cwd, env, fileSystem: fs }).run(
      `git ${args.map(quote).join(' ')}`,
    );
    expect([actual.exitCode, actual.stdout, actual.stderr], args.join(' ')).toEqual([
      result.status,
      result.stdout,
      result.stderr,
    ]);
    return actual.stdout;
  };
  const same = (name: string) =>
    expect(Buffer.from(fs.readFileBytesSync(path(name)))).toEqual(readFileSync(path(name)));
  return { run, env, fs, write, path, same };
}

it('the global file supplies init and both identities in two repositories', async () => {
  const { run, write, same } = setup();
  await run(['config', '--global', '--list']);
  await run(['config', '--global', 'user.name']);
  await run(['config', '--global', 'init.defaultBranch', 'trunk']);
  await run(['config', '--global', 'user.name', 'Global']);
  await run(['config', '--global', 'user.email', 'global@example.invalid']);
  same('home/.gitconfig');
  for (const dir of ['a', 'b']) {
    await run(['init', '-q'], dir);
    same(`${dir}/.git/HEAD`);
    if (dir === 'a') await run(['config', 'user.name', 'Local'], dir);
    write(`${dir}/file`, 'change');
    await run(['add', 'file'], dir);
    await run(['commit', '-qm', 'one'], dir);
    await run(['log', '-1', '--format=%an/%ae/%cn/%ce'], dir);
    await run(['config', '--local', 'user.email'], dir);
    await run(['config', '--global', 'user.name'], dir);
    await run(
      ['-c', 'user.name=Cmd', 'config', '--show-origin', '--null', '--get-all', 'user.name'],
      dir,
    );
  }
});

it('XDG is read first and is the global write target only when it alone exists', async () => {
  const { run, env, write, same, path } = setup();
  write('xdg/git/config', '[user]\n\tname = Xdg\n\temail = x@example.invalid\n# keep\n');
  await run(['config', '--global', '--show-origin', 'user.name']);
  await run(['config', '--global', '--add', 'user.name', 'Added']);
  same('xdg/git/config');
  write('home/.gitconfig', '[user]\n\tname = Home\n');
  await run(['config', '--global', 'user.email']);
  await run(['config', '--global', '--list', '--show-origin']);
  await run(['config', '--list', '--null', '--show-origin']);
  await run(['config', '--global', 'user.name', 'New']);
  same('home/.gitconfig');
  same('xdg/git/config');
  env.GIT_CONFIG_GLOBAL = path('override');
  await run(['config', '--global', 'user.name', 'Elsewhere']);
  await run(['config', '--show-origin', 'user.name']);
  same('override');
  Reflect.deleteProperty(env, 'GIT_CONFIG_GLOBAL');
  Reflect.deleteProperty(env, 'HOME');
  await run(['config', '--global', 'user.name']);
  await run(['config', '--show-origin', 'user.name']);
});

it('global core.hooksPath reaches a real commit hook, command scope wins in the child', async () => {
  const { run, write, fs, path } = setup();
  await run(['config', '--global', 'core.hooksPath', 'hooks']);
  await run(['config', '--global', 'user.name', 'User']);
  await run(['config', '--global', 'user.email', 'user@example.invalid']);
  await run(['init', '-q', '-b', 'main']);
  mkdirSync(path('a/hooks'));
  fs.mkdirSync(path('a/hooks'), {});
  write(
    'a/hooks/pre-commit',
    '#!/bin/sh\ngit config --global user.name >&2\ngit config user.name >&2\n',
  );
  const { chmodSync } = await import('node:fs');
  chmodSync(path('a/hooks/pre-commit'), 0o755);
  fs.chmodSync(path('a/hooks/pre-commit'), 0o755);
  await run(['-c', 'user.name=Command', 'commit', '--allow-empty', '-qm', 'test']);
  await run(['log', '-1', '--format=%an/%ae']);
});

it('a global rule reaches ignore matching and isomorphic-git, without moving into local config', async () => {
  const { run, write, same } = setup();
  await run(['init', '-q', '-b', 'main']);
  write('a/.git/config', '[core]\n\tbare = false\n');
  write('home/.gitconfig', '[core]\n\tignoreCase = true\n\tautocrlf = true\n');
  write('a/.gitignore', 'foo\n');
  write('a/FOO', 'ignored\n');
  write('a/file', 'x\r\n');
  await run(['status', '--porcelain']);
  await run(['add', 'file']);
  await run(['show', ':file']);
  same('a/.git/config');
});

it('a malformed global file stops even a local write [fault: torn-state]', async () => {
  const { run, write, same } = setup();
  await run(['init', '-q', '-b', 'main']);
  write('a/.git/config', '[core]\n\tbare = false\n');
  write('xdg/git/config', '[broken\n');
  await run(['config', '--local', 'user.name', 'unsafe']);
  same('a/.git/config');
});

it('two repositories serialize --global --add by the file [fault: concurrent-same-key]', async () => {
  const { env, fs, path } = setup();
  const shell = (dir: string) => new Shell({ cwd: path(dir), fileSystem: fs, env });
  const results = await Promise.all(
    ['a', 'b'].map(async (dir) => {
      const sh = shell(dir);
      await sh.run('git init -q');
      return sh.run(`git config --global --add user.name ${dir}`);
    }),
  );
  expect(results.map((r) => r.exitCode)).toEqual([0, 0]);
  const read = await shell('a').run('git config --global --get-all user.name');
  expect(read.stdout.trim().split('\n').sort()).toEqual(['a', 'b']);
});

it('a bad XDG file prevents overwriting the other global file outside any repository', async () => {
  const { run, write, same } = setup();
  write('xdg/git/config', '[broken\n');
  write('home/.gitconfig', '[user]\n name = Kept\n');
  await run(['config', '--global', 'user.name', 'unsafe']);
  same('home/.gitconfig');
});

it('a section cannot continue across files into a commit identity', async () => {
  const { run, write, path, env, fs } = setup();
  await run(['init', '-q', '-b', 'main']);
  write('home/.gitconfig', '[user]\n name = Global\n email = global@example.invalid');
  write('a/.git/config', 'name = Unrelated\n');
  const author = (await run(['config', 'user.name'])).trim();
  // Git also warns about the orphan key (backlog shell/git-config-other-forms).
  const shell = new Shell({ cwd: path('a'), env, fileSystem: fs });
  const result = await shell.run('git commit --allow-empty -qm one && git log -1 --format=%an/%ae');
  expect([result.exitCode, result.stdout], result.stderr).toEqual([
    0,
    `${author}/global@example.invalid\n`,
  ]);
});

it('an empty override cannot send a write to HOME', async () => {
  const { run, write, env, same } = setup();
  write('home/.gitconfig', '[user]\n name = Kept\n');
  env.GIT_CONFIG_GLOBAL = '';
  await run(['config', '--global', 'user.name']);
  await run(['config', '--global', '--list']);
  await run(['config', '--global', 'user.name', 'unsafe']);
  same('home/.gitconfig');
});

it('global write guard sees the physical file and blocks a changed target [fault: concurrent-same-key]', async () => {
  const { env, fs, path, write } = setup();
  write('first', '[user]\n name = Kept\n');
  write('second', '[user]\n name = AlsoKept\n');
  fs.symlinkSync(path('first'), path('home/.gitconfig'));
  const shell = new Shell({
    cwd: path('a'),
    env,
    fileSystem: fs,
    mutationGuard: async (intents, apply) => {
      expect(intents).toEqual([{ kind: 'write', path: path('first') }]);
      fs.rmSync(path('home/.gitconfig'), {});
      fs.symlinkSync(path('second'), path('home/.gitconfig'));
      return apply();
    },
  });
  const result = await shell.run('git config --global user.name unsafe');
  expect(result.exitCode).toBe(128);
  for (const file of ['first', 'second'])
    expect(Buffer.from(fs.readFileBytesSync(path(file))).toString()).not.toContain('unsafe');
});

it('bad local stops global reads and writes, bad global stops status and log', async () => {
  const { run, write, same } = setup();
  await run(['init', '-q', '-b', 'main']);
  write('home/.gitconfig', '[user]\n name = Global\n');
  write('a/.git/config', '[bad\n');
  await run(['config', '--global', 'user.name']);
  await run(['config', '--global', 'user.name', 'New']);
  same('home/.gitconfig');
  write('a/.git/config', '[core]\n bare = false\n');
  write('home/.gitconfig', '[user]\n name = Global\n[bad\n');
  await run(['status']);
  await run(['log', '-1']);
});

it('unsigned commits are refused before touching the ref, files or index. Fast-forwards still work', async () => {
  const { fs, path, env } = setup();
  const sh = new Shell({ cwd: path('a'), env, fileSystem: fs });
  const run = async (line: string) => {
    const result = await sh.run(line);
    expect(result.exitCode, `${line} ${result.stderr}`).toBe(0);
    return result.stdout;
  };
  await run(
    'git init -q -b main && git config --global user.name Jo && git config --global user.email j@example.invalid',
  );
  await run('echo base >file && git add file && git commit -qm base && git checkout -b topic');
  await run('echo next >file && git add file && git commit -qm next && git checkout main');
  await run('git config --global commit.gpgsign true');
  for (const verb of [
    'commit --allow-empty -m unsigned',
    'commit --amend -m unsigned',
    'merge --no-ff topic',
    'cherry-pick topic',
    'revert HEAD',
  ]) {
    const before = await run('git rev-parse HEAD && cat file && git show :file');
    const result = await sh.run(`git ${verb}`);
    expect(result.exitCode, verb).toBe(128);
    expect(result.stderr, verb).toContain('Not implemented: git.commit.gpgSign');
    expect(await run('git rev-parse HEAD && cat file && git show :file')).toBe(before);
  }
  await run('git merge --ff-only topic');
  await run('git revert --no-gpg-sign HEAD');
  await run('git cherry-pick --no-gpg-sign topic');
  await run('git commit --no-gpg-sign --amend -qm allowed');
  await run('git config commit.gpgsign false && git commit -qm local --allow-empty');
  await run('git config --global tag.gpgsign true');
  expect((await sh.run('git tag v1')).stderr).toContain('git.tag.gpgSign');
  await run('git tag --no-sign v1');
});

it('the SDK login home can be absent until a global write', async () => {
  const { env, fs, path } = setup();
  fs.rmSync(path('home'), { recursive: true });
  const sh = new Shell({ cwd: path('a'), env, fileSystem: fs });
  expect((await sh.run('git config user.name')).exitCode).toBe(1);
  expect(fs.statSyncOrNull(path('home'))).toBeNull();
  const write = await sh.run('git config --global user.name Jo');
  expect(write.exitCode, write.stderr).toBe(0);
  expect((await sh.run('git config user.name')).stdout).toBe('Jo\n');
});

it('a user file may add to a remote without taking its name', async () => {
  const { run, write, same } = setup();
  write('home/.gitconfig', '[remote "origin"]\n\tprune = true\n');
  await run(['init', '-q', '-b', 'main']);
  write('a/.git/config', '[core]\n\tbare = false\n');
  await run(['remote', 'remove', 'origin']);
  await run(['remote', 'add', 'origin', 'https://h.example/r']);
  same('a/.git/config');
  await run(['remote', 'add', 'origin', 'https://h.example/other']);
  same('a/.git/config');
});

it.skipIf(!gitHttpBackendAvailable())(
  'clone writes its address though a user file has the same one',
  async () => {
    const { fs, path, env } = setup();
    const git = (...args: string[]) =>
      expect(
        spawnSync('git', args, { cwd: path('b'), env: { ...env, PATH: process.env.PATH } }).status,
      ).toBe(0);
    git('init', '-q', '-b', 'main');
    git('-c', 'user.name=J', '-c', 'user.email=j@e', 'commit', '-qm', 'one', '--allow-empty');
    const { server, port } = await startGitServer(path('.'));
    onTestFinished(() => void server.close());
    const url = `http://localhost:${port}/b/.git`;
    const sh = new Shell({ cwd: path('a'), env, fileSystem: fs });
    const line = `git config --global remote.origin.url ${url} && git config --global remote.origin.prune true && git clone -q ${url} c && cd c && git config --local remote.origin.url`;
    const result = await sh.run(line);
    expect([result.exitCode, result.stdout], result.stderr).toEqual([0, `${url}\n`]);
    expect((await sh.run('git config --local remote.origin.prune')).exitCode).toBe(1);
  },
);
