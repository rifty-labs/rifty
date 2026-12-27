/**
 * Path-resolving WASI preview1 syscalls.
 *
 * All path-relative calls resolve against the base fd through {@link resolveAt} (links followed
 * physically, held inside the base directory) and consult the shared sync VFS mirror (ADR-0014 —
 * `@riftydev/vfs` owns the mirror).
 *
 * Grouped by behaviour:
 *   - `path_open` — open/create a file, granting a (possibly restricted)
 *     rights bag on the returned fd. Rights are clamped against the parent
 *     dir fd's rights so capability handoff downgrades only.
 *   - `path_filestat_get`, `path_filestat_set_times` — stat family.
 *   - `path_create_directory`, `path_unlink_file`, `path_remove_directory`,
 *     `path_rename` — mutating ops; none follows a final link (Linux).
 *   - `path_readlink`, `path_symlink` — symbolic links (ADR-0596). `path_link` is `E_PERM`, as
 *     link(2) on a filesystem without hard links; across two mounts `E_XDEV`.
 *
 * Re-exports {@link errToWasiErrno} for the test suite.
 */
import { askedPath, hardLink, linkView, syncMirror } from '@riftydev/vfs/internal';
import { resolveAt } from './path-resolve.ts';
import {
  E_BADF,
  E_EXIST,
  E_FAULT,
  E_INVAL,
  E_ISDIR,
  E_NOBUFS,
  E_NOENT,
  E_NOTCAPABLE,
  E_NOTDIR,
  E_PERM,
  E_SUCCESS,
  LOOKUPFLAGS_SYMLINK_FOLLOW,
  OFLAGS_CREAT,
  OFLAGS_DIRECTORY,
  OFLAGS_EXCL,
  OFLAGS_TRUNC,
  RIGHTS_DIR_BASE,
  RIGHTS_FILE_BASE,
  RIGHTS_PATH_CREATE_DIRECTORY,
  RIGHTS_PATH_CREATE_FILE,
  RIGHTS_PATH_FILESTAT_GET,
  RIGHTS_PATH_FILESTAT_SET_SIZE,
  RIGHTS_PATH_FILESTAT_SET_TIMES,
  RIGHTS_PATH_LINK_SOURCE,
  RIGHTS_PATH_LINK_TARGET,
  RIGHTS_PATH_OPEN,
  RIGHTS_PATH_READLINK,
  RIGHTS_PATH_REMOVE_DIRECTORY,
  RIGHTS_PATH_RENAME_SOURCE,
  RIGHTS_PATH_RENAME_TARGET,
  RIGHTS_PATH_SYMLINK,
  RIGHTS_PATH_UNLINK_FILE,
  type WasiCtx,
  enc,
  errToWasiErrno,
  filetypeOf,
  readText,
  resolveDirFd,
} from './shared.ts';
import { setTimes } from './times.ts';

export { errToWasiErrno } from './shared.ts';

export function pathSyscalls(ctx: WasiCtx): WebAssembly.ModuleImports {
  return {
    path_open: (
      fd: number,
      dirflags: number,
      pathPtr: number,
      pathLen: number,
      oflags: number,
      fsRightsBase: bigint,
      fsRightsInheriting: bigint,
      fdflags: number,
      outFd: number,
    ) => {
      const base = ctx.fds.get(resolveDirFd(ctx, fd));
      if (!base || base.type !== 'dir' || !base.path) return E_BADF;
      // WASI preview1: rights on a `path_open`ed fd are clamped by the parent
      // dir fd's `rights_inheriting` set, not its `rights` set (parent's own
      // rights authorise the open; inheriting decides what the *child* holds).
      // `undefined` = default-permissive (preopens, stdio) — same set
      // `fd_fdstat_get` reports for dir fds.
      const parentInheriting = base.rightsInheriting ?? RIGHTS_DIR_BASE | RIGHTS_FILE_BASE;
      const wantCreate = (oflags & OFLAGS_CREAT) !== 0;
      const wantExclusive = (oflags & OFLAGS_EXCL) !== 0;
      const wantTruncate = (oflags & OFLAGS_TRUNC) !== 0;
      const wantDirectory = (oflags & OFLAGS_DIRECTORY) !== 0;
      const follow = (dirflags & LOOKUPFLAGS_SYMLINK_FOLLOW) !== 0;
      const rights =
        RIGHTS_PATH_OPEN |
        (wantCreate ? RIGHTS_PATH_CREATE_FILE : 0n) |
        (wantTruncate ? RIGHTS_PATH_FILESTAT_SET_SIZE : 0n);
      const at = resolveAt(ctx, fd, pathPtr, pathLen, follow, rights);
      if (!at.ok) return at.rc;
      // A final link left to open(2) (uvwasi passes no O_NOFOLLOW): followed, except that
      // O_CREAT|O_EXCL meets it as an entry, a dangling one too (EEXIST).
      // open(2): O_CREAT with O_DIRECTORY is EINVAL (Linux ≥ 6.4), before anything at the path.
      if (wantCreate && wantDirectory) return E_INVAL;
      if (at.link && wantCreate && wantExclusive) return E_EXIST;
      const mirror = syncMirror();
      // A dangling final link with O_CREAT: the VFS writes through it, creating its target (open(2)).
      const fullPath = at.path;

      // Directory open (ADR-0049). A guest opening its cwd (`path_open(".",
      // O_DIRECTORY)`) or any subdir needs a *directory* fd to `fd_readdir` /
      // resolve children against, not a file read. esbuild's Go/WASIp1 runtime
      // does this before resolving a relative entry point; without it
      // `path_open(".")` fell through to `readFileBytesSync` → `E_ISDIR`, so
      // esbuild reported "Cannot read directory". Stat first: if the target is
      // a dir (or the guest asked for one), hand back a `dir` fd. Real
      // toolchains never combine O_CREAT with O_DIRECTORY, so a missing dir is
      // plain `E_NOENT`.
      let isDir = wantDirectory;
      if (!isDir) {
        try {
          isDir = mirror.statSync(fullPath).isDirectory;
        } catch (err) {
          const code = errToWasiErrno(err);
          // ENOENT here just means "not an existing directory"; fall through
          // to the file path which re-resolves create/exist semantics.
          if (code !== E_NOENT) return code;
        }
      }
      if (isDir) {
        try {
          if (!mirror.statSync(fullPath).isDirectory) return E_NOTDIR;
        } catch (err) {
          return errToWasiErrno(err);
        }
        // open(2) on an existing directory: O_CREAT|O_EXCL EEXIST, O_CREAT or O_TRUNC EISDIR.
        if (wantCreate) return wantExclusive ? E_EXIST : E_ISDIR;
        if (wantTruncate) return E_ISDIR;
        const dirFd = ctx.nextFd.value++;
        ctx.fds.set(dirFd, {
          type: 'dir',
          // uvwasi keeps the path as written: a link in it re-pointed later moves what the fd names.
          path: fullPath,
          // As a file's below: what was asked (0n: all), clamped to the parent's inheriting set.
          rights: (fsRightsBase || RIGHTS_DIR_BASE) & RIGHTS_DIR_BASE & parentInheriting,
          rightsInheriting:
            (fsRightsInheriting || RIGHTS_DIR_BASE | RIGHTS_FILE_BASE) & parentInheriting,
        });
        ctx.view().setUint32(outFd, dirFd, true);
        return E_SUCCESS;
      }

      let data: Uint8Array;
      let existed: boolean;
      try {
        data = mirror.readFileBytesSync(fullPath) as Uint8Array;
        existed = true;
      } catch (err) {
        const code = errToWasiErrno(err);
        if (code !== E_NOENT) return code;
        existed = false;
        data = new Uint8Array(0);
      }

      // O_EXCL alone has no effect; only meaningful in combination with O_CREAT.
      if (wantCreate && wantExclusive && existed) return E_EXIST;
      if (!wantCreate && !existed) return E_NOENT;
      if (wantTruncate && existed) data = new Uint8Array(0);

      // Write the empty buffer through the mirror so a freshly-created file is
      // visible to subsequent path_open/stat calls.
      if (wantCreate && !existed) {
        try {
          mirror.writeFileSync(fullPath, data);
        } catch (err) {
          return errToWasiErrno(err);
        }
      } else if (wantTruncate && existed) {
        try {
          mirror.writeFileSync(fullPath, data);
        } catch (err) {
          return errToWasiErrno(err);
        }
      }

      // WASI spec: zero rights means "do not restrict" — every real toolchain
      // (esbuild, tsc) does this. Upper-bound by the parent's inheriting set
      // (RIGHTS_FILE_BASE for default-permissive preopens); for restricted
      // opens, intersect so a child can never elevate above its parent fd. Per
      // WASI preview1 spec both bitsets are upper-bounded by the parent fd.
      const requestedBase = fsRightsBase === 0n ? RIGHTS_FILE_BASE : fsRightsBase;
      const grantedRights = requestedBase & parentInheriting;
      const requestedInheriting = fsRightsInheriting === 0n ? RIGHTS_FILE_BASE : fsRightsInheriting;
      const grantedInheriting = requestedInheriting & parentInheriting;

      let real: string;
      try {
        // Links on the way resolved: the fd keeps the file it opened.
        real = mirror.realpathSync(fullPath);
      } catch (err) {
        return errToWasiErrno(err);
      }
      const newFd = ctx.nextFd.value++;
      ctx.fds.set(newFd, {
        type: 'file',
        path: real,
        data,
        cursor: 0,
        fdflags,
        rights: grantedRights,
        rightsInheriting: grantedInheriting,
      });
      ctx.view().setUint32(outFd, newFd, true);
      return E_SUCCESS;
    },
    path_filestat_get: (
      fd: number,
      flags: number,
      pathPtr: number,
      pathLen: number,
      outBuf: number,
    ) => {
      const follow = (flags & LOOKUPFLAGS_SYMLINK_FOLLOW) !== 0;
      const at = resolveAt(ctx, fd, pathPtr, pathLen, follow, RIGHTS_PATH_FILESTAT_GET);
      if (!at.ok) return at.rc;
      try {
        // Not followed: the link itself (lstat — filetype 7, size = target bytes).
        const st = follow ? syncMirror().statSync(at.path) : syncMirror().lstatSync(at.path);
        // preview1 filestat: dev@0 ino@8 filetype@16 nlink@24 size@32 atim@40 mtim@48 ctim@56.
        const view = ctx.view();
        view.setBigUint64(outBuf, 0n, true);
        view.setBigUint64(outBuf + 8, 0n, true);
        view.setBigUint64(outBuf + 16, 0n, true);
        view.setUint8(outBuf + 16, filetypeOf(st));
        view.setBigUint64(outBuf + 24, BigInt(st.nlink ?? 1), true);
        view.setBigUint64(outBuf + 32, BigInt(st.size ?? 0), true);
        view.setBigUint64(outBuf + 40, 0n, true);
        view.setBigUint64(outBuf + 48, BigInt(Math.trunc((st.mtime ?? 0) * 1_000_000)), true);
        view.setBigUint64(outBuf + 56, 0n, true);
        return E_SUCCESS;
      } catch (err) {
        return errToWasiErrno(err);
      }
    },
    path_filestat_set_times: (
      fd: number,
      flags: number,
      pathPtr: number,
      pathLen: number,
      atim: bigint,
      mtim: bigint,
      fstFlags: number,
    ) => {
      const follow = (flags & LOOKUPFLAGS_SYMLINK_FOLLOW) !== 0;
      const at = resolveAt(ctx, fd, pathPtr, pathLen, follow, RIGHTS_PATH_FILESTAT_SET_TIMES);
      return at.ok ? setTimes(at.path, follow, atim, mtim, fstFlags) : at.rc;
    },
    path_create_directory: (fd: number, pathPtr: number, pathLen: number) => {
      const at = resolveAt(ctx, fd, pathPtr, pathLen, false, RIGHTS_PATH_CREATE_DIRECTORY);
      if (!at.ok) return at.rc;
      try {
        // WASI `path_create_directory` does NOT imply recursive; `recursive:
        // false` lets the backend report `EEXIST` for an existing name, a link included.
        syncMirror().mkdirSync(at.path, { recursive: false });
        return E_SUCCESS;
      } catch (err) {
        return errToWasiErrno(err);
      }
    },
    path_unlink_file: (fd: number, pathPtr: number, pathLen: number) => {
      const at = resolveAt(ctx, fd, pathPtr, pathLen, false, RIGHTS_PATH_UNLINK_FILE);
      if (!at.ok) return at.rc;
      const mirror = syncMirror();
      try {
        // lstat: a link (to a directory too) is unlinked itself, never what it names.
        if (mirror.lstatSync(at.path).isDirectory) return E_ISDIR;
        mirror.rmSync(at.path, {});
        return E_SUCCESS;
      } catch (err) {
        return errToWasiErrno(err);
      }
    },
    path_remove_directory: (fd: number, pathPtr: number, pathLen: number) => {
      const at = resolveAt(ctx, fd, pathPtr, pathLen, false, RIGHTS_PATH_REMOVE_DIRECTORY);
      if (!at.ok) return at.rc;
      const mirror = syncMirror();
      try {
        // A link to a directory is not one: rmdir(2) ENOTDIR (probed).
        if (!mirror.lstatSync(at.path).isDirectory) return E_NOTDIR;
        // Non-empty dirs raise `VfsError('ENOTEMPTY')` from the backend
        // (Node parity, ADR-0037 follow-up); `errToWasiErrno` maps that to
        // `E_NOTEMPTY` automatically — no hand-rolled probe needed.
        mirror.rmSync(at.path, {});
        return E_SUCCESS;
      } catch (err) {
        return errToWasiErrno(err);
      }
    },
    path_rename: (
      oldFd: number,
      oldPtr: number,
      oldLen: number,
      newFd: number,
      newPtr: number,
      newLen: number,
    ) => {
      const src = resolveAt(ctx, oldFd, oldPtr, oldLen, false, RIGHTS_PATH_RENAME_SOURCE);
      if (!src.ok) return src.rc;
      const dst = resolveAt(ctx, newFd, newPtr, newLen, false, RIGHTS_PATH_RENAME_TARGET);
      if (!dst.ok) return dst.rc;
      try {
        // rename(2): the names move — a link stays a link, a directory moves whole.
        syncMirror().renameSync(src.path, dst.path);
        return E_SUCCESS;
      } catch (err) {
        return errToWasiErrno(err);
      }
    },
    path_readlink: (
      fd: number,
      pathPtr: number,
      pathLen: number,
      bufPtr: number,
      bufLen: number,
      bufUsed: number,
    ) => {
      const at = resolveAt(ctx, fd, pathPtr, pathLen, false, RIGHTS_PATH_READLINK);
      if (!at.ok) return at.rc;
      try {
        const target = enc.encode(syncMirror().readlinkSync(at.path));
        // uvwasi keeps a byte for its NUL: a target of `buf_len` bytes or more is ENOBUFS.
        if (target.length >= bufLen >>> 0) return E_NOBUFS;
        const used = target.length;
        const bytes = ctx.bytes();
        if (bufPtr + used > bytes.length) return E_FAULT;
        bytes.set(target.subarray(0, used), bufPtr);
        ctx.view().setUint32(bufUsed, used, true);
        return E_SUCCESS;
      } catch (err) {
        return errToWasiErrno(err);
      }
    },
    path_link: (
      oldFd: number,
      oldFlags: number,
      oldPtr: number,
      oldLen: number,
      newFd: number,
      newPtr: number,
      newLen: number,
    ) => {
      const follow = (oldFlags & LOOKUPFLAGS_SYMLINK_FOLLOW) !== 0;
      const src = resolveAt(ctx, oldFd, oldPtr, oldLen, follow, RIGHTS_PATH_LINK_SOURCE);
      if (!src.ok) return src.rc;
      const dst = resolveAt(ctx, newFd, newPtr, newLen, false, RIGHTS_PATH_LINK_TARGET);
      if (!dst.ok) return dst.rc;
      try {
        return hardLink(linkView(syncMirror()), askedPath(src.path, '/'), askedPath(dst.path, '/'));
      } catch (err) {
        return errToWasiErrno(err);
      }
    },
    path_symlink: (oldPtr: number, oldLen: number, fd: number, newPtr: number, newLen: number) => {
      const target = readText(ctx, oldPtr, oldLen);
      // uvwasi (path-uvwasi.test.ts): absolute target EPERM, empty EINVAL, a target climbing
      // above its own start (read alone, lexically) refused, wherever the link lands.
      if (target.startsWith('/')) return E_PERM;
      if (target === '') return E_INVAL;
      let depth = 0;
      for (const segment of target.split('/')) {
        if (segment === '..') depth--;
        else if (segment !== '' && segment !== '.') depth++;
        if (depth < 0) return E_NOTCAPABLE;
      }
      const at = resolveAt(ctx, fd, newPtr, newLen, false, RIGHTS_PATH_SYMLINK);
      if (!at.ok) return at.rc;
      try {
        syncMirror().symlinkSync(target, at.path);
        return E_SUCCESS;
      } catch (err) {
        return errToWasiErrno(err);
      }
    },
  };
}
