/**
 * File-descriptor WASI preview1 syscalls.
 *
 * Primary calls: `fd_read`, `fd_write`, `fd_close`, `fd_seek`,
 * `fd_fdstat_get`, `fd_prestat_get`, `fd_prestat_dir_name`. Mutates the fd
 * table. Regular files use the VFS open file (ADR-0645).
 *
 * Auxiliary calls: `fd_fdstat_set_flags`, `fd_filestat_get`,
 * `fd_filestat_set_size`, `fd_pread`, `fd_pwrite`, `fd_readdir`,
 * `fd_filestat_set_times`, `fd_renumber`, `fd_tell`, plus the remaining
 * `E_NOSYS` / harmless-success stubs (`fd_advise`, `fd_allocate`,
 * `fd_datasync`, `fd_sync`, `fd_fdstat_set_rights`).
 */
import type { VfsDirent } from '@riftydev/vfs';
import { PartialWriteError, syncMirror } from '@riftydev/vfs/internal';
import {
  E_BADF,
  E_INVAL,
  E_ISDIR,
  E_NAMETOOLONG,
  E_NOSYS,
  E_NOTCAPABLE,
  E_NOTDIR,
  E_OVERFLOW,
  E_SUCCESS,
  FDFLAGS_APPEND,
  FILETYPE_DIRECTORY,
  FILETYPE_REGULAR_FILE,
  FILETYPE_UNKNOWN,
  type FileDescriptor,
  RIGHTS_DIR_BASE,
  RIGHTS_FD_FILESTAT_SET_SIZE,
  RIGHTS_FD_FILESTAT_SET_TIMES,
  RIGHTS_FD_READ,
  RIGHTS_FD_READDIR,
  RIGHTS_FD_SEEK,
  RIGHTS_FD_WRITE,
  RIGHTS_FILE_BASE,
  WHENCE_CUR,
  WHENCE_END,
  WHENCE_SET,
  type WasiCtx,
  enc,
  errToWasiErrno,
  filetypeOf,
  hasRight,
  inMemory,
} from './shared.ts';
import { setTimes } from './times.ts';

/** preview1 `dirent` header size (witx); the name follows it. */
const DIRENT_SIZE = 24;

function filetypeFor(entry: FileDescriptor): number {
  switch (entry.type) {
    case 'file':
      return FILETYPE_REGULAR_FILE;
    case 'dir':
      return FILETYPE_DIRECTORY;
    default:
      // stdio is a character device in real WASI, but shared.ts lacks
      // FILETYPE_CHARACTER_DEVICE; report unknown (guests rarely inspect this).
      return FILETYPE_UNKNOWN;
  }
}

function rightsFor(entry: FileDescriptor): { base: bigint; inheriting: bigint } {
  if (entry.type === 'dir') {
    return {
      base: entry.rights ?? RIGHTS_DIR_BASE,
      inheriting: entry.rightsInheriting ?? RIGHTS_DIR_BASE | RIGHTS_FILE_BASE,
    };
  }
  if (entry.type === 'file') {
    return { base: entry.rights ?? RIGHTS_FILE_BASE, inheriting: entry.rightsInheriting ?? 0n };
  }
  // stdio
  return { base: entry.rights ?? RIGHTS_FILE_BASE, inheriting: entry.rightsInheriting ?? 0n };
}

function toSafeNonNegativeNumber(value: bigint): number | null {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(value);
}

/** One store call for the whole vector. Validate before touching the file or the cursor. */
function fileIo(
  ctx: WasiCtx,
  entry: FileDescriptor & { type: 'file' },
  op: 'read' | 'write',
  iovs: number,
  count: number,
  result: number,
  offset?: bigint,
): number {
  const view = ctx.view();
  const bytes = ctx.bytes();
  if (!inMemory(bytes.length, iovs, 8 * count) || !inMemory(bytes.length, result, 4)) {
    return E_OVERFLOW;
  }

  const vectors: Uint8Array[] = [];
  let length = 0;
  for (let i = 0; i < count; i++) {
    const ptr = view.getUint32(iovs + i * 8, true);
    const len = view.getUint32(iovs + i * 8 + 4, true);
    if (!inMemory(bytes.length, ptr, len)) return E_OVERFLOW;
    // libuv reads at most IOV_MAX entries on Linux, but Node validates the whole table first.
    if (len === 0 || (op === 'read' && i >= 1024)) continue;
    vectors.push(bytes.subarray(ptr, ptr + len));
    length += len;
  }
  const right = op === 'write' ? RIGHTS_FD_WRITE : RIGHTS_FD_READ;
  if (!hasRight(entry, offset === undefined ? right : right | RIGHTS_FD_SEEK)) return E_NOTCAPABLE;
  const position = offset === undefined ? (entry.cursor ?? 0) : toSafeNonNegativeNumber(offset);
  if (position === null) return E_INVAL;
  if (length > 0xffffffff) return E_INVAL;
  try {
    if (length && op === 'write') {
      // Linux O_APPEND applies to pwrite too, but only write advances the cursor.
      const append = (entry.fdflags ?? 0) & FDFLAGS_APPEND;
      if (!append && !Number.isSafeInteger(position + length)) return E_INVAL;
      const data = vectors.length === 1 ? (vectors[0] as Uint8Array) : new Uint8Array(length);
      if (vectors.length > 1) {
        let at = 0;
        for (const v of vectors) {
          data.set(v, at);
          at += v.length;
        }
      }
      const end = entry.file.writeRangeSync(data, append ? null : position);
      if (offset === undefined) entry.cursor = end;
    } else if (length) {
      const data = entry.file.readRangeSync(position, length);
      let at = 0;
      for (const v of vectors) {
        if (at >= data.length) break;
        v.set(data.subarray(at, at + v.length));
        at += v.length;
      }
      length = data.length;
      if (offset === undefined) entry.cursor = position + length;
    }
  } catch (err) {
    if (op !== 'write' || !(err instanceof PartialWriteError)) return errToWasiErrno(err);
    length = err.bytesWritten;
    if (offset === undefined) entry.cursor = err.end;
  }
  view.setUint32(result, length, true);
  return E_SUCCESS;
}

export function fdSyscalls(ctx: WasiCtx): WebAssembly.ModuleImports {
  return {
    fd_write: (fd: number, iovs: number, iovsLen: number, nwritten: number) => {
      const fdEntry = ctx.fds.get(fd);
      if (!fdEntry) return E_BADF;
      // Non-writable fd types fail loudly (was: silent fake success counting bytes).
      if (fdEntry.type === 'dir') return E_ISDIR;
      if (fdEntry.type === 'stdin') return E_BADF;
      if (fdEntry.type === 'file') return fileIo(ctx, fdEntry, 'write', iovs, iovsLen, nwritten);
      const view = ctx.view();
      const bytes = ctx.bytes();
      let written = 0;
      for (let i = 0; i < iovsLen; i++) {
        const ptr = view.getUint32(iovs + i * 8, true);
        const len = view.getUint32(iovs + i * 8 + 4, true);
        const slice = bytes.subarray(ptr, ptr + len);
        // A copy: the guest may reuse its buffer, and shared memory must not leak out.
        const errno = ctx.stdio.write(fdEntry.type === 'stdout' ? 1 : 2, slice.slice());
        if (errno !== E_SUCCESS) {
          if (written > 0) break; // POSIX writev: the bytes already written are the result
          return errno;
        }
        written += slice.length;
      }
      view.setUint32(nwritten, written, true);
      return E_SUCCESS;
    },
    fd_read: (fd: number, iovs: number, iovsLen: number, nread: number) => {
      const fdEntry = ctx.fds.get(fd);
      // Guests rely on E_BADF to detect mis-tracked fds; E_SUCCESS + 0 bytes masks bugs.
      if (!fdEntry) return E_BADF;
      // Stdin from `ctx.stdio.read`. Residual buffer on the fd entry delivers a chunk
      // larger than the guest's iovec across reads; an empty chunk = EOF. Pull only
      // while nothing is read yet, for all iovecs at once: POSIX readv fills them
      // from what is available, and a blocking source must not wait for more once
      // bytes are in hand.
      if (fdEntry.type === 'stdin') {
        const view = ctx.view();
        const bytes = ctx.bytes();
        let residual = fdEntry.data ?? new Uint8Array(0);
        let cursor = fdEntry.cursor ?? 0;
        let readTotal = 0;
        let capacity = 0;
        for (let i = 0; i < iovsLen; i++) capacity += view.getUint32(iovs + i * 8 + 4, true);
        for (let i = 0; i < iovsLen; i++) {
          const ptr = view.getUint32(iovs + i * 8, true);
          const len = view.getUint32(iovs + i * 8 + 4, true);
          if (len === 0) continue;
          if (cursor >= residual.length) {
            if (readTotal > 0) break;
            // Nothing read yet: every earlier iovec was empty, so this is the whole capacity.
            const next = ctx.stdio.read(capacity);
            if (typeof next === 'number') return next;
            if (next.length === 0) break; // EOF
            residual = next;
            cursor = 0;
          }
          const take = Math.min(len, residual.length - cursor);
          bytes.set(residual.subarray(cursor, cursor + take), ptr);
          cursor += take;
          readTotal += take;
        }
        fdEntry.data = residual;
        fdEntry.cursor = cursor;
        view.setUint32(nread, readTotal, true);
        return E_SUCCESS;
      }
      // stdout/stderr are write-only.
      if (fdEntry.type !== 'file') return E_BADF;
      return fileIo(ctx, fdEntry, 'read', iovs, iovsLen, nread);
    },
    fd_close: (fd: number) => {
      const entry = ctx.fds.get(fd);
      if (!entry) return E_BADF;
      if (entry.type === 'file') entry.file.closeSync();
      else if (fd <= 2) return E_SUCCESS;
      ctx.fds.delete(fd);
      return E_SUCCESS;
    },
    fd_seek: (fd: number, offset: bigint, whence: number, newOffset: number) => {
      const fdEntry = ctx.fds.get(fd);
      if (!fdEntry || fdEntry.type !== 'file') return E_BADF;
      const view = ctx.view();
      if (!inMemory(view.byteLength, newOffset, 8)) return E_OVERFLOW;
      if (!hasRight(fdEntry, RIGHTS_FD_SEEK)) return E_NOTCAPABLE;
      if (whence !== WHENCE_SET && whence !== WHENCE_CUR && whence !== WHENCE_END) {
        return E_INVAL;
      }
      const cur = fdEntry.cursor ?? 0;
      const offsetNum = toSafeNonNegativeNumber(offset < 0n ? -offset : offset);
      if (offsetNum === null) return E_INVAL;
      let next: number;
      if (whence === WHENCE_SET) {
        if (offset < 0n) return E_INVAL;
        next = offsetNum;
      } else if (whence === WHENCE_CUR) {
        next = offset < 0n ? cur - offsetNum : cur + offsetNum;
        if (next < 0) return E_INVAL;
      } else {
        let size: number;
        try {
          size = fdEntry.file.statSync().size ?? 0;
        } catch (err) {
          return errToWasiErrno(err);
        }
        next = offset < 0n ? size - offsetNum : size + offsetNum;
        if (next < 0) return E_INVAL;
      }
      if (!Number.isSafeInteger(next)) return E_INVAL;
      view.setBigUint64(newOffset, BigInt(next), true);
      fdEntry.cursor = next;
      return E_SUCCESS;
    },
    fd_fdstat_get: (fd: number, outPtr: number) => {
      const entry = ctx.fds.get(fd);
      if (!entry) return E_BADF;
      const view = ctx.view();
      if (!inMemory(view.byteLength, outPtr, 24)) return E_OVERFLOW;
      // preview1 fdstat layout (24 bytes total):
      //   0: fs_filetype (u8)
      //   1: padding (1 byte)
      //   2: fs_flags (u16)
      //   4: padding (4 bytes)
      //   8: fs_rights_base (u64)
      //  16: fs_rights_inheriting (u64)
      view.setUint8(outPtr, filetypeFor(entry));
      view.setUint8(outPtr + 1, 0);
      view.setUint16(outPtr + 2, entry.fdflags ?? 0, true);
      view.setUint32(outPtr + 4, 0, true);
      const { base, inheriting } = rightsFor(entry);
      view.setBigUint64(outPtr + 8, base, true);
      view.setBigUint64(outPtr + 16, inheriting, true);
      return E_SUCCESS;
    },
    fd_prestat_get: (fd: number, outPtr: number) => {
      const entry = ctx.fds.get(fd);
      if (!entry || !entry.isPreopen || !entry.preopenName) return E_BADF;
      const view = ctx.view();
      view.setUint8(outPtr, 0); // PREOPEN_TYPE_DIR
      view.setUint32(outPtr + 4, enc.encode(entry.preopenName).length, true);
      return E_SUCCESS;
    },
    fd_prestat_dir_name: (fd: number, ptr: number, len: number) => {
      const entry = ctx.fds.get(fd);
      if (!entry || !entry.preopenName) return E_BADF;
      const name = enc.encode(entry.preopenName);
      if (name.length > len) return E_NAMETOOLONG;
      ctx.bytes().set(name, ptr);
      return E_SUCCESS;
    },
    fd_fdstat_set_flags: (fd: number, flags: number) => {
      const entry = ctx.fds.get(fd);
      if (!entry) return E_BADF;
      entry.fdflags = flags;
      return E_SUCCESS;
    },
    // No per-fd rights downgrade: rights live on the FileDescriptor, checked at
    // use. E_NOSYS lets guests that branch on this fall back to no restriction.
    fd_fdstat_set_rights: () => E_NOSYS,
    fd_filestat_get: (fd: number, outBuf: number) => {
      const entry = ctx.fds.get(fd);
      if (!entry) return E_BADF;
      const view = ctx.view();
      if (!inMemory(view.byteLength, outBuf, 64)) return E_OVERFLOW;
      let size = 0n;
      let mtime = 0n;
      let nlink = 1n;
      if (entry.type === 'file') {
        try {
          const st = entry.file.statSync();
          size = BigInt(st.size ?? 0);
          nlink = BigInt(st.nlink ?? 1);
          mtime = BigInt(Math.trunc((st.mtime ?? 0) * 1_000_000));
        } catch (err) {
          return errToWasiErrno(err);
        }
      } else if (entry.type === 'dir' && entry.path) {
        try {
          const st = syncMirror().statSync(entry.path);
          mtime = BigInt(Math.trunc((st.mtime ?? 0) * 1_000_000));
        } catch {
          /* directory may be virtual; size stays 0 */
        }
      }
      view.setBigUint64(outBuf, 0n, true);
      view.setBigUint64(outBuf + 8, 0n, true);
      view.setUint8(outBuf + 16, filetypeFor(entry));
      for (let i = 17; i < 24; i++) view.setUint8(outBuf + i, 0);
      view.setBigUint64(outBuf + 24, nlink, true);
      view.setBigUint64(outBuf + 32, size, true);
      view.setBigUint64(outBuf + 40, 0n, true);
      view.setBigUint64(outBuf + 48, mtime, true);
      view.setBigUint64(outBuf + 56, 0n, true);
      return E_SUCCESS;
    },
    fd_filestat_set_size: (fd: number, size: bigint) => {
      const entry = ctx.fds.get(fd);
      if (!entry || entry.type !== 'file') return E_BADF;
      if (!hasRight(entry, RIGHTS_FD_FILESTAT_SET_SIZE)) return E_NOTCAPABLE;
      const sizeNum = toSafeNonNegativeNumber(size);
      if (sizeNum === null) return E_INVAL;
      try {
        entry.file.truncateSync(sizeNum);
        return E_SUCCESS;
      } catch (err) {
        return errToWasiErrno(err);
      }
    },
    fd_filestat_set_times: (fd: number, atim: bigint, mtim: bigint, fstFlags: number) => {
      const entry = ctx.fds.get(fd);
      if (!entry) return E_BADF;
      // stdio: no such right on a pipe (uvwasi).
      const target = entry.file ?? entry.path;
      if (!target || !hasRight(entry, RIGHTS_FD_FILESTAT_SET_TIMES)) return E_NOTCAPABLE;
      return setTimes(target, true, atim, mtim, fstFlags);
    },
    fd_readdir: (fd: number, bufPtr: number, bufLen: number, cookie: bigint, bufUsed: number) => {
      const entry = ctx.fds.get(fd);
      if (!entry) return E_BADF;
      // A non-directory fd must report E_NOTDIR, not E_BADF. Go's WASIp1 os layer
      // (esbuild) probes opened paths with fd_readdir: E_NOTDIR means "it's a file,
      // read it as one"; E_BADF is a hard error that made esbuild abort on every
      // file entry point.
      if (entry.type !== 'dir' || !entry.path) return E_NOTDIR;
      if (!hasRight(entry, RIGHTS_FD_READDIR)) return E_NOTCAPABLE;
      const mirror = syncMirror();
      // Ordering contract: preview1 cookie semantics require `readdirSync` to
      // return entries in a stable order between calls. Both backends satisfy
      // this for a fixed tree (MemoryFsSync: insertion-ordered Map; OpfsFsSync:
      // FileSystemDirectoryHandle iterator). A backend that reordered between
      // calls would make paginating guests skip or duplicate; sort-by-name is a
      // possible future hardening.
      let entries: readonly VfsDirent[];
      try {
        entries = mirror.readdirSync(entry.path);
      } catch {
        return E_BADF;
      }
      const view = ctx.view();
      const bytes = ctx.bytes();
      let off = bufPtr;
      const end = bufPtr + bufLen;
      // preview1 dirent (witx: 24 bytes, 8-aligned; the name follows it — wasi-libc, Go, uvwasi):
      //   0: d_next (u64), 8: d_ino (u64), 16: d_namlen (u32), 20: d_type (u8), 21..23 padding
      //
      // Cookie semantics: each entry emits `d_next = index + 1` (so cookie 0 =
      // start from the beginning). The guest re-invokes with the last cookie it
      // kept, so `index >= cookie` is the "still to emit" predicate.
      for (let i = 0; i < entries.length; i++) {
        if (BigInt(i) < cookie) continue;
        const dirent = entries[i];
        if (!dirent) continue;
        const nameBytes = enc.encode(dirent.name);
        const record = new Uint8Array(DIRENT_SIZE + nameBytes.length);
        const head = new DataView(record.buffer);
        head.setBigUint64(0, BigInt(i + 1), true); // d_next (cookie)
        head.setUint32(16, nameBytes.length, true); // d_ino stays 0 (not tracked)
        // d_type from the dirent shape (ADR-0041); saves guests like esbuild
        // a re-stat per entry to tell files from subdirs. A link is a link (ADR-0596).
        head.setUint8(20, filetypeOf(dirent));
        record.set(nameBytes, DIRENT_SIZE);
        // The last record is cut at the buffer's end: `bufused == buf_len` tells the guest to read on.
        const take = Math.min(record.length, end - off);
        bytes.set(record.subarray(0, take), off);
        off += take;
        if (off >= end) break;
      }
      view.setUint32(bufUsed, off - bufPtr, true);
      return E_SUCCESS;
    },
    fd_renumber: (from: number, to: number) => {
      const src = ctx.fds.get(from);
      if (!src) return E_BADF;
      if (from === to) return E_SUCCESS;
      ctx.fds.get(to)?.file?.closeSync();
      ctx.fds.set(to, src);
      ctx.fds.delete(from);
      return E_SUCCESS;
    },
    fd_tell: (fd: number, outPtr: number) => {
      const entry = ctx.fds.get(fd);
      if (!entry || entry.type !== 'file') return E_BADF;
      const view = ctx.view();
      if (!inMemory(view.byteLength, outPtr, 8)) return E_OVERFLOW;
      view.setBigUint64(outPtr, BigInt(entry.cursor ?? 0), true);
      return E_SUCCESS;
    },
    fd_pread: (fd: number, iovs: number, iovsLen: number, offset: bigint, nread: number) => {
      const entry = ctx.fds.get(fd);
      if (!entry || entry.type !== 'file') return E_BADF;
      return fileIo(ctx, entry, 'read', iovs, iovsLen, nread, offset);
    },
    fd_pwrite: (fd: number, iovs: number, iovsLen: number, offset: bigint, nwritten: number) => {
      const entry = ctx.fds.get(fd);
      if (!entry || entry.type !== 'file') return E_BADF;
      return fileIo(ctx, entry, 'write', iovs, iovsLen, nwritten, offset);
    },
    fd_advise: () => E_SUCCESS, // advisory hint; honest no-op
    fd_allocate: () => E_NOSYS, // pre-allocating storage is meaningless in-memory
    fd_datasync: () => E_SUCCESS, // in-memory writes are immediately visible
    fd_sync: () => E_SUCCESS, // ditto
  };
}
