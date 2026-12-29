import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it, onTestFinished } from 'vitest';
import { Shell } from '../src/index.ts';

const ENV = {
  HOME: '/home/user',
  // A clock-dependent object id can start with the branch name 'cafe' (#2022).
  GIT_AUTHOR_DATE: '1600000000 +0000',
  GIT_COMMITTER_DATE: '1600000000 +0000',
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
};

/** The same commands in git and here; ids are compared by the commit they name. */
it('rev-parse answers as git does', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rifty-rev-parse-')));
  onTestFinished(() => rmSync(dir, { recursive: true }));
  const fs = new MemoryFsSync();
  for (const path of ['sub/d']) {
    fs.mkdirSync(`/repo/${path}`, { recursive: true });
    mkdirSync(join(dir, path), { recursive: true });
  }
  const shell = new Shell({ cwd: '/repo', env: ENV, fileSystem: fs });
  const ids: { git: string[]; ours: string[] } = { git: [], ours: [] };
  const named = (text: string, known: string[]) =>
    known.reduce(
      (out, id, n) =>
        out
          .replaceAll(id, `<${n}>`)
          .replaceAll(new RegExp(`^${id.slice(0, 4)}[0-9a-f]*$`, 'gm'), (short) =>
            id.startsWith(short) ? `<${n}:${short.length}>` : short,
          ),
      text,
    );
  const both = async (line: string, at = '') => {
    const git = spawnSync('sh', ['-c', line], {
      cwd: join(dir, at),
      encoding: 'utf8',
      env: { ...ENV, PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1' },
    });
    await shell.run(`cd /repo/${at}`);
    const ours = await shell.run(line);
    return {
      git: [git.status, named(git.stdout, ids.git).replaceAll(dir, '/repo'), git.stderr],
      ours: [ours.exitCode, named(ours.stdout, ids.ours), ours.stderr],
    };
  };
  const same = async (args: string, at?: string) => {
    const { git, ours } = await both(`git rev-parse ${args}`, at);
    expect(ours, `git rev-parse ${args}`).toEqual(git);
  };
  const commit = async () => {
    const text = String(ids.git.length);
    writeFileSync(join(dir, 'a.txt'), text);
    fs.writeFileSync('/repo/a.txt', new TextEncoder().encode(text));
    await both('git add a.txt && git commit -m x');
    const { git, ours } = await both('git rev-parse HEAD');
    ids.git.push(String(git[1]).trim());
    ids.ours.push(String(ours[1]).trim());
    expect(ids.ours.at(-1)).toBe(ids.git.at(-1));
    expect(ids.ours.at(-1)).toMatch(/^[0-9a-f]{40}$/);
  };

  await same('HEAD');
  await both('git init -b main || git init');
  for (const args of [
    'HEAD',
    '--abbrev-ref HEAD',
    '--verify HEAD',
    '--short HEAD',
    '-q --verify HEAD',
  ])
    await same(args);
  await commit();
  await commit();
  await both('git tag -a v1 -m v1; git tag light');
  for (const args of [
    '',
    'HEAD',
    'HEAD~1 HEAD^ main light',
    '--short HEAD',
    '--short=2 HEAD',
    '--short=10 HEAD',
    '--abbrev-ref HEAD',
    '--abbrev-ref main light refs/heads/main HEAD~1',
    '--short --abbrev-ref HEAD',
    '--verify main light',
    '-q --verify main light',
    '@ @~1 @^',
    '--abbrev-ref @',
    '--verify --quiet refs/heads/nope',
    '--verify nope',
    '--verify',
    'main nope light',
    '--show-toplevel --git-dir --absolute-git-dir --git-common-dir',
    '--is-inside-work-tree --show-prefix --show-cdup',
  ]) {
    await same(args);
    await same(args, 'sub/d');
  }
  // A name before a short id: digits are a tag's name, though they could start an object's.
  const older = String(ids.git[0]).slice(0, 6);
  const olderHere = String(ids.ours[0]).slice(0, 6);
  await both('git tag 2026');
  await same('2026 2026~0 2026~1');
  await both('git checkout -b cafe && git checkout main && git checkout cafe');
  await same('--abbrev-ref HEAD cafe');
  await both('git checkout main');
  spawnSync('git', ['tag', older], { cwd: dir });
  await shell.run(`git tag ${olderHere}`);
  expect((await shell.run(`git rev-parse ${olderHere}`)).stdout).toBe(`${ids.ours[1]}\n`);
  expect(String(spawnSync('git', ['rev-parse', older], { cwd: dir }).stdout)).toBe(
    `${ids.git[1]}\n`,
  );
  // An annotated tag is its own object.
  const tag = await both('git rev-parse v1');
  expect(tag.ours).toEqual(tag.git);
  expect(tag.ours[1]).toMatch(/^[0-9a-f]{40}\n$/);
  const id = String(tag.ours[1]);
  for (const short of [id.slice(0, 8), id.slice(0, 8).toUpperCase()])
    expect((await shell.run(`git rev-parse --verify ${short}`)).stdout).toBe(id);
  await both('git checkout HEAD~1');
  await same('--abbrev-ref HEAD');

  for (const [args, feature] of [
    ['--bogus', 'git.rev-parse.bogus'],
    ['a.txt', 'git.rev-parse.path'],
    ["'HEAD^{tree}'", 'git.revspec.peel'],
    ['HEAD:a.txt', 'git.rev-parse.revision'],
    ['main...light', 'git.rev-parse.revision'],
    ['^HEAD', 'git.rev-parse.revision'],
  ])
    expect((await both(`git rev-parse ${args}`)).ours, args).toEqual([
      128,
      '',
      expect.stringContaining(String(feature)),
    ]);
});
