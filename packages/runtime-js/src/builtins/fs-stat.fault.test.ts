import { VfsError } from '@riftydev/vfs';
import {
  MemoryFsSync,
  linkView,
  resetSyncMirror,
  setSyncMirror,
  socketTarget,
} from '@riftydev/vfs/internal';
import { afterEach, expect, it, vi } from 'vitest';
import { statSync } from './fs.ts';

afterEach(() => resetSyncMirror());

it('deep statSync probes need only metadata, including through links', () => {
  const view = linkView(new MemoryFsSync());
  setSyncMirror(view);
  const dir = '/work/projects/alpha/packages/one/src/components/accounts/pages';
  view.mkdirSync(dir, { recursive: true });
  view.writeFileSync(`${dir}/file`, Uint8Array.of(1));
  view.symlinkSync(socketTarget('realm.1', 0o755), `${dir}/socket`);
  view.symlinkSync(dir, '/alias');
  view.symlinkSync('loop', '/loop');
  const real = vi.spyOn(view, 'statReal');
  const options = { throwIfNoEntry: false };
  expect(statSync(`${dir}/file`, options)?.size).toBe(1);
  expect(statSync(`${dir}/missing`, options)).toBeUndefined();
  expect(statSync('/alias/socket', options)?.isSocket()).toBe(true);
  expect(statSync('/alias/socket/', options)).toBeUndefined();
  expect(view.statSyncOrNull('/loop')).toBeNull();
  expect(() => statSync('/loop', options)).toThrow(
    expect.objectContaining({ code: 'ELOOP', syscall: 'stat', path: '/loop' }),
  );
  expect(real).not.toHaveBeenCalled();
});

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
