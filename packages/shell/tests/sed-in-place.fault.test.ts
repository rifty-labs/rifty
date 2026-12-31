import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { Shell } from '../src/index.ts';

it('a competing entry blocks the temporary write before sed changes the source or its backup', async () => {
  const fs = linkView(new MemoryFsSync());
  fs.writeFileSync('/f', Buffer.from('original'));
  fs.writeFileSync('/f.bak', Buffer.from('previous'));
  let taken = '';
  const shell = new Shell({
    cwd: '/',
    fileSystem: fs,
    mutationGuard: (intents, apply) => {
      for (const intent of intents)
        if (intent.kind === 'write') {
          taken = intent.path;
          fs.symlinkSync('/f', taken);
        }
      return apply();
    },
  });
  const result = await shell.run('sed -i.bak s/original/new/ f');
  expect(result.exitCode).toBe(4);
  expect(result.stderr).toContain('File exists');
  expect(fs.readlinkSync(taken)).toBe('/f');
  expect(Buffer.from(fs.readFileBytesSync('/f')).toString()).toBe('original');
  expect(Buffer.from(fs.readFileBytesSync('/f.bak')).toString()).toBe('previous');
});

it('an edit cancelled during admission leaves neither a temporary file nor a backup', async () => {
  const fs = new MemoryFsSync();
  fs.loadFixture({ '/f': 'original' });
  const stop = new AbortController();
  const shell = new Shell({
    cwd: '/',
    fileSystem: fs,
    mutationGuard: (_, apply) => {
      stop.abort();
      return apply();
    },
  });
  const result = await shell.run('sed -i.bak s/original/new/ f', {
    signal: stop.signal,
    awaitAbortSettlement: true,
  });
  expect(result.exitCode).not.toBe(0);
  expect(fs.readdirSync('/').map((e) => e.name)).toEqual(['f']);
  expect(Buffer.from(fs.readFileBytesSync('/f')).toString()).toBe('original');
});

it('declares the entries under a linked parent, including a backup in another directory', async () => {
  const fs = new MemoryFsSync();
  fs.loadFixture({ '/real/package.json': 'old' });
  fs.mkdirSync('/backups/view', { recursive: true });
  fs.symlinkSync('real', '/view');
  fs.symlinkSync('backups', '/copies');
  const guarded = new Set<string>();
  const shell = new Shell({
    cwd: '/',
    fileSystem: fs,
    mutationGuard: (intents, apply) => {
      for (const intent of intents) {
        if ('path' in intent) guarded.add(intent.path);
        else {
          guarded.add(intent.sourcePath);
          guarded.add(intent.targetPath);
        }
      }
      return apply();
    },
  });
  const result = await shell.run("sed -i'copies/*' s/old/new/ view/package.json");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(guarded.has('/real/package.json')).toBe(true);
  expect(guarded.has('/backups/view/package.json')).toBe(true);
  expect(Buffer.from(fs.readFileBytesSync('/real/package.json')).toString()).toBe('new');
  expect(Buffer.from(fs.readFileBytesSync('/backups/view/package.json')).toString()).toBe('old');
});
