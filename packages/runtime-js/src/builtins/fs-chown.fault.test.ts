import { VfsError } from '@riftydev/vfs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, expect, it } from 'vitest';
import { installRuntimeJsFsHandlers } from '../ipc/fs-handlers.ts';
import { installTestSyncRpcFs } from '../ipc/sync-rpc-fs-test-api.ts';
import { chownSync } from './fs-members.ts';
import { resetSyncMirror, setSyncMirror } from './fs-sync-mirror.ts';
import { promises } from './fs.ts';
import { RIFTY_ACCOUNT } from './machine-identity.ts';

afterEach(() => resetSyncMirror());
const { uid, gid } = RIFTY_ACCOUNT;
it('never acknowledges a change of owner or group or alters mode on refusal', async () => {
  const fs = new MemoryFsSync();
  setSyncMirror(fs);
  fs.writeFileSync('/f', new Uint8Array(), 0o6755);
  expect(() => chownSync('/f', uid + 1, gid)).toThrow(/chown/);
  await expect(promises.chown('/f', uid, gid + 1)).rejects.toMatchObject({ feature: 'fs.chown' });
  expect(fs.statSync('/f').mode).toBe(0o6755);
});
it('updates ctime and reads and changes mode in one owner operation', () => {
  const fs = new MemoryFsSync();
  fs.writeFileSync('/f', new Uint8Array(), 0o6755);
  const times = { atimeMs: 1, mtimeMs: 2, ctimeMs: 3, birthtimeMs: 4 };
  fs.restoreStatSync('/f', times);
  const handlers = new Map<string, (payload: unknown) => unknown>();
  let permitted = true;
  installRuntimeJsFsHandlers(
    { register: (m: string, h: (p: unknown) => unknown) => handlers.set(m, h) } as never,
    () => fs,
    (intents, apply) => {
      expect(intents).toEqual([{ kind: 'chmod', path: '/f' }]);
      if (!permitted) throw new VfsError('EPERM', '/f');
      return apply();
    },
  );
  let calls = 0;
  installTestSyncRpcFs((method, payload) => {
    calls++;
    return handlers.get(method)!(payload);
  });
  chownSync('/f', uid, gid);
  expect(calls).toBe(1);
  const st = fs.statSync('/f');
  expect(st.mode).toBe(0o755);
  expect(st.metadata?.ctime).toBeGreaterThan(times.ctimeMs);
  expect(st.mtime).toBe(times.mtimeMs);
  permitted = false;
  fs.chmodSync('/f', 0o6755);
  expect(() => chownSync('/f', uid, gid)).toThrow(
    expect.objectContaining({ code: 'EPERM', syscall: 'chown', path: '/f' }),
  );
  expect(fs.statSync('/f').mode).toBe(0o6755);
});
