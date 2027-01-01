// Forms rifty refuses by name and git takes: `-q` of `rm` and `checkout`, a file of `stash@{n}`.
import { J, pair } from './h.mts';

const r = await pair('other-forms');
for (const f of ['f', 'g']) r.write(f, '1\n');
await r.both(['add', '.']);
await r.both(['commit', '-qm', 'base']);
r.write('f', '2\n');
await r.both(['stash']);
for (const args of [
  ['show', 'stash@{0}:f'],
  ['show', 'stash:f'],
  ['checkout', '-q', '-b', 'x'],
  ['checkout', '-q', 'main'],
  ['checkout', '-q', '--', 'f'],
  ['rm', '-q', 'g'],
]) {
  const g = r.oracle(args);
  const x = await r.rifty(args);
  console.log(
    `git ${args.join(' ')} | git ${g.status} ${J(g.stdout)} | rifty ${x.status} ${J(x.stdout)} ${J(x.stderr.trim())}`,
  );
}
