import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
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
  // Else git goes on in the background after a commit, while the files are read or removed.
  writeFileSync(join(home, '.gitconfig'), '[maintenance]\n\tauto = false\n[gc]\n\tauto = 0\n');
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
  const compareAdd = async (...args: string[]) => {
    const expected = spawnSync('git', ['add', ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...env, PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1' },
    });
    const { ctx, err } = makeCtx({ cwd: '/r', env });
    expect(await git(['add', ...args], ctx)).toBe(expected.status);
    // git also says how to turn the hint off.
    expect(err()).toBe(expected.stderr.replace(/^hint: Disable this message.*\n/m, ''));
    expect(await facade.listFiles()).toEqual(native('ls-files').trimEnd().split('\n'));
  };
  return { native, run, both, check, write, facade, cwd, compareAdd };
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

it.each(['.', 'src', 'src/a'])('facade add %s stages only the tracked edit', async (path) => {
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

it.each(['.', 'src', 'src/a'])(
  'facade add %s stages a missing child beside an ignored sibling',
  async (path) => {
    const { facade, native, run, cwd } = await pair();
    rmSync(join(cwd, 'src/a'));
    syncMirror().rmSync('/r/src/a', {});
    native('add', '.');
    await facade.add(path);
    expect(await facade.listFiles()).toEqual(native('ls-files').trimEnd().split('\n'));
    expect(await run('status', '--porcelain')).toBe(native('status', '--porcelain'));
  },
);

it('scoped recursive add includes visible siblings and excludes ignored ones', async () => {
  const { facade, native, write, check } = await pair('src/a\nsrc/other\n');
  write('src/visible', 'yes');
  native('add', 'src');
  await facade.add('./src/');
  await check();
});

it.each(['directory', 'pointer'])(
  'shell add -f . keeps nested .git private with a %s',
  async (kind) => {
    const { cwd, write, compareAdd } = await pair();
    if (kind === 'pointer') {
      write('src/.git', 'gitdir: ../missing\n');
    } else {
      mkdirSync(join(cwd, 'src/.git'));
      syncMirror().mkdirSync('/r/src/.git', {});
      write('src/.git/HEAD', 'x');
    }
    for (const path of ['.gitkeep', '.gitignore', 'regular']) write(`src/${path}`, 'x');
    await compareAdd('-f', '.');
  },
);

it('forced facade add keeps a standalone gitdir pointer private', async () => {
  const { cwd, write, facade, native } = await pair();
  renameSync(join(cwd, '.git'), join(cwd, '../meta'));
  syncMirror().renameSync('/r/.git', '/meta');
  write('.git', 'gitdir: ../meta\n');
  native('add', '-f', '.');
  await facade.add('.', { force: true });
  expect(await facade.listFiles()).toEqual(native('ls-files').trimEnd().split('\n'));
});

it('add . leaves the ignored worktree copy out after index removal', async () => {
  const { facade, native, compareAdd } = await pair();
  native('rm', '--cached', 'src/a');
  await facade.remove('src/a');
  await compareAdd('.');
  expect(await facade.diff({ kind: 'head-workdir' })).toMatchObject([
    { filepath: 'src/a', change: 'delete' },
  ]);
});

it('adding an ignored indexed path does not stage the target of a replacement parent link', async () => {
  const { facade, cwd } = await pair('src/\n');
  renameSync(join(cwd, 'src'), join(cwd, 'real'));
  symlinkSync('real', join(cwd, 'src'));
  const disk = syncMirror();
  disk.renameSync('/r/src', '/r/real');
  disk.symlinkSync('real', '/r/src');
  await expect(facade.add('src/a')).rejects.toThrow('beyond a symbolic link');
  expect(await facade.diff({ kind: 'staged' })).toEqual([]);
});

it('forced directory add excludes ignored files that share its name prefix', async () => {
  const { cwd, write, compareAdd } = await pair('src*\n');
  write('src.log', 'other');
  mkdirSync(join(cwd, 'src2'));
  syncMirror().mkdirSync('/r/src2', {});
  write('src2/b', 'other');
  await compareAdd('-f', 'src');
});

it('recursive facade add leaves a missing indexed sibling with a shared prefix alone', async () => {
  const { facade, native, write, both, cwd } = await pair('src/a\nsrc/other\n');
  write('src-old', 'keep indexed');
  await both('add', '-f', 'src-old');
  rmSync(join(cwd, 'src-old'));
  syncMirror().rmSync('/r/src-old', {});
  native('add', 'src');
  await facade.add('src');
  expect(await facade.listFiles()).toEqual(native('ls-files').trimEnd().split('\n'));
});

it.each<[string, readonly (readonly [path: string, content: string])[]]>([
  [
    'rules inside an ignored directory',
    [
      ['.gitignore', 'build/\n'],
      ['build/.gitignore', '!x\n'],
      ['build/x', 'x'],
    ],
  ],
  [
    'a directory brought back',
    [
      ['.gitignore', '*.log/\n'],
      ['lib/.gitignore', '!keep.log/\n'],
      ['lib/keep.log/visible', '1'],
      ['lib/drop.log/hidden', '1'],
    ],
  ],
  [
    'a negated set',
    [
      ['.gitignore', '[!g]*.txt\n'],
      ['gone.txt', '1'],
      ['one.txt', '1'],
    ],
  ],
])('status and add see the files git sees: %s', async (_, files) => {
  const { native, run, both, write, cwd } = await pair('');
  for (const [path, content] of files) {
    const parent = path.split('/').slice(0, -1).join('/');
    mkdirSync(join(cwd, parent), { recursive: true });
    syncMirror().mkdirSync(`/r/${parent}`, { recursive: true });
    write(path, content);
  }
  for (const all of [[], ['-uall']])
    expect(await run('status', '--porcelain', ...all)).toBe(
      native('status', '--porcelain', ...all),
    );
  await both('add', '.');
  expect(await run('status', '--porcelain')).toBe(native('status', '--porcelain'));
});

it('an ignored file out of the index is a staged deletion and nothing else', async () => {
  const { both, write, check } = await pair();
  await both('rm', '--cached', 'src/a');
  await check();
  write('src/a', 'new\n');
  await check();
  await both('add', '.');
  await check();
});

it('add of a directory that is gone stages its deletion', async () => {
  const { native, run, both, cwd } = await pair();
  rmSync(join(cwd, 'src'), { recursive: true });
  syncMirror().rmSync('/r/src', { recursive: true });
  await both('add', 'src');
  expect(await run('status', '--porcelain')).toBe(native('status', '--porcelain'));
});

it.each<[string, rules: string, disk: 'dist' | 'dist/f', ...string[]]>([
  ['a file inside a directory HEAD has as a file', 'dist/\n', 'dist/f', 'add -f dist/f', 'add .'],
  ['the same, everything added', 'dist/\n', 'dist/f', 'add -f dist/f', 'add -A'],
  ['everything added with -f', 'dist\n', 'dist', 'add -Af'],
  ['the same, two options', 'dist\n', 'dist', 'add --force --all'],
])('a switch keeps what add staged: %s', async (_, rules, path, ...adds) => {
  const { cwd, write, both, run, native, compareAdd } = await pair(rules);
  const remove = () => {
    rmSync(join(cwd, 'dist'), { recursive: true, force: true });
    syncMirror().rmSync('/r/dist', { recursive: true, force: true });
  };
  const place = (content: string) => {
    remove();
    if (path === 'dist/f') {
      mkdirSync(join(cwd, 'dist'));
      syncMirror().mkdirSync('/r/dist', {});
    }
    write(path, content);
  };
  await both('add', '-u');
  if (path === 'dist/f') {
    write('dist', 'a file\n');
    await both('add', '-f', 'dist');
  }
  await both('commit', '-m', 'main');
  await both('checkout', '-b', 'other');
  place('theirs\n');
  await both('add', '-f', path);
  await both('commit', '-m', 'other');
  await both('checkout', 'main');
  place('mine\n');
  for (const add of adds) await compareAdd(...add.split(' ').slice(1));
  expect(await run('status', '--porcelain')).toBe(native('status', '--porcelain'));
  const { ctx, err } = makeCtx({ cwd: '/r' });
  expect(await git(['checkout', 'other'], ctx)).toBe(1);
  expect(() => native('checkout', 'other')).toThrow(err());
  expect(new TextDecoder().decode(syncMirror().readFileBytesSync(`/r/${path}`))).toBe('mine\n');
});

it('add with ignored operands stages the others and exits 1', async () => {
  const { native, run, both, write, cwd, facade } = await pair('*.log\n');
  write('a.log', '1');
  write('b.log', '1');
  const add = async (...names: string[]) => {
    const real = spawnSync('git', ['add', ...names], { cwd, encoding: 'utf8' });
    const { ctx, err } = makeCtx({ cwd: '/r' });
    expect(await git(['add', ...names], ctx)).toBe(real.status);
    // git also says how to turn the hint off.
    expect(real.stderr.startsWith(err())).toBe(true);
    expect(await run('status', '--porcelain')).toBe(native('status', '--porcelain'));
    return real.status;
  };
  expect(await add('src/a', 'b.log', 'missing')).toBe(128);
  expect(await add('b.log', 'src/a', 'a.log', 'src/other', 'b.log')).toBe(1);
  expect(await facade.listFiles()).toEqual(['.gitignore', 'src/a', 'src/other']);
  // Out of the index and still in HEAD: status lists its deletion, not the file.
  await both('add', '-f', 'a.log');
  await both('commit', '-m', 'log');
  await both('rm', '--cached', 'a.log');
  expect(await add('src/a', 'a.log')).toBe(1);
  await expect(facade.add('missing.log', { force: true })).rejects.toThrow('missing.log');
});

it('add . has nothing to say where there is nothing to add', async () => {
  installMemoryFs();
  const run = async (...args: string[]) => {
    const { ctx, out, err } = makeCtx({ cwd: '/r' });
    return [await git(args, ctx), out() + err()];
  };
  syncMirror().mkdirSync('/r', {});
  await run('init');
  // git 2.53
  expect(await run('add', '.')).toEqual([0, '']);
});

// Whether an operand is ignored is asked of the rules, not of what the status has under it.
it.each([
  ['a directory in the place of a file taken out', '', 'src/a', ['was']],
  ['the same with an ignored file inside', '*.log\n', 'src/a', ['was'], 'was/i.log'],
  ['a file taken out that is there still', 'keep\n', 'keep', ['keep', 'new']],
  ['an ignored directory taken out', 'keep/\n', 'keep/f', ['new', 'keep']],
  ['a directory taken out, its file ignored', 'f\n', 'keep/f', ['new', 'keep']],
  ['an empty directory', '', 'src/a', ['empty']],
  ['an ignored empty directory', 'empty/\n', 'src/a', ['empty', 'new']],
  ['the repository itself', '', 'src/a', ['.git', 'new']],
])('add beside git: %s', async (_, rules, cached, operands, inside?: string) => {
  const { both, write, cwd, compareAdd } = await pair('src/other\n');
  const mkdir = (name: string) => {
    mkdirSync(join(cwd, name), { recursive: true });
    syncMirror().mkdirSync(`/r/${name}`, { recursive: true });
  };
  if (cached === 'keep/f') mkdir('keep');
  write('was', '1\n');
  if (cached !== 'src/a') write(cached, '1\n');
  await both('add', '-f', 'was', cached);
  await both('commit', '-m', 'more');
  write('.gitignore', rules);
  await both('rm', 'was');
  mkdir('was');
  mkdir('empty');
  if (inside !== undefined) write(inside, '1\n');
  if (cached !== 'src/a') await both('rm', '--cached', cached);
  write('new', '1\n');
  await compareAdd(...operands);
});
