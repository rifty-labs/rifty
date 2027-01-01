import { type MakeGitOptions, makeGit, vfsToGitFs } from '@riftydev/git';
import type { FsSync } from '@riftydev/vfs';

/** git over a project, in the owner's paths. */
export const projectGit = (
  fs: FsSync,
  root: string,
  options: Pick<MakeGitOptions, 'assertPortablePaths'> = {},
): ReturnType<typeof makeGit> => makeGit({ ...options, fs: vfsToGitFs(fs), dir: root });
