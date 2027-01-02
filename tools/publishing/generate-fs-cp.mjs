// The walk behind `fs.cp`, `fs.cpSync` and `fs.promises.cp` as the file the first copy reads
// (ADR-0640) → runtime-js `builtins/fs-cp/generated/fs-cp.js`: `builtins/fs-cp/copy-paths.ts`. What it
// shares with the bundle comes as `host`.
//   --write | --check
import { generateHostScript } from './generate-host-script.mjs';

/** Names `fs-cp/index.ts` hands over, by the module they are imported from. */
const HOST = {
  '@riftydev/io/internal/install-record': ['isInstallRecordCopy'],
  '@riftydev/vfs/internal': ['VfsError', 'normalizePath'],
  '../fs-entry-ops.ts': ['mkdirSync', 'rmdirSync'],
  '../fs-errors.ts': ['fsError', 'toNodeFsError', 'withSyscall'],
  '../fs-fd.ts': ['replacingFile'],
  '../fs-path.ts': ['asked', 'linked', 'pathToString', 'resolvePath', 'slashed'],
  '../fs-sync-mirror.ts': ['joinPath', 'syncMirror'],
  '../path.ts': ['dirname', 'join'],
  '../process-umask.ts': ['currentUmask'],
};

await generateHostScript({
  name: 'fs-cp.js',
  entry: 'builtins/fs-cp/copy-paths.ts',
  exported: 'copyPaths',
  host: HOST,
  assetUrl: 'fsCpAssetUrl',
  sourceURL: 'node:internal/fs/cp/cp',
  generator: 'generate-fs-cp.mjs',
  command: 'fs-cp:generate',
});
