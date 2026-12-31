import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs, resetSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import { makeGit, symbolicRef, vfsToGitFs } from '../src/index.ts';

afterEach(() => resetSyncMirror());

// `/r/l/.git` is a link to the file; git adds `core.worktree` there.
it.each(['/r/d', '/r/d/', '/r/d/.', '/r/x/../d', '/r/l'])(
  'init of %s leaves the repository its .git file names',
  async (dir) => {
    installMemoryFs();
    const disk = syncMirror();
    const write = (path: string, text: string) =>
      disk.writeFileSync(path, new TextEncoder().encode(text));
    for (const path of ['/r/d', '/r/x', '/r/l', '/meta']) disk.mkdirSync(path, { recursive: true });
    write('/r/d/.git', 'gitdir: ../../meta\n');
    disk.symlinkSync('../d/.git', '/r/l/.git');
    write('/meta/HEAD', 'ref: refs/heads/topic\n');
    await makeGit({ fs: vfsToGitFs(disk), dir }).init();
    expect(disk.readdirSync('/meta').map(({ name }) => name)).toEqual(['HEAD']);
    expect(new TextDecoder().decode(disk.readFileBytesSync('/meta/HEAD'))).toBe(
      'ref: refs/heads/topic\n',
    );
  },
);

it('init again leaves the config, by a link and `..` too', async () => {
  installMemoryFs();
  const disk = syncMirror();
  const git = (dir: string) => makeGit({ fs: vfsToGitFs(disk), dir });
  disk.mkdirSync('/r/lib/deep', { recursive: true });
  await git('/r').init();
  disk.writeFileSync('/r/lib/.git', new TextEncoder().encode('gitdir: ../.git/modules/lib\n'));
  disk.symlinkSync('lib/deep', '/r/via');
  await git('/r').setConfig('core.ignorecase', 'true');
  for (const dir of ['/r', '/r/via/..']) {
    await git(dir).init();
    expect(await git('/r').getConfig('core.ignorecase'), dir).toBe('true');
  }
});

it.each(['/meta', '../../meta'])('symbolicRef by a .git file that names %s', async (target) => {
  installMemoryFs();
  const disk = syncMirror();
  const write = (path: string, text: string) =>
    disk.writeFileSync(path, new TextEncoder().encode(text));
  for (const path of ['/r/d', '/meta']) disk.mkdirSync(path, { recursive: true });
  write('/r/d/.git', `gitdir: ${target}\n`);
  write('/meta/HEAD', 'ref: refs/heads/topic\n');
  const repo = { fs: vfsToGitFs(disk), dir: '/r/d' };
  expect(await symbolicRef(repo, 'HEAD', false)).toBe('refs/heads/topic');
  expect(await symbolicRef(repo, 'HEAD', true)).toBe('topic');
});
