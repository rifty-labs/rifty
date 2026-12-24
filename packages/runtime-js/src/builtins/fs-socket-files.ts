import type { SocketFiles } from '@riftydev/io';
import { VfsError, socketTarget } from '@riftydev/vfs/internal';
import { asked, resolvePath } from './fs-path.ts';
import { syncMirror } from './fs-sync-mirror.ts';
import { masked } from './process-umask.ts';

export const fsSocketFiles: SocketFiles = {
  bind(path, id, { readable, writable }) {
    const { entry, slashed } = asked(path);
    if (slashed) throw new VfsError('ENOENT', entry);
    // libuv's chmod of `readableAll`/`writableAll` comes after the bind, past the umask.
    const mode = masked(0o777) | (readable ? 0o444 : 0) | (writable ? 0o222 : 0);
    syncMirror().symlinkSync(socketTarget(id, mode), entry);
    return entry;
  },
  at: (path) => syncMirror().statSync(resolvePath(path)).socket,
  unlink(absolute) {
    try {
      syncMirror().rmSync(absolute, {});
    } catch {} // Gone already, or no directory any more.
  },
};
