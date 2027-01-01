// A25: `git revert HEAD` (HEAD changes `f`) while the index holds an add/add conflict on `n` (stages 2 and 3 only).
// rifty does not make such an index itself (below), so the index and the marked `n` are the host's after its `stash pop`.
import { chmodSync, readFileSync, statSync } from 'node:fs';
import { J, pair } from './h.mts';

for (const kind of ['content', 'mode 755 -> 644']) {
  const mode = kind !== 'content';
  const r = await pair('a25');
  r.write('f', 'v1\n');
  if (mode) {
    chmodSync(`${r.cwd}/f`, 0o755);
    r.disk.chmodSync('/r/f', 0o755);
  }
  await r.both(['add', '.']);
  await r.both(['commit', '-qm', 'base']);
  r.write('n', 'stashed\n');
  await r.both(['add', 'n']);
  await r.both(['stash']);
  r.write('n', 'committed\n');
  await r.both(['add', 'n']);
  await r.both(['commit', '-qm', 'n added']);
  if (mode) {
    chmodSync(`${r.cwd}/f`, 0o644);
    r.disk.chmodSync('/r/f', 0o644);
  } else r.write('f', 'v2\n');
  await r.both(['commit', '-qam', 'change f']);
  const xp = await r.rifty(['stash', 'pop']);
  const xpi = await r.rifty(['stash', 'pop', '--index']);
  const gp = r.oracle(['stash', 'pop']);
  console.log(`\n== revert of a ${kind} change of f`);
  console.log(` rifty stash pop ${xp.status} ${J(xp.stderr.trim())}`);
  console.log(` rifty stash pop --index ${xpi.status} ${J(xpi.stderr.trim())}`);
  console.log(
    ` git stash pop ${gp.status}; status ${J(r.oracle(['status', '--porcelain']).stdout)}`,
  );
  // the host's conflicted index and marked file into rifty
  r.disk.writeFileSync('/r/.git/index', readFileSync(`${r.cwd}/.git/index`));
  r.disk.writeFileSync('/r/n', readFileSync(`${r.cwd}/n`));
  console.log(
    ` rifty status with that index ${J((await r.rifty(['status', '--porcelain'])).stdout)}`,
  );
  const g = r.oracle(['revert', '--no-edit', 'HEAD']);
  const x = await r.rifty(['revert', 'HEAD']);
  const gm = (statSync(`${r.cwd}/f`).mode & 0o777).toString(8);
  const xm = (r.disk.statSync('/r/f').mode & 0o777).toString(8);
  console.log(` git revert HEAD   ${g.status} ${J(g.stderr.trim().split('\n')[0])}`);
  console.log(
    `   status ${J(r.oracle(['status', '--porcelain']).stdout)} f ${J(r.hostFiles().f)} ${gm}`,
  );
  console.log(` rifty revert HEAD ${x.status} ${J(x.stderr.trim())}`);
  console.log(
    `   status ${J((await r.rifty(['status', '--porcelain'])).stdout)} f ${J(r.files().f)} ${xm}`,
  );
  // resolve n and commit in rifty: what does that commit hold?
  r.disk.writeFileSync('/r/n', new TextEncoder().encode('resolved\n'));
  const a = await r.rifty(['add', 'n']);
  const c = await r.rifty(['commit', '-qm', 'resolve n']);
  const sh = await r.rifty(['show', '--name-only', '--format=', 'HEAD']);
  console.log(` rifty add n ${a.status}, commit ${c.status}; files of that commit ${J(sh.stdout)}`);
}

// Control: rifty's own `stash pop --index` of an edit of `n` the branch has moved on, then revert.
{
  const r = await pair('a25-control');
  r.write('f', 'v1\n');
  r.write('n', 'base\n');
  await r.both(['add', '.']);
  await r.both(['commit', '-qm', 'base']);
  r.write('n', 'stashed\n');
  await r.both(['stash']);
  r.write('n', 'committed\n');
  await r.both(['commit', '-qam', 'n moved on']);
  r.write('f', 'v2\n');
  await r.both(['commit', '-qam', 'change f']);
  const xp = await r.rifty(['stash', 'pop', '--index']);
  console.log(
    `\n== control: rifty stash pop --index ${xp.status} ${J(xp.stderr.trim().split('\n')[0])}`,
  );
  console.log(`   status ${J((await r.rifty(['status', '--porcelain'])).stdout)}`);
  const x = await r.rifty(['revert', 'HEAD']);
  console.log(` rifty revert HEAD ${x.status} ${J(x.stderr.trim())}`);
  console.log(
    `   status ${J((await r.rifty(['status', '--porcelain'])).stdout)} f ${J(r.files().f)}`,
  );
}

// Other conflicts of the host's `git merge side`, the repository copied into rifty: `status`, then `revert HEAD`.
for (const kind of [
  'deleted here, changed there',
  'renamed here, deleted there',
  'add/add, ours on the disk',
]) {
  const r = await pair('a25-other');
  r.write('f', 'v1\n');
  if (!kind.startsWith('add')) r.write('n', 'base\n');
  r.oracle(['add', '.']);
  r.oracle(['commit', '-qm', 'base']);
  r.oracle(['checkout', '-q', '-b', 'side']);
  if (kind.startsWith('renamed')) r.oracle(['rm', '-q', 'n']);
  else r.write('n', 'side\n');
  r.oracle(['add', '.']);
  r.oracle(['commit', '-qm', 'side']);
  r.oracle(['checkout', '-q', 'main']);
  if (kind.startsWith('deleted')) r.oracle(['rm', '-q', 'n']);
  else if (kind.startsWith('renamed')) r.oracle(['mv', 'n', 'moved']);
  else r.write('n', 'main\n');
  r.oracle(['add', '.']);
  r.oracle(['commit', '-qm', 'main']);
  r.write('f', 'v2\n');
  r.oracle(['commit', '-qam', 'change f']);
  const m = r.oracle(['merge', 'side']);
  if (kind.startsWith('add')) r.oracle(['checkout', '--ours', 'n']);
  r.takeOver();
  console.log(`\n== ${kind}: git merge ${m.status}`);
  console.log(` git   status ${J(r.oracle(['status', '--porcelain']).stdout)}`);
  console.log(` rifty status ${J((await r.rifty(['status', '--porcelain'])).stdout)}`);
  const x = await r.rifty(['revert', 'HEAD']);
  console.log(` rifty revert HEAD ${x.status} ${J(x.stderr.trim().slice(0, 80))}`);
  console.log(
    `   status ${J((await r.rifty(['status', '--porcelain'])).stdout)} f ${J(r.files().f)}`,
  );
}
