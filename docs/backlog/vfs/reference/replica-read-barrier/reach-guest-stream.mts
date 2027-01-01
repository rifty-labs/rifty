// `createReadStream` in a realm whose paired async surface is the replica: does it reach that surface? Three forms: the
// guest's `require('node:fs')`, its ESM named import, and the named export of `@riftydev/runtime-js/builtins/fs` that an
// embedder's own code can import. N files written (pending), then N streams in one turn; the replica's async calls and
// the barriers counted. From the repository root:
//   node --import tsx --no-warnings docs/backlog/vfs/reference/replica-read-barrier/reach-guest-stream.mts <N>
import { PACKAGES, openReplica } from './opfs-stub.mts';

const N = Number(process.argv[2] ?? 64);
const { vfs, fsSync } = await openReplica();
let calls: Record<string, number> = {};
let barriers = 0;
for (const name of ['openReadable', 'readFile', 'stat', 'exists', 'readdir', 'readlink'] as const) {
  const own = (vfs[name] as (...args: unknown[]) => unknown).bind(vfs);
  Object.assign(vfs, {
    [name]: (...args: unknown[]) => {
      calls[name] = (calls[name] ?? 0) + 1;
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
const { setSyncMirror, syncMirror } = await import(`${PACKAGES}/vfs/src/internal/index.ts`);
await import(`${PACKAGES}/runtime-js/src/index.ts`);
setSyncMirror(fsSync, { async: vfs });
const { createModuleLoader } = await import(`${PACKAGES}/runtime-js/src/module-loader/loader.ts`);
const loader = createModuleLoader(syncMirror(), { cwd: '/' });
const fs = loader.require('node:fs', '/entry.cjs') as typeof import('node:fs');
fs.mkdirSync('/out', { recursive: true });
fs.writeFileSync('/form.mjs', "export { createReadStream } from 'node:fs';");
type Create = typeof fs.createReadStream;
const forms: [string, Create][] = [
  ['guest require', fs.createReadStream],
  ['guest ESM import', (await loader.import('/form.mjs', '/entry.mjs')).createReadStream as Create],
  [
    '@riftydev/runtime-js/builtins/fs',
    (await import(`${PACKAGES}/runtime-js/src/builtins/fs.ts`)).createReadStream as Create,
  ],
];
for (const [form, create] of forms) {
  await fsSync.flush();
  calls = {};
  barriers = 0;
  for (let i = 0; i < N; i++) fs.writeFileSync(`/out/f${i}.txt`, 'x');
  await Promise.all(
    Array.from(
      { length: N },
      (_, i) =>
        new Promise<void>((resolve, reject) =>
          create(`/out/f${i}.txt`)
            .on('data', () => {})
            .on('end', resolve)
            .on('error', reject),
        ),
    ),
  );
  console.log(
    `${form}: ${N} streams ended; calls of the replica's async surface: ${JSON.stringify(calls)}, behind a barrier ${barriers}`,
  );
}
process.exit(0);
