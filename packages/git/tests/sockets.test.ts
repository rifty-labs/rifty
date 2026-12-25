import { MemoryFsSync, linkView, socketTarget } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import {
  makeGit,
  porcelainStatusLines,
  requireSupportedStatusEntries,
  vfsToGitFs,
} from '../src/index.ts';

// git 2.43: `status` and `add -A` say nothing of a path socket (a killed server leaves its own).
it('a path socket in the worktree is no file of the repository', async () => {
  const disk = linkView(new MemoryFsSync());
  disk.mkdirSync('/r/run', { recursive: true });
  const g = makeGit({ fs: vfsToGitFs(disk), dir: '/r' });
  await g.init();
  const porcelain = async () =>
    requireSupportedStatusEntries(await g.status()).flatMap(({ filepath, status }) =>
      porcelainStatusLines(status).map((xy) => `${xy} ${filepath}`),
    );
  disk.writeFileSync('/r/z', new TextEncoder().encode('z'));
  for (const path of ['/r/m.sock', '/r/run/m.sock'])
    disk.symlinkSync(socketTarget('gone.1', 0o755), path);
  expect(await porcelain()).toEqual(['?? z']);
  await g.add(['.']);
  expect(await porcelain()).toEqual(['A  z']);
});
