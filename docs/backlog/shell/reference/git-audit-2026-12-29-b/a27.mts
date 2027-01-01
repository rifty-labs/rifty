// A27 + A28: the name lists @changesets/git 4.0.2 asks for (`git diff --name-only … <merge-base>`) on a branch `topic`.
// A27: diff.renames=copies, a new .changeset note and an edit outside packages.
// A28: only a gitlink (submodule commit) inside a package changed; both commits made by the host's git.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { J, pair } from './h.mts';

const show = async (r: Awaited<ReturnType<typeof pair>>, q: string[]) => {
  const g = r.oracle(q);
  const x = await r.rifty(q);
  const same = g.status === x.status && g.stdout === x.stdout;
  console.log(` $ git ${q.join(' ')}  ${same ? 'SAME' : 'DIFF'}`);
  console.log(`   git   ${g.status} ${J(g.stdout)}`);
  console.log(`   rifty ${x.status} ${J(x.stdout)} ${J(x.stderr.trim())}`);
};

for (const setting of ['copies', 'true (control)', 'unset (control)']) {
  const r = await pair('a27');
  r.write('package.json', '{"name":"root"}\n');
  r.write('packages/a/package.json', '{"name":"lib-a","version":"1.0.0"}\n');
  r.write('packages/a/index.js', '1\n');
  await r.both(['add', '.']);
  await r.both(['commit', '-qm', 'base']);
  await r.both(['checkout', '-b', 'topic']);
  if (!setting.startsWith('unset')) await r.both(['config', 'diff.renames', setting.split(' ')[0]]);
  r.write('.changeset/calm-pens.md', '---\n"lib-a": patch\n---\n\nfix\n');
  r.write('package.json', '{"name":"root","private":true}\n');
  await r.both(['add', '.']);
  await r.both(['commit', '-qm', 'note']);
  console.log(`\n== A27 diff.renames=${setting}`);
  await show(r, ['diff', '--name-only', '--diff-filter=d', '--no-relative', 'main']);
  await show(r, ['diff', '--name-only', '--no-relative', 'main']);
}

{
  const r = await pair('a28');
  r.write('packages/a/package.json', '{"name":"lib-a","version":"1.0.0"}\n');
  await r.both(['add', '.']);
  await r.both(['commit', '-qm', 'base']);
  const one = '1'.repeat(40);
  const two = '2'.repeat(40);
  console.log('\n== A28 can rifty stage a gitlink?');
  for (const a of [
    ['submodule', 'add', 'http://localhost:1/x', 'packages/a/sub'],
    ['update-index', '--add', '--cacheinfo', `160000,${one},packages/a/sub`],
  ]) {
    const x = await r.rifty(a);
    console.log(` rifty ${a.slice(0, 2).join(' ')} ${x.status} ${J(x.stderr.trim())}`);
  }
  r.oracle(['update-index', '--add', '--cacheinfo', `160000,${one},packages/a/sub`]);
  r.oracle(['commit', '-qm', 'vendor sub']);
  r.oracle(['checkout', '-b', 'topic']);
  r.oracle(['update-index', '--cacheinfo', `160000,${two},packages/a/sub`]);
  r.oracle(['commit', '-qm', 'bump sub']);
  mkdirSync(join(r.cwd, 'packages/a/sub'), { recursive: true });
  r.takeOver();
  console.log(
    '\n== A28 only the gitlink packages/a/sub changed on topic; an empty packages/a/sub/ on disk',
  );
  for (const q of [
    ['diff', '--name-only', '--no-relative', 'main'],
    ['diff', '--name-status', 'main'],
    ['diff', '--stat', 'main'],
    ['diff', '--name-only', 'main', 'topic'],
    ['diff', '--name-only', 'main...topic'],
    ['diff', '--cached', '--name-only', 'main'],
    ['status', '--porcelain'],
  ])
    await show(r, q);
}
