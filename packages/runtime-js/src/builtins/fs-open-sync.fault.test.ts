/** `O_SYNC` over a store that is durable only after an asynchronous drain, and one whose save fails. */
import { VfsError } from '@riftydev/vfs';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { MemoryFsSync, resetSyncMirror, setSyncMirror } from './fs-sync-mirror.ts';
import fs, { appendFileSync, openSync, readFileSync, writeFileSync, writeSync } from './fs.ts';

let answer: () => Promise<void> | undefined;
class Store extends MemoryFsSync {
  override openFileSync(...args: Parameters<MemoryFsSync['openFileSync']>) {
    const file = super.openFileSync(...args);
    file.syncFile = () => answer();
    return file;
  }
}
beforeEach(() => {
  answer = () => undefined;
  setSyncMirror(new Store());
});
afterEach(() => resetSyncMirror());

const SYNC_WRITE = fs.constants.O_SYNC | fs.constants.O_WRONLY | fs.constants.O_TRUNC;
const text = (path: string) => readFileSync(path, 'utf8');

it('a store durable only later: refused at the open, nothing written, emptied or made', async () => {
  answer = () => Promise.resolve();
  writeFileSync('/log', 'old|');
  const refused = 'fs.openSync.O_SYNC';
  expect(() => appendFileSync('/log', 'A', { flag: 'as' })).toThrow(refused);
  await expect(fs.promises.appendFile('/log', 'A', { flag: 'as' })).rejects.toThrow(refused);
  expect(() => writeFileSync('/log', 'A', { flag: SYNC_WRITE as never })).toThrow(refused);
  expect(() => openSync('/log', 'rs+')).toThrow(refused);
  expect(() => openSync('/none', 'as')).toThrow(refused);
  expect(fs.existsSync('/none')).toBe(false);
  // What a program does then writes once.
  appendFileSync('/log', 'A');
  expect(text('/log')).toBe('old|A');
  expect(openSync('/log', 'rs')).toBeGreaterThan(2);
});

it('a save that failed is the write’s EIO, and the fd stays where it was', () => {
  writeFileSync('/r', '------');
  const fd = openSync('/r', 'rs+');
  answer = () => {
    throw new VfsError('EIO', '/r');
  };
  expect(() => writeSync(fd, 'AB')).toThrow(
    expect.objectContaining({ code: 'EIO', syscall: 'write' }),
  );
  answer = () => undefined;
  expect(writeSync(fd, 'AB')).toBe(2);
  expect(text('/r')).toBe('AB----');
});
