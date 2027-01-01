// `git` of a `Shell` without `fileSystem` (public `@riftydev/sdk/shell`) reads through `asyncVfs()` — here the replica's
// async surface. N files written (pending), then `git status --porcelain`; N files and a patch of them pending, then
// `git apply`: how many store reads, how many wait at the ADR-0643 §7 barrier, how many of those at once. From the
// repository root:
//   node --import tsx --no-warnings docs/backlog/vfs/reference/replica-read-barrier/reach-git.mts <N>
import { PACKAGES, openReplica } from './opfs-stub.mts';

const N = Number(process.argv[2] ?? 256);
const { vfs, fsSync } = await openReplica();
const { setSyncMirror } = await import(`${PACKAGES}/vfs/src/internal/index.ts`);
setSyncMirror(fsSync, { async: vfs });
let barriers = 0;
let reads = 0;
let waiting = 0;
let atOnce = 0;
for (const name of ['readFile', 'stat', 'readdir', 'readlink'] as const) {
  const own = (vfs[name] as (...args: unknown[]) => unknown).bind(vfs);
  Object.assign(vfs, {
    [name]: (...args: unknown[]) => {
      reads++;
      return own(...args);
    },
  });
}
const readBarrier = fsSync.readBarrier.bind(fsSync);
Object.assign(fsSync, {
  readBarrier: (path: string, children: boolean) => {
    const barrier = readBarrier(path, children);
    if (barrier) {
      barriers++;
      atOnce = Math.max(atOnce, ++waiting);
      void barrier.then(() => waiting--);
    }
    return barrier;
  },
});
const { Shell } = await import(`${PACKAGES}/shell/src/index.ts`);
fsSync.mkdirSync('/r', { recursive: true });
fsSync.mkdirSync('/home', { recursive: true });
const shell = new Shell({ cwd: '/r', env: { HOME: '/home' } });
const init = await shell.run('git init -q');
if (init.exitCode !== 0) throw new Error(`git init: ${init.stderr}`);
const text = (value: string) => new TextEncoder().encode(value);
async function git(command: string) {
  barriers = reads = atOnce = 0;
  const { exitCode, stdout, stderr } = await shell.run(command);
  if (exitCode !== 0) throw new Error(`${command}: ${stderr}`);
  const lines = stdout.split('\n').filter(Boolean).length;
  console.log(
    `N=${N} pending, ${command}: exit ${exitCode}, ${lines} lines, replica reads ${reads}, of them behind a barrier ${barriers}, at once ${atOnce}`,
  );
}
await fsSync.flush();
for (let i = 0; i < N; i++) fsSync.writeFileSync(`/r/f${i}`, text('x\n'));
await git('git status --porcelain');
await fsSync.flush();
let patch = '';
for (let i = 0; i < N; i++) {
  fsSync.writeFileSync(`/r/f${i}`, text('x\n'));
  patch += `diff --git a/f${i} b/f${i}\n--- a/f${i}\n+++ b/f${i}\n@@ -1 +1 @@\n-x\n+y\n`;
}
fsSync.writeFileSync('/r/p.patch', text(patch));
await git('git apply p.patch');
process.exit(0);
