// A20: stash a staged edit of `a` (and an edit over it), then edit `b`; `git stash pop|apply [--index]`.
import { J, pair } from './h.mts';

for (const verb of ['pop', 'apply']) {
  for (const flags of [['--index'], []]) {
    for (const other of ['staged b', 'unstaged b', 'nothing']) {
      const r = await pair('a20');
      r.write('a', 'base\n');
      r.write('b', 'base\n');
      await r.both(['add', '.']);
      await r.both(['commit', '-qm', 'base']);
      r.write('a', 'staged\n');
      await r.both(['add', 'a']);
      r.write('a', 'staged\nworking\n');
      await r.both(['stash']);
      if (other !== 'nothing') r.write('b', 'new work on b\n');
      if (other === 'staged b') await r.both(['add', 'b']);
      const args = ['stash', verb, ...flags];
      const g = r.oracle(args);
      const x = await r.rifty(args);
      const gs = r.oracle(['status', '--porcelain']).stdout;
      const xs = (await r.rifty(['status', '--porcelain'])).stdout;
      const gl = r.oracle(['stash', 'list']).stdout !== '';
      const xl = (await r.rifty(['stash', 'list'])).stdout !== '';
      const same = g.status === x.status && gs === xs && gl === xl;
      console.log(`\n== git ${args.join(' ')} | ${other} | ${same ? 'SAME' : 'DIFF'}`);
      const err = (s: string) => J(s.trim().split('\n').slice(0, 3).join(' / '));
      console.log(
        ` git   ${g.status} status ${J(gs)} stash kept ${gl} a ${J(r.hostFiles().a)} ${err(g.stderr)}`,
      );
      console.log(
        ` rifty ${x.status} status ${J(xs)} stash kept ${xl} a ${J(r.files().a)} ${err(x.stderr)}`,
      );
    }
  }
}

// The form already in git-state-workflows-reflog-conflicts-patches.md: no edit over the staged `a`.
{
  const r = await pair('a20-row');
  r.write('a', 'a\n');
  r.write('b', 'b\n');
  await r.both(['add', '.']);
  await r.both(['commit', '-qm', 'base']);
  r.write('a', 'e\n');
  await r.both(['add', 'a']);
  await r.both(['stash']);
  r.write('b', 'z\n');
  await r.both(['add', 'b']);
  const g = r.oracle(['stash', 'apply', '--index']);
  const x = await r.rifty(['stash', 'apply', '--index']);
  console.log(
    '\n== echo e > a; git add a; git stash; echo z > b; git add b; git stash apply --index',
  );
  console.log(
    ` git   ${g.status} status ${J(r.oracle(['status', '--porcelain']).stdout)} ${J(g.stderr.trim())}`,
  );
  console.log(
    ` rifty ${x.status} status ${J((await r.rifty(['status', '--porcelain'])).stdout)} ${J(x.stderr.trim())}`,
  );
}
