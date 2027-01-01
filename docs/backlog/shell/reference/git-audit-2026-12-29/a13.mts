import { makeGit, vfsToGitFs } from '../../../../../packages/git/src/index.ts';
// A13: two makeGit clients over one VFS. A's `stash drop` of the last entry is held at the unlink of
// logs/refs/stash; meanwhile B's `stash push` completes. PUSH=shell: the shell's `git stash` in B's place.
// The host's git held at the same unlink: a13-git.sh.
import { syncMirror } from '../../../../../packages/vfs/src/index.ts';
import { J, pair } from './h.mts';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = new TextDecoder();
const r = await pair('a13');
r.write('f', 'base\n');
r.write('g', 'base\n');
await r.both(['add', '.']);
await r.both(['commit', '-qm', 'base']);
await r.both(['config', 'user.name', 'T']);
await r.both(['config', 'user.email', 't@example.com']);
r.disk.writeFileSync('/r/f', enc('first stash\n'));
console.log(
  `shell stash: ${(await r.rifty(['stash'])).status} | list ${J((await r.rifty(['stash', 'list'])).stdout)}`,
);
const fsA = vfsToGitFs(syncMirror());
const B = makeGit({ fs: vfsToGitFs(syncMirror()), dir: '/r' });
let fired = false;
let pushed: unknown;
const unlink = fsA.promises.unlink.bind(fsA.promises);
fsA.promises.unlink = async (path: string) => {
  if (!fired && path.endsWith('/logs/refs/stash')) {
    fired = true;
    r.disk.writeFileSync('/r/g', enc('second stash\n'));
    if (process.env.PUSH === 'shell') {
      console.log(` shell stash: ${(await r.rifty(['stash'])).status}`);
      pushed = (await r.rifty(['rev-parse', 'refs/stash'])).stdout.trim();
    } else pushed = await B.stash('push');
    console.log(
      ` [in the window] B pushed ${J(pushed)} | B's list ${J((await B.stash('list')).map((e) => e.message))}`,
    );
  }
  return unlink(path);
};
const A = makeGit({ fs: fsA, dir: '/r' });
let dropped = 'ok';
try {
  await A.stash('drop');
} catch (e) {
  dropped = `THROW ${e instanceof Error ? e.message : String(e)}`;
}
console.log(`A drop: ${dropped} | window hit: ${fired}`);
console.log(
  `stash list after: ${J((await r.rifty(['stash', 'list'])).stdout)} | refs/stash there: ${r.disk.existsSync('/r/.git/refs/stash')} | logs/refs/stash there: ${r.disk.existsSync('/r/.git/logs/refs/stash')}`,
);
console.log(
  `g on disk: ${J(dec.decode(r.disk.readFileBytesSync('/r/g')))} (B stashed "second stash")`,
);
const shown = await r.rifty(['log', '-1', '--format=%H %s', String(pushed)]);
console.log(`log -1 of B's stash: ${shown.status} ${J(shown.stdout + shown.stderr)}`);
