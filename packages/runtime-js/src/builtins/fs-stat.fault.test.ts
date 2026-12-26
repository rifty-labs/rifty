import { VfsError } from '@riftydev/vfs';
import { MemoryFsSync, linkView, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import { statSync } from './fs.ts';

afterEach(() => resetSyncMirror());

it('statSync preserves access denial while following a link on a nonthrowing probe', () => {
  const store = new MemoryFsSync();
  store.symlinkSync('/private', '/link');
  setSyncMirror(
    linkView(store, {
      realm: (path) => ({
        path,
        toStore(target) {
          if (target === '/private') throw new VfsError('EACCES', target);
          return target;
        },
      }),
    }),
  );
  expect(() => statSync('/link/file', { throwIfNoEntry: false })).toThrow(
    expect.objectContaining({ code: 'EACCES', errno: -13, syscall: 'stat', path: '/link/file' }),
  );
});
