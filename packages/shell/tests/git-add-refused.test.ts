/** A pathspec git refuses stops `git add` before the index changes: links first, then submodules. */
import { expect, it } from 'vitest';
import { indexOf, pair } from './_git-pair.ts';

const OID = '1111111111111111111111111111111111111111';

/** `s` a submodule with a file put in; `a` staged, then a directory; `l` a link to it; `n` new. */
async function laidOut() {
  const r = await pair();
  r.write('.gitmodules', '[submodule "s"]\n\tpath = s\n\turl = https://example.invalid/s.git\n');
  r.oracle('add', '.gitmodules');
  r.oracle('update-index', '--add', '--cacheinfo', `160000,${OID},s`);
  r.oracle('commit', '-q', '-m', 'sub');
  r.write('a', 'staged\n');
  r.oracle('add', 'a');
  r.remove('a');
  r.write('a/f', 'new\n');
  r.link('a', 'l');
  r.write('s/file', 'nested\n');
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
])('git %j', async (args) => {
  const r = await laidOut();
  const host = r.oracle(...args);
  const guest = await r.rifty(...args);
  expect({ status: guest.status, stderr: guest.stderr, index: indexOf(r) }).toEqual({
    status: host.status,
    stderr: host.stderr,
    index: r.oracle('ls-files', '-s').stdout,
  });
});
