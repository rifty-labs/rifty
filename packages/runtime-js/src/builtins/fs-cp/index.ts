/**
 * `fs.cpSync` and the copy behind `fs.cp` and `fs.promises.cp`: the walk (`copy-paths.ts`) is
 * `fs-cp.js`, a file the first copy reads (ADR-0640), by `tools/publishing/generate-fs-cp.mjs`.
 */
import { isInstallRecordPath } from '@riftydev/io/internal/install-record';
import { VfsError, normalizePath } from '@riftydev/vfs/internal';
import { setModuleFrames } from '../../internal/error-stack-hook.ts';
import { mkdirSync, rmdirSync } from '../fs-entry-ops.ts';
import { fsError, toNodeFsError, withSyscall } from '../fs-errors.ts';
import { replacingFile } from '../fs-fd.ts';
import { asked, linked, pathToString, resolvePath, slashed } from '../fs-path.ts';
import { joinPath, syncMirror } from '../fs-sync-mirror.ts';
import { dirname, join } from '../path.ts';
import { currentUmask } from '../process-umask.ts';
import type { copyPaths as CopyPaths, CpOptions } from './copy-paths.ts';
import { copyPathsOver } from './from-file.ts';

export type { CpOptions } from './copy-paths.ts';

/** The file's `sourceURL`. */
const NODE_FILE = 'node:internal/fs/cp/cp';
/** What the file takes from the bundle: `HOST` of the generator names each one's module. */
const host = () => ({
  isInstallRecordPath,
  VfsError,
  normalizePath,
  mkdirSync,
  rmdirSync,
  fsError,
  toNodeFsError,
  withSyscall,
  replacingFile,
  asked,
  linked,
  pathToString,
  resolvePath,
  slashed,
  joinPath,
  syncMirror,
  dirname,
  join,
  currentUmask,
});

let walk: typeof CopyPaths | undefined;
/** The walk, called by who asks: a frame more would push the program's own out of a deep walk's stack. */
export const copyPaths = (): typeof CopyPaths => {
  if (walk === undefined) {
    walk = copyPathsOver(host());
    setModuleFrames(NODE_FILE, NODE_FILE, '', 0, []);
  }
  return walk;
};

export function cpSync(src: string, dst: string, opts?: CpOptions): void {
  copyPaths()(src, dst, opts, false);
}
