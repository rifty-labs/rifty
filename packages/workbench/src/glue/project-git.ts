import { type MakeGitOptions, makeGit, vfsToGitFs } from '@riftydev/git';
import type { FsSync } from '@riftydev/vfs';
import { guestPrivateRoot } from '../workers/guest-layout.ts';

/** `/home/rifty` of the project's terminal (`guest-layout.ts`), in the owner's paths. */
export const projectHome = (root: string): string => `${guestPrivateRoot(root)}/home`;

/** git over a project, in the owner's paths. */
export const projectGit = (
  fs: FsSync,
  root: string,
  options: Pick<MakeGitOptions, 'assertPortablePaths'> = {},
): ReturnType<typeof makeGit> =>
  makeGit({ ...options, fs: vfsToGitFs(fs), dir: root, home: projectHome(root) });
