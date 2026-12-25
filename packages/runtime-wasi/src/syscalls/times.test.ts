import { MemoryFsSync, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  E_INVAL,
  FSTFLAGS_ATIM,
  FSTFLAGS_ATIM_NOW,
  FSTFLAGS_MTIM,
  FSTFLAGS_MTIM_NOW,
} from './shared.ts';
import { setTimes } from './times.ts';

/** Node 24.16.0's answers (it then aborts at exit); what works is parity `wasi/filestat-set-times`. */
describe('*_filestat_set_times refuses', () => {
  const fs = new MemoryFsSync();
  beforeEach(() => {
    setSyncMirror(fs);
    fs.writeFileSync('/f', new Uint8Array(1));
    fs.utimes('/f', 1, 2);
  });
  afterEach(() => resetSyncMirror());

  it.each([
    ['atim given and now', FSTFLAGS_ATIM | FSTFLAGS_ATIM_NOW],
    ['mtim given and now', FSTFLAGS_MTIM | FSTFLAGS_MTIM_NOW],
    ['an unknown flag', 16 | FSTFLAGS_MTIM],
  ])('%s, and changes nothing', (_, flags) => {
    expect(setTimes('/f', false, 5n, 6n, flags)).toBe(E_INVAL);
    expect(fs.statSync('/f').mtime).toBe(2);
  });
});
