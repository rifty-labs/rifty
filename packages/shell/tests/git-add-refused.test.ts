/** A pathspec git refuses stops `git add` before the index changes: links first, then submodules. */
import { makeGit, vfsToGitFs } from '@riftydev/git';
import { expect, it } from 'vitest';
import { indexOf, pair } from './_git-pair.ts';

const OID = '1111111111111111111111111111111111111111';

/**
 * `s` and `q/t` submodules with a file put in; `a` staged, then a directory; `l` a link to it, `d`
 * another in the place of a tracked directory; `n` new.
 */
async function laidOut() {
  const r = await pair();
  r.write('.gitmodules', '[submodule "s"]\n\tpath = s\n\turl = https://example.invalid/s.git\n');
  r.oracle('add', '.gitmodules');
  for (const name of ['s', 'q/t'])
    r.oracle('update-index', '--add', '--cacheinfo', `160000,${OID},${name}`);
  r.oracle('commit', '-q', '-m', 'sub');
  r.write('a', 'staged\n');
  r.oracle('add', 'a');
  r.remove('a');
  r.write('a/f', 'new\n');
  r.link('a', 'l');
  r.remove('d');
  r.link('a', 'd');
  r.write('s/file', 'nested\n');
  r.write('s/in/file', 'nested\n');
  r.write('q/t/file', 'nested\n');
  r.write('n', 'new\n');
  r.takeOver();
  return r;
}

it.each([
  [['add', '-f', 'a/f', 'l/f']],
  [['add', 's/file']],
  [['add', 'n', 's/file']],
  [['add', 'n', 'l/f']],
  [['add', 's/file', 'l/f']],
  [['add', 'nope', 'l/f']],
  [['add', 's/file', 'nope']],
  [['add', '-u', 's/file']],
  [['-C', 'a', 'add', '../l/f']],
  [['-C', 'a', 'add', '../s/./file']],
  [['add', 's/']],
  // With a slash at its end a link is a directory's name, so what it leads to.
  [['add', '-f', 'n', 'd/']],
  [['add', 's/file', 'l/.']],
  // The first submodule in the index is named, not the first path.
  [['add', 's/file', 'q/t/file']],
  // From inside a submodule nothing can be added, wherever it is.
  [['-C', 's', 'add', '.']],
  [['-C', 's', 'add', '-A']],
  [['-C', 's', 'add', '-u']],
  [['-C', 's', 'add', '../n']],
  [['-C', 's/in', 'add', 'file']],
  [['-C', 's', 'add', '../l/f']],
  [['add', 'n', './nope']],
  [['-C', 'a', 'add', '../n', '../nope']],
  [['add', '-u', 'n', 'nope']],
  [['add', '-u', 'b', './n', 'a/f']],
  [['add', '-A', '-u', 'b']],
])('git %j', async (args) => {
  const r = await laidOut();
  const before = r.state().index;
  const host = r.oracle(...args);
  const guest = await r.rifty(...args);
  expect({ status: guest.status, stderr: guest.stderr, index: indexOf(r) }).toEqual({
    status: host.status,
    // As git 2.53 says it; 2.56 names the long forms too (`shell/git-2-56-answers`).
    stderr: host.stderr.replace("'-u/--update' and '-A/--all'", "'-A' and '-u'"),
    index: r.oracle('ls-files', '-s').stdout,
  });
  if (host.status !== 0) expect(r.state().index).toEqual(before);
});

it('the facade refuses as the command does, and leaves the index', async () => {
  const r = await laidOut();
  const before = r.state().index;
  const g = makeGit({ fs: vfsToGitFs(r.disk), dir: '/r' });
  for (const [path, message] of [
    ['s/file', "Pathspec 's/file' is in submodule 's'"],
    ['l/f', "pathspec 'l/f' is beyond a symbolic link"],
    ['l/', "pathspec 'l/' is beyond a symbolic link"],
    ['l/.', "pathspec 'l/.' is beyond a symbolic link"],
  ] as const) {
    await expect(g.add(['n', path])).rejects.toMatchObject({ name: 'AddRefusal', message });
    expect(r.state().index).toEqual(before);
  }
});

it('the facade takes `./` where the repository itself is reached by a link', async () => {
  const r = await laidOut();
  r.disk.symlinkSync('/r', '/to-r');
  const g = makeGit({ fs: vfsToGitFs(r.disk), dir: '/to-r' });
  for (const all of ['.', './', 'a/..']) await g.add(all);
  expect(await g.listFiles()).toContain('n');
});
