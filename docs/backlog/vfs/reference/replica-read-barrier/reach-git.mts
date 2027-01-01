// `git` of a `Shell` without `fileSystem` (public `@riftydev/sdk/shell`) reads through `asyncVfs()` — here the replica's
// async surface. N files written (pending), then `git status --porcelain`: how many of its store reads wait at the
// ADR-0643 §7 barrier. From the repository root:
//   node --import tsx --no-warnings docs/backlog/vfs/reference/replica-read-barrier/reach-git.mts <N>
import { PACKAGES, openReplica } from './opfs-stub.mts';

const N = Number(process.argv[2] ?? 256);
const { vfs, fsSync } = await openReplica();
const { setSyncMirror } = await import(`${PACKAGES}/vfs/src/internal/index.ts`);
setSyncMirror(fsSync, { async: vfs });
let barriers = 0;
let reads = 0;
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
    if (barrier) barriers++;
    return barrier;
  },
});
const { Shell } = await import(`${PACKAGES}/shell/src/index.ts`);
fsSync.mkdirSync('/r', { recursive: true });
fsSync.mkdirSync('/home', { recursive: true });
const shell = new Shell({ cwd: '/r', env: { HOME: '/home' } });
const init = await shell.run('git init -q');
if (init.exitCode !== 0) throw new Error(`git init: ${init.stderr}`);
await fsSync.flush();
barriers = 0;
reads = 0;
const one = new TextEncoder().encode('x');
for (let i = 0; i < N; i++) fsSync.writeFileSync(`/r/f${i}`, one);
const status = await shell.run('git status --porcelain');
const lines = status.stdout.split('\n').filter(Boolean).length;
console.log(
  `N=${N} pending, git status: exit ${status.exitCode}, ${lines} lines, replica reads ${reads}, of them behind a barrier ${barriers}`,
);
process.exit(0);
