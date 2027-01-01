import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { Shell } from '../src/index.ts';

it.each(['mktemp', 'mktemp -d'])(
  '%s retries a name taken during admission, including a dangling symlink',
  async (line) => {
    const fs = linkView(new MemoryFsSync());
    fs.mkdirSync('/tmp', {});
    let taken = '';
    const shell = new Shell({
      fileSystem: fs,
      cwd: '/tmp',
      env: {},
      mutationGuard: (intents, apply) => {
        const intent = intents[0]!;
        if (!taken && 'path' in intent) {
          taken = intent.path;
          fs.symlinkSync('/absent', taken);
        }
        return apply();
      },
    });
    const result = await shell.run(line);
    expect(result).toMatchObject({ exitCode: 0, stderr: '' });
    const path = result.stdout.trim();
    expect(path).not.toBe(taken);
    expect(fs.statSync(path).isDirectory).toBe(line === 'mktemp -d');
    expect(fs.readlinkSync(taken)).toBe('/absent');
    expect(fs.existsSync('/absent')).toBe(false);
  },
);

it('ln -sf keeps both existing files if another writer wins the staging name', async () => {
  const fs = linkView(new MemoryFsSync());
  fs.writeFileSync('/old', Buffer.from('old'));
  let taken = '';
  const shell = new Shell({
    fileSystem: fs,
    cwd: '/',
    env: {},
    mutationGuard: (intents, apply) => {
      for (const intent of intents)
        if (intent.kind === 'rename') {
          taken = intent.sourcePath;
          fs.writeFileSync(taken, Buffer.from('other'));
        }
      return apply();
    },
  });
  const result = await shell.run('ln -sf new old');
  expect(result.exitCode).toBe(1);
  expect(Buffer.from(fs.readFileBytesSync('/old')).toString()).toBe('old');
  expect(Buffer.from(fs.readFileBytesSync(taken)).toString()).toBe('other');
});
