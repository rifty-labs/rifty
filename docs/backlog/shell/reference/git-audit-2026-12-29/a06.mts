// A06: merge while .git/MERGE_HEAD is there. rifty leaves none itself (`merge --no-commit` is refused, a
// conflict does not stop a merge): the host's `merge --no-commit --no-ff -s ours pending`, in rifty the same files.
import { J, pair } from './h.mts';

const enc = (s: string) => new TextEncoder().encode(s);
for (const how of ['other', 'other --no-ff', 'FETCH_HEAD']) {
  const r = await pair('a06');
  r.write('a', 'base\n');
  await r.both(['add', '.']);
  await r.both(['commit', '-qm', 'base']);
  await r.both(['branch', 'pending']);
  await r.both(['branch', 'other']);
  await r.both(['checkout', 'other']);
  r.write('a', 'other\n');
  await r.both(['commit', '-qam', 'other']);
  await r.both(['checkout', 'pending']);
  r.write('p', 'pending\n');
  await r.both(['add', '.']);
  await r.both(['commit', '-qm', 'pending']);
  await r.both(['checkout', 'main']);
  console.log(`\n== merge ${how}`);
  const nc = await r.rifty(['merge', '--no-commit', '--no-ff', 'pending']);
  console.log(` rifty merge --no-commit: ${nc.status} ${J(nc.stderr.trim())}`);
  console.log(
    ` host merge --no-commit --no-ff -s ours pending: ${r.oracle(['merge', '--no-commit', '--no-ff', '-s', 'ours', 'pending']).status}`,
  );
  const pending = (await r.rifty(['rev-parse', 'pending'])).stdout.trim();
  r.disk.writeFileSync('/r/.git/MERGE_HEAD', enc(`${pending}\n`));
  r.disk.writeFileSync('/r/.git/MERGE_MODE', enc('no-ff\n'));
  r.disk.writeFileSync('/r/.git/MERGE_MSG', enc("Merge branch 'pending'\n"));
  if (how === 'FETCH_HEAD') {
    const hf = r.oracle(['fetch', '-q', '.', 'other']);
    const xf = await r.rifty(['fetch', '.', 'other']);
    console.log(
      ` fetch . other: git ${hf.status} | rifty ${xf.status} ${J(xf.stderr.trim())} (over HTTP: a06b)`,
    );
  }
  const before = (await r.rifty(['rev-parse', 'HEAD'])).stdout.trim();
  const args = ['merge', ...how.split(' ')];
  const g = r.oracle(args);
  const x = await r.rifty(args);
  const after = (await r.rifty(['rev-parse', 'HEAD'])).stdout.trim();
  console.log(` git   ${g.status} ${J(g.stderr.trim())} | a = ${J(r.hostFiles().a)}`);
  console.log(
    ` rifty ${x.status} ${J((x.stdout + x.stderr).trim())} | a = ${J(r.files().a)} | HEAD moved: ${before !== after} | MERGE_HEAD there: ${r.disk.existsSync('/r/.git/MERGE_HEAD')}`,
  );
  const c = await r.rifty(['commit', '-m', 'finish']);
  console.log(` then rifty commit: ${c.status} ${J(c.stderr.trim())}`);
  console.log(` rifty status: ${J((await r.rifty(['status'])).stdout)}`);
  const hp = r.oracle(['pull', '--no-rebase', '.', 'other']);
  console.log(
    ` host pull --no-rebase . other, MERGE_HEAD there: ${hp.status} ${J(hp.stderr.trim())}`,
  );
}
