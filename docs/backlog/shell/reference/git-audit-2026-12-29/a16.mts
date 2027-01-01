// A16: a setting of no valid value in -c or in .git/config, before restore / checkout -- / reset --hard / commit.
import { J, pair } from './h.mts';

const cases: string[][] = [
  ['-c', 'push.default=invalid', 'restore', 'a'],
  ['-c', 'push.default=invalid', 'checkout', '--', 'a'],
  ['-c', 'push.default=invalid', 'reset', '--hard', 'HEAD'],
  ['-c', 'checkout.guess=invalid', 'restore', 'a'],
  ['-c', 'push.default=invalid', 'status', '-s'],
  ['-c', 'push.default=simple', 'restore', 'a'],
];
for (const c of cases) {
  const r = await pair('a16', { base: true });
  r.write('a', 'unsaved\n');
  const g = r.oracle(c);
  const x = await r.rifty(c);
  console.log(
    `git ${c.join(' ')} | git ${g.status} ${J(g.stderr)} a=${J(r.hostFiles().a)} | rifty ${x.status} ${J(x.stderr)} a=${J(r.files().a)}`,
  );
}
{
  const r = await pair('a16', { base: true });
  await r.both(['config', 'push.default', 'invalid']);
  r.write('a', 'unsaved\n');
  const g = r.oracle(['restore', 'a']);
  const x = await r.rifty(['restore', 'a']);
  console.log(
    `push.default = invalid in .git/config; git restore a | git ${g.status} ${J(g.stderr)} a=${J(r.hostFiles().a)} | rifty ${x.status} ${J(x.stderr)} a=${J(r.files().a)}`,
  );
}
for (const c of [
  ['-c', 'diff.renameLimit=oops', 'commit', '-m', 'edit'],
  ['-c', 'diff.renames=oops', 'commit', '-m', 'edit'],
]) {
  const r = await pair('a16', { base: true });
  r.write('a', 'edit\n');
  await r.both(['add', 'a']);
  const g = r.oracle(c);
  const x = await r.rifty(c);
  const last = ['log', '-1', '--format=%s'];
  console.log(
    `git ${c.join(' ')} | git ${g.status} ${J(g.stderr)} last=${J(r.oracle(last).stdout.trim())} | rifty ${x.status} ${J(x.stderr)} last=${J((await r.rifty(last)).stdout.trim())}`,
  );
}
