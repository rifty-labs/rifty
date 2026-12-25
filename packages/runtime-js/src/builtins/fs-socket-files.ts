import type { SocketFiles } from '@riftydev/io';
import { VfsError, socketTarget } from '@riftydev/vfs/internal';
import { asked, followedPath, linked } from './fs-path.ts';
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
  at(path) {
    const { mode = 0, socket } = syncMirror().statSync(followedPath(path));
    if (!(mode & 0o200)) throw new VfsError('EACCES', path);
    return socket;
  },
  unlink(absolute) {
    try {
      linked().unlink(asked(absolute));
    } catch {} // Gone already, or a directory now.
  },
};
