// A guest's `fs.createReadStream` in a realm whose paired async surface is the replica: does it reach that surface?
// N files written by the guest (pending), then N streams in one turn; the replica's async calls counted. From the
// repository root:
//   node --import tsx --no-warnings docs/backlog/vfs/reference/replica-read-barrier/reach-guest-stream.mts <N>
import { PACKAGES, openReplica } from './opfs-stub.mts';

const N = Number(process.argv[2] ?? 64);
const { vfs, fsSync } = await openReplica();
const calls: Record<string, number> = {};
for (const name of ['openReadable', 'readFile', 'stat', 'exists', 'readdir'] as const) {
  const own = (vfs[name] as (...args: unknown[]) => unknown).bind(vfs);
  Object.assign(vfs, {
    [name]: (...args: unknown[]) => {
      calls[name] = (calls[name] ?? 0) + 1;
      return own(...args);
    },
  });
}
const { setSyncMirror, syncMirror } = await import(`${PACKAGES}/vfs/src/internal/index.ts`);
await import(`${PACKAGES}/runtime-js/src/index.ts`);
setSyncMirror(fsSync, { async: vfs });
const { createModuleLoader } = await import(`${PACKAGES}/runtime-js/src/module-loader/loader.ts`);
const loader = createModuleLoader(syncMirror(), { cwd: '/' });
const fs = loader.require('node:fs', '/entry.cjs') as typeof import('node:fs');
fs.mkdirSync('/out', { recursive: true });
await fsSync.flush();
for (let i = 0; i < N; i++) fs.writeFileSync(`/out/f${i}.txt`, 'x');
const ended: Promise<void>[] = [];
for (let i = 0; i < N; i++)
  ended.push(
    new Promise((resolve, reject) =>
      fs
        .createReadStream(`/out/f${i}.txt`)
        .on('data', () => {})
        .on('end', resolve)
        .on('error', reject),
    ),
  );
await Promise.all(ended);
console.log(
  `${N} guest streams ended; calls of the replica's async surface: ${JSON.stringify(calls)}`,
);
process.exit(0);
