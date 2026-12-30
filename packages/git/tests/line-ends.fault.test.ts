/** Faults of the reads that line ends ask for: a failing one, a lost object, and their number. */
import { VfsError } from '@riftydev/vfs';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { expect, it, vi } from 'vitest';
import { makeGit, vfsToGitFs } from '../src/index.ts';

const author = { name: 'T', email: 't@example.com', timestamp: 1600000000, timezoneOffset: 0 };

/** `autocrlf` on: without it nothing of this is asked for. */
async function seeded(autocrlf = true, text = 'one\n') {
  const disk = linkView(new MemoryFsSync());
  disk.mkdirSync('/r', {});
  const fs = vfsToGitFs(disk);
  const g = makeGit({ fs, dir: '/r' });
  const write = (path: string, data: string) => disk.writeFileSync(`/r/${path}`, Buffer.from(data));
  await g.init();
  await g.setConfig('user.name', 'T');
  await g.setConfig('user.email', 't@example.com');
  disk.mkdirSync('/r/d', {});
  for (const path of ['a', 'b', 'd/c']) write(path, text);
  await g.add('.');
  await g.commit({ author, message: 'seed' });
  if (autocrlf) await g.setConfig('core.autocrlf', 'true');
  return { disk, fs, g, write };
}

const VERBS = {
  add: (g: ReturnType<typeof makeGit>) => g.add('a'),
  status: (g: ReturnType<typeof makeGit>) => g.status(),
  diff: (g: ReturnType<typeof makeGit>) => g.diff(),
  'stash push': (g: ReturnType<typeof makeGit>) => g.stash('push'),
};

it.each(Object.entries(VERBS))(
  '[fault: quota-perm-fail] %s fails with the read of info/attributes, once',
  async (_, run) => {
    const { fs, g, write } = await seeded();
    // Of the size the index has: only the content tells.
    write('a', 'x\r\n\n');
    const failure = new VfsError('EIO', '/r/.git/info/attributes', 'read failed');
    const { stat } = fs.promises;
    const trap = vi.spyOn(fs.promises, 'stat').mockImplementation(async (path) => {
      if (path === failure.path) throw failure;
      return stat(path);
    });
    // vitest fails the run over a rejection nobody took.
    await expect(run(g)).rejects.toBe(failure);
    trap.mockRestore();
    expect((await g.status()).map(({ filepath }) => filepath)).toContain('a');
    expect(await g.stash('list')).toHaveLength(0);
  },
);

it('[fault: torn-state] a lost object of the index does not stop add, as in git', async () => {
  const { disk, g, write } = await seeded();
  const oid = await g.hashBlob('one\n');
  disk.rmSync(`/r/.git/objects/${oid.slice(0, 2)}/${oid.slice(2)}`, {});
  write('a', 'edit\r\n');
  await g.add('a');
  expect(await g.show(':a')).toMatchObject({ content: new TextEncoder().encode('edit\n') });
});

it('[fault: torn-state] a gitdir inside the worktree is read as it is', async () => {
  const { disk, g, write } = await seeded();
  disk.renameSync('/r/.git', '/r/meta');
  write('.git', 'gitdir: meta\n');
  write('.gitattributes', '* text\n');
  // CR LF in the index, as the seconds of an mtime.
  disk.utimes('/r/a', 0x0d0a0102 * 1000, 0x0d0a0102 * 1000);
  await g.add('a');
  expect((await g.status()).map(({ filepath }) => filepath)).toContain('a');
});

const LF = 'edit\n';
const CRLF = 'edit\r\n';
/** What `verb` reads of the index and the config, and whether it looks for attributes. */
it.each([
  // Without `core.autocrlf`, as before line ends were converted, but for one read of the config: with
  // the first changed file that has CRLF, and with each stash.
  { on: false, text: LF, verb: 'add', index: 2, config: 2, attributes: false },
  { on: false, text: LF, verb: 'status', index: 1, config: 2, attributes: false },
  { on: false, text: LF, verb: 'diff', index: 1, config: 3, attributes: false },
  { on: false, text: LF, verb: 'stash push', index: 3, config: 9, attributes: false },
  { on: false, text: CRLF, verb: 'add', index: 2, config: 3, attributes: false },
  { on: false, text: CRLF, verb: 'status', index: 1, config: 3, attributes: false },
  { on: false, text: CRLF, verb: 'diff', index: 1, config: 4, attributes: false },
  { on: false, text: CRLF, verb: 'stash push', index: 3, config: 10, attributes: false },
  // With it: a stash looks up the attributes of the files it writes, in the index, then on the disk.
  { on: true, text: LF, verb: 'add', index: 2, config: 2, attributes: false },
  { on: true, text: LF, verb: 'status', index: 1, config: 2, attributes: false },
  { on: true, text: LF, verb: 'diff', index: 1, config: 3, attributes: false },
  { on: true, text: LF, verb: 'stash push', index: 4, config: 10, attributes: true },
] as const)('reads: autocrlf $on, $text, $verb', async (expected) => {
  const { fs, g, write } = await seeded(expected.on);
  write('a', expected.text);
  write('d/c', `more ${expected.text}`);
  const asked: string[] = [];
  const reads: string[] = [];
  const { readFile, stat, lstat } = fs.promises;
  const traps = [
    vi.spyOn(fs.promises, 'readFile').mockImplementation(async (path, options) => {
      reads.push(path);
      return readFile(path, options);
    }),
    vi.spyOn(fs.promises, 'stat').mockImplementation(async (path) => {
      asked.push(path);
      return stat(path);
    }),
    vi.spyOn(fs.promises, 'lstat').mockImplementation(async (path) => {
      asked.push(path);
      return lstat(path);
    }),
  ];
  await VERBS[expected.verb](g);
  for (const trap of traps) trap.mockRestore();
  const times = (name: string) => reads.filter((path) => path === `/r/.git/${name}`).length;
  expect({
    index: times('index'),
    config: times('config'),
    attributes: asked.some((path) => path.endsWith('attributes')),
  }).toEqual({ index: expected.index, config: expected.config, attributes: expected.attributes });
});
