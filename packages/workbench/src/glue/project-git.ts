import { type MakeGitOptions, makeGit, vfsToGitFs } from '@riftydev/git';
import type { FsSync } from '@riftydev/vfs';
import { guestPrivateRoot } from '../workers/guest-layout.ts';

/** git over a project, in the owner's paths: HOME is the one of its terminal (`guest-layout.ts`). */
export const projectGit = (
  fs: FsSync,
  root: string,
  options: Pick<MakeGitOptions, 'assertPortablePaths'> = {},
): ReturnType<typeof makeGit> =>
  makeGit({ ...options, fs: vfsToGitFs(fs), dir: root, home: `${guestPrivateRoot(root)}/home` });
