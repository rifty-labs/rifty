// A12: two makeGit clients over one VFS call addRemote at once; controls: one client, three shell commands.
// Then `.git/config.lock` left there: `git remote add` of the host and of rifty.
import { makeGit, vfsToGitFs } from '../../../../../packages/git/src/index.ts';
import { J, pair } from './h.mts';

const remotes = async (r: Awaited<ReturnType<typeof pair>>) =>
  J((await r.rifty(['remote', '-v'])).stdout);
{
  const r = await pair('a12', { base: true });
  const [g1, g2] = [
    makeGit({ fs: vfsToGitFs(r.disk), dir: '/r' }),
    makeGit({ fs: vfsToGitFs(r.disk), dir: '/r' }),
  ];
  const res = await Promise.allSettled([g1.addRemote('one', 'url1'), g2.addRemote('two', 'url2')]);
  console.log(`two clients: ${J(res.map((x) => x.status))} | remote -v ${await remotes(r)}`);
}
{
  const r = await pair('a12', { base: true });
  const g1 = makeGit({ fs: vfsToGitFs(r.disk), dir: '/r' });
  const res = await Promise.allSettled([g1.addRemote('one', 'url1'), g1.addRemote('two', 'url2')]);
  console.log(
    `one client, two calls: ${J(res.map((x) => x.status))} | remote -v ${await remotes(r)}`,
  );
}
{
  const r = await pair('a12', { base: true });
  const res = await Promise.all([
    r.rifty(['remote', 'add', 'one', 'url1']),
    r.rifty(['remote', 'add', 'two', 'url2']),
    r.rifty(['config', 't.x', '1']),
  ]);
  console.log(
    `shell, three commands at once: ${J(res.map((x) => x.status))} | remote -v ${await remotes(r)} | t.x ${J((await r.rifty(['config', 't.x'])).stdout)}`,
  );
}
{
  const r = await pair('a12', { base: true });
  r.write('.git/config.lock', '');
  const g = r.oracle(['remote', 'add', 'one', 'url1']);
  const x = await r.rifty(['remote', 'add', 'one', 'url1']);
  console.log('\n.git/config.lock there, remote add one url1:');
  console.log(
    ` git   ${g.status} ${J(g.stderr.trim())} | remote ${J(r.oracle(['remote']).stdout)}`,
  );
  console.log(
    ` rifty ${x.status} ${J(x.stderr.trim())} | remote ${J((await r.rifty(['remote'])).stdout)}`,
  );
}
