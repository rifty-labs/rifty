import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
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
    expect(err()).toBe(expected.stderr);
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

it.each(['src', 'src/a', './src/a'])(
  'add %s stages the edit and warns about the ignored parent',
  async (path) => {
    const { compareAdd, check } = await pair('src/\n');
    await compareAdd(path);
    await check();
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

it('direct add refuses to follow a replaced parent link', async () => {
  const { facade, cwd, compareAdd } = await pair();
  renameSync(join(cwd, 'src'), join(cwd, 'real'));
  symlinkSync('real', join(cwd, 'src'));
  const disk = syncMirror();
  disk.renameSync('/r/src', '/r/real');
  disk.symlinkSync('real', '/r/src');
  await expect(facade.add('src/a')).rejects.toThrow('beyond a symbolic link');
  await compareAdd('src/a');
  expect(await facade.diff({ kind: 'staged' })).toEqual([]);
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

it.each(['src/sub', 'src/sub/a'])('add %s warns at a nested directory rule', async (spec) => {
  const { cwd, both, write, compareAdd, check } = await pair('src/other\n');
  mkdirSync(join(cwd, 'src/sub'));
  syncMirror().mkdirSync('/r/src/sub', {});
  write('src/.gitignore', 'sub/\n');
  write('src/sub/a', 'old');
  await both('add', '-f', 'src/sub/a');
  write('src/sub/a', 'edited');
  await compareAdd(spec);
  await check();
});

it.each(['.', 'src', 'src/a'])('add -f %s src/a handles overlapping deletions', async (spec) => {
  const { cwd, compareAdd } = await pair();
  rmSync(join(cwd, 'src/a'));
  syncMirror().rmSync('/r/src/a', {});
  await compareAdd('-f', spec, 'src/a');
});

it('add -f skips an explicit metadata operand', async () => {
  const { compareAdd, check } = await pair();
  await compareAdd('-f', 'src/a', '.git');
  await check();
});

it('add diagnoses an ignored file left after index removal', async () => {
  const { native, facade, compareAdd } = await pair('src/a\n');
  native('rm', '--cached', 'src/a');
  await facade.remove('src/a');
  await compareAdd('src/a');
});

it('add warns about the ignored file replacing a tracked directory', async () => {
  const { cwd, write, compareAdd } = await pair();
  renameSync(join(cwd, 'src'), join(cwd, 'old'));
  syncMirror().renameSync('/r/src', '/r/old');
  write('src', 'replacement');
  await compareAdd('src');
});

it('add of an empty visible directory is silent', async () => {
  const { cwd, compareAdd } = await pair();
  mkdirSync(join(cwd, 'empty'));
  syncMirror().mkdirSync('/r/empty', {});
  await compareAdd('empty');
});

it('an unmatched metadata operand leaves the entire index untouched', async () => {
  const { compareAdd, check } = await pair();
  await compareAdd('-f', 'src/a', '.git/typo');
  await check();
});

it('add of a missing child stages deletion silently when an ignored file replaces its parent', async () => {
  const { cwd, write, compareAdd } = await pair();
  renameSync(join(cwd, 'src'), join(cwd, 'old'));
  syncMirror().renameSync('/r/src', '/r/old');
  write('src', 'replacement');
  await compareAdd('src/a');
});

it('add of a tracked file replaced by an ignored directory stages deletion silently', async () => {
  const { cwd, compareAdd } = await pair('src/a/\n');
  rmSync(join(cwd, 'src/a'));
  syncMirror().rmSync('/r/src/a', {});
  mkdirSync(join(cwd, 'src/a'));
  syncMirror().mkdirSync('/r/src/a', {});
  await compareAdd('src/a');
});

it('lists ignored operands in Git order', async () => {
  const { write, compareAdd } = await pair('*.ign\n');
  write('a.ign', 'a');
  write('b.ign', 'b');
  await compareAdd('b.ign', 'a.ign');
});

it.each(['executable', 'symlink', 'new executable', 'clean executable'])(
  'add -A records the %s mode even with identical indexed bytes',
  async (kind) => {
    const { cwd, write, both, facade, native } = await pair();
    const path = kind === 'new executable' ? 'src/other' : 'src/a';
    const file = join(cwd, path);
    const disk = syncMirror();
    if (kind === 'clean executable') write(path, 'first\none\nlast\n');
    else {
      write(path, 'target');
      await both('add', '-f', path);
    }
    if (kind === 'symlink') {
      rmSync(file);
      disk.rmSync(`/r/${path}`, {});
      symlinkSync('target', file);
      disk.symlinkSync('target', `/r/${path}`);
    } else {
      chmodSync(file, 0o755);
      disk.chmodSync(`/r/${path}`, 0o755);
    }
    await both('add', '-A');
    // The tree hash includes each staged path, mode and blob ID.
    await facade.commit({
      message: 'inspect index',
      author: { name: 'T', email: 't@example.com', timestamp: 1600000000, timezoneOffset: 0 },
    });
    expect((await facade.log({ depth: 1 }))[0]?.tree).toBe(native('write-tree').trim());
  },
);

it('descending for a tracked edit never admits a negated sibling of an excluded directory', async () => {
  const { write, compareAdd, facade } = await pair('src/\n');
  write('src/.gitignore', '!other\n');
  await compareAdd('.');
  expect(await facade.diff()).toEqual([]);
});

it.each([['src/a', 'src/other/'], ['-u', 'src/a/'], ['src/a/.']])(
  'add validates directory-only operands before staging (%s %s)',
  async (...args) => {
    const { compareAdd, check } = await pair('src/\n');
    await compareAdd(...args);
    await check();
  },
);

it.each(['-u', '-uf'])(
  '%s skips existing untracked operands and rejects missing ones',
  async (flag) => {
    const { compareAdd, check, write, facade } = await pair('src/\n*.log\n');
    write('ignored.log', 'ignored');
    write('plain', 'untracked');
    await compareAdd(flag, 'ignored.log');
    await compareAdd(flag, 'plain');
    await compareAdd(flag, 'src/a', 'missing.log');
    expect(await facade.diff({ kind: 'staged' })).toEqual([]);
    await compareAdd(flag, 'src/a', 'src/other', 'ignored.log', 'plain');
    await check();
  },
);

it('force-adding a child removes its conflicting indexed ancestor', async () => {
  const { compareAdd, write, cwd, facade, native } = await pair();
  rmSync(join(cwd, 'src/a'));
  syncMirror().rmSync('/r/src/a', {});
  mkdirSync(join(cwd, 'src/a'));
  syncMirror().mkdirSync('/r/src/a', {});
  write('src/a/b', 'new child');
  await compareAdd('-f', 'src/a/b');
  expect((await facade.diff({ kind: 'staged' })).map((e) => e.filepath)).toEqual(
    native('diff', '--cached', '--name-only').trim().split('\n'),
  );
});

it.each(['-am', '-m'])(
  'commit %s records an executable-only change under an ignored directory',
  async (flag) => {
    const { cwd, write, both, native, facade } = await pair();
    write('src/a', 'first\none\nlast\n');
    chmodSync(join(cwd, 'src/a'), 0o755);
    syncMirror().chmodSync('/r/src/a', 0o755);
    if (flag === '-m') await both('add', '-A');
    await both('commit', flag, 'executable');
    expect((await facade.log({ depth: 1 }))[0]?.tree).toBe(native('write-tree').trim());
  },
);

it('add -f src/ stages deleted descendants without adding a replacement file', async () => {
  const { cwd, write, compareAdd } = await pair();
  renameSync(join(cwd, 'src'), join(cwd, 'old'));
  syncMirror().renameSync('/r/src', '/r/old');
  write('src', 'replacement');
  await compareAdd('-f', 'src/');
});

it('add of an empty replacement directory with a slash leaves the indexed file alone', async () => {
  const { cwd, compareAdd } = await pair('');
  rmSync(join(cwd, 'src/a'));
  syncMirror().rmSync('/r/src/a', {});
  mkdirSync(join(cwd, 'src/a'));
  syncMirror().mkdirSync('/r/src/a', {});
  await compareAdd('src/a/');
});

it('a trailing slash on a symlink cannot stage the link or its target', async () => {
  const { cwd, compareAdd, facade } = await pair();
  symlinkSync('src', join(cwd, 'link'));
  syncMirror().symlinkSync('src', '/r/link');
  await compareAdd('link/');
  await expect(facade.add('link/')).rejects.toThrow('beyond a symbolic link');
  expect(await facade.diff({ kind: 'staged' })).toEqual([]);
});

it.each(['file', 'directory'])(
  'checkout from a tree replaces a conflicting indexed %s only',
  async (shape) => {
    const { cwd, both, native, facade, write } = await pair('src/\n');
    const disk = syncMirror();
    const moveAside = (name: string) => {
      renameSync(join(cwd, 'src/a'), join(cwd, name));
      disk.renameSync('/r/src/a', `/r/${name}`);
    };
    moveAside('old');
    mkdirSync(join(cwd, 'src/a'));
    disk.mkdirSync('/r/src/a', {});
    write('src/a/b', 'child');
    await both('add', '-f', 'src/a/b');
    moveAside('nested');
    if (shape === 'file') {
      await both('commit', '-m', 'nested');
      write('src/a', 'replacement');
      await both('add', '-f', 'src/a');
      moveAside('replacement');
    }
    await both('checkout', 'HEAD', '--', 'src/a');
    expect(await facade.listFiles()).toEqual(native('ls-files').trimEnd().split('\n'));
    expect(await facade.diff({ kind: 'staged' })).toEqual([]);
  },
);

it.each(['link', 'file'])(
  'checkout replaces an obstructing parent %s before writing the tracked leaf',
  async (kind) => {
    const { cwd, both, write, native, facade } = await pair('src/\n');
    const disk = syncMirror();
    renameSync(join(cwd, 'src'), join(cwd, 'target'));
    disk.renameSync('/r/src', '/r/target');
    if (kind === 'link') {
      symlinkSync('target', join(cwd, 'src'));
      disk.symlinkSync('target', '/r/src');
    } else {
      write('src', 'obstruction');
    }
    await both('checkout', 'HEAD', '--', 'src/a');
    for (const name of ['src/a', 'target/a', 'target/other']) {
      expect(new TextDecoder().decode(disk.readFileBytesSync(`/r/${name}`))).toBe(
        readFileSync(join(cwd, name), 'utf8'),
      );
    }
    expect(await facade.listFiles()).toEqual(native('ls-files').trimEnd().split('\n'));
  },
);
