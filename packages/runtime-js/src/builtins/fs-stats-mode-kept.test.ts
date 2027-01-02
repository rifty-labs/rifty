/** `FsStat.modeKept` is the store's word to rifty's shell (B39): no `node:fs` answer carries it. */
import { OpfsFsSync } from '@riftydev/vfs';
import { resetSyncMirror, setSyncMirror, syncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it, vi } from 'vitest';
import fs from './fs.ts';

afterEach(() => {
  vi.restoreAllMocks();
  resetSyncMirror();
});

it('no Stats and no Dirent of the OPFS per-file layout has it', async () => {
  // The realm's reading: Node has no OPFS.
  vi.spyOn(OpfsFsSync, 'isSupported').mockReturnValue(true);
  setSyncMirror(new OpfsFsSync({} as FileSystemDirectoryHandle));
  const node = fs as unknown as typeof import('node:fs');
  node.mkdirSync('/d');
  node.writeFileSync('/d/f', 'x');
  expect(syncMirror().statSync('/d/f').modeKept).toBe(false);

  const fd = node.openSync('/d/f', 'r');
  const handle = await node.promises.open('/d/f', 'r');
  const back = <T>(call: (done: (error: unknown, value: T) => void) => void) =>
    new Promise<T>((resolve, reject) =>
      call((error, value) => (error ? reject(error) : resolve(value))),
    );
  const answers: Record<string, object> = {
    statSync: node.statSync('/d/f'),
    'statSync of a directory': node.statSync('/d'),
    'statSync, bigint': node.statSync('/d/f', { bigint: true }),
    lstatSync: node.lstatSync('/d/f'),
    fstatSync: node.fstatSync(fd),
    stat: await back((done) => node.stat('/d/f', done)),
    lstat: await back((done) => node.lstat('/d/f', done)),
    fstat: await back((done) => node.fstat(fd, done)),
    'promises.stat': await node.promises.stat('/d/f'),
    'promises.lstat': await node.promises.lstat('/d/f'),
    'FileHandle.stat': await handle.stat(),
    readdirSync: node.readdirSync('/d', { withFileTypes: true })[0]!,
    'promises.readdir': (await node.promises.readdir('/d', { withFileTypes: true }))[0]!,
  };
  node.closeSync(fd);
  await handle.close();
  for (const [call, answer] of Object.entries(answers)) {
    expect.soft('modeKept' in answer, call).toBe(false);
    expect
      .soft(
        JSON.stringify(answer, (_, v) => (typeof v === 'bigint' ? 0 : v)),
        call,
      )
      .not.toContain('modeKept');
  }
});
