// A05: `git branch -d side`, side not merged to HEAD, refs/remotes/origin/side holds it.
import { J, pair } from './h.mts';

for (const fetch of [
  '+refs/heads/*:refs/remotes/origin/*',
  'refs/heads/side:refs/remotes/origin/side',
]) {
  for (const neg of [true, false]) {
    const r = await pair('a05', { base: true });
    r.oracle(['checkout', '-q', '-b', 'side']);
    r.write('a', 'side work\n');
    r.oracle(['commit', '-qam', 'side work']);
    r.oracle(['checkout', '-q', 'main']);
    r.oracle(['update-ref', 'refs/remotes/origin/side', 'side']);
    r.oracle(['config', 'remote.origin.url', 'https://example.invalid/x.git']);
    r.oracle(['config', 'remote.origin.fetch', fetch]);
    if (neg) r.oracle(['config', '--add', 'remote.origin.fetch', '^refs/heads/side']);
    r.oracle(['config', 'branch.side.remote', 'origin']);
    r.oracle(['config', 'branch.side.merge', 'refs/heads/side']);
    r.takeOver();
    const g = r.oracle(['branch', '-d', 'side']);
    const x = await r.rifty(['branch', '-d', 'side']);
    console.log(`\n== fetch = ${fetch}${neg ? ', fetch = ^refs/heads/side' : ''}`);
    console.log(` git   ${g.status} ${J(g.stderr + g.stdout)}`);
    console.log(` rifty ${x.status} ${J(x.stderr + x.stdout)}`);
    console.log(` rifty branch -a after: ${J((await r.rifty(['branch', '-a'])).stdout)}`);
  }
}
