import { isPlainPath, packOpenFlags } from './fs-fast-mirror.ts';
import { type OpenFlags, allocateFd, parseOpenFlags } from './fs-fd-sync.ts';
/**
 * BatchSpec builders for hot async fs write APIs so `fs.ts` stays under its line-count ratchet.
 */
import { type FdRecord, fdTable } from './fs-fd.ts';
import { type BatchSpec, ioTurnBatched } from './fs-io-batch.ts';
import { pathToString, resolvePath } from './fs-path.ts';
import { masked, parseFileMode } from './process-umask.ts';

const MAX_BATCH_FILE_BYTES = 256 * 1024;

export function randomMkdtempSuffix(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(6);
  const webCrypto = globalThis.crypto;
  if (webCrypto?.getRandomValues) {
    webCrypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

export function batchedMkdir(
  path: string,
  recursive: boolean,
  mode: unknown,
  fallback: () => string | undefined,
): Promise<string | undefined> {
  let spec: BatchSpec<string | undefined> | null = null;
  if (isPlainPath(path)) {
    try {
      const resolved = resolvePath(path);
      if (!recursive || path === resolved) {
        const parsedMode = masked(parseFileMode(mode, 'options.mode', 0o777)) & 0o1777;
        spec = {
          op: { op: 'mkdir', path: resolved, recursive, mode: parsedMode },
          byteSize: resolved.length + 16,
          syscall: 'mkdir',
          path,
          mapResult: (v) => (typeof v === 'string' ? v : undefined),
        };
      }
    } catch {
      spec = null;
    }
  }
  return ioTurnBatched(spec, fallback);
}

export function batchedWriteFile(
  r: {
    readonly path: unknown;
    readonly flag: string;
    readonly mode: number | string | undefined;
    readonly signal: unknown;
    readonly bytes: unknown;
  },
  fallback: () => void,
): Promise<void> | null {
  if (
    typeof r.path !== 'string' ||
    r.flag !== 'w' ||
    r.signal !== undefined ||
    !(r.bytes instanceof Uint8Array) ||
    r.bytes.byteLength > MAX_BATCH_FILE_BYTES ||
    !isPlainPath(r.path)
  ) {
    return null;
  }
  try {
    const resolved = resolvePath(r.path);
    const mode = masked(parseFileMode(r.mode, 'mode', 0o666));
    return ioTurnBatched(
      {
        op: { op: 'writeFile', path: resolved, data: r.bytes, mode },
        byteSize: resolved.length + r.bytes.byteLength + 16,
        syscall: 'open',
        path: r.path,
        mapResult: () => undefined,
      },
      fallback,
    );
  } catch {
    return null;
  }
}

export function batchedCopyFile(
  src: string,
  dst: string,
  mode: number,
  fallback: () => void,
): Promise<void> {
  let spec: BatchSpec<void> | null = null;
  // Support 0, COPYFILE_EXCL (1), COPYFILE_FICLONE (2), and EXCL|FICLONE (3); FICLONE_FORCE (4) uses fallback.
  if (
    Number.isInteger(mode) &&
    mode >= 0 &&
    (mode & ~3) === 0 &&
    isPlainPath(src) &&
    isPlainPath(dst)
  ) {
    try {
      const s = resolvePath(src);
      const d = resolvePath(dst);
      spec = {
        op: { op: 'copyFile', src: s, dst: d, excl: (mode & 1) !== 0 },
        byteSize: s.length + d.length + 18,
        syscall: 'copyfile',
        path: src,
        dest: dst,
        mapResult: () => undefined,
      };
    } catch {
      spec = null;
    }
  }
  return ioTurnBatched(spec, fallback);
}

export function batchedRename(src: string, dst: string, fallback: () => void): Promise<void> {
  let spec: BatchSpec<void> | null = null;
  if (isPlainPath(src) && isPlainPath(dst)) {
    try {
      const s = resolvePath(src);
      const d = resolvePath(dst);
      spec = {
        op: { op: 'rename', src: s, dst: d },
        byteSize: s.length + d.length + 16,
        syscall: 'rename',
        path: src,
        dest: dst,
        mapResult: () => undefined,
      };
    } catch {
      spec = null;
    }
  }
  return ioTurnBatched(spec, fallback);
}

export function batchedUnlink(path: string, fallback: () => void): Promise<void> {
  let spec: BatchSpec<void> | null = null;
  if (isPlainPath(path)) {
    try {
      const resolved = resolvePath(path);
      spec = {
        op: { op: 'unlink', path: resolved },
        byteSize: resolved.length + 16,
        syscall: 'unlink',
        path,
        mapResult: () => undefined,
      };
    } catch {
      spec = null;
    }
  }
  return ioTurnBatched(spec, fallback);
}

export function batchedSymlink(target: string, path: string, fallback: () => void): Promise<void> {
  let spec: BatchSpec<void> | null = null;
  if (target.length > 0 && isPlainPath(path)) {
    try {
      const resolved = resolvePath(path);
      spec = {
        op: { op: 'symlink', target, path: resolved },
        byteSize: target.length + resolved.length + 16,
        syscall: 'symlink',
        path: target,
        dest: path,
        mapResult: () => undefined,
      };
    } catch {
      spec = null;
    }
  }
  return ioTurnBatched(spec, fallback);
}

export function batchedOpen(
  rawPath: string,
  flags: OpenFlags,
  mode: number | string | undefined,
  fallback: () => number,
): Promise<number> {
  let spec: BatchSpec<number> | null = null;
  const ps = pathToString(rawPath);
  if (isPlainPath(ps)) {
    try {
      const parsed = parseOpenFlags(flags);
      if (!(parsed.create && parsed.directory)) {
        const resolved = resolvePath(ps);
        const m = masked(parseFileMode(mode, 'mode', 0o666));
        spec = {
          op: { op: 'open', path: resolved, flags: packOpenFlags(parsed), mode: m },
          byteSize: resolved.length + 16,
          syscall: 'open',
          path: ps,
          mapResult: (v) => allocateFd((v as { readonly real: string }).real, parsed),
        };
      }
    } catch {
      spec = null;
    }
  }
  return ioTurnBatched(spec, fallback);
}

const turnSequentialFds = new Set<number>();

export function batchedFdWrite(
  fd: number,
  getBytes: () => Uint8Array,
  len: number,
  pos: number | null,
  fallback: () => number,
): Promise<number> {
  let spec: BatchSpec<number> | null = null;
  let trackedSeqFd = false;
  if (fd > 2 && len > 0 && len <= MAX_BATCH_FILE_BYTES) {
    const record: FdRecord | undefined = fdTable.get(fd);
    if (record?.writable && (pos !== null || !turnSequentialFds.has(fd))) {
      if (pos === null) {
        turnSequentialFds.add(fd);
        trackedSeqFd = true;
      }
      const at = record.append ? null : (pos ?? record.position);
      try {
        const bytes = getBytes();
        spec = {
          op: { op: 'writeRange', path: record.path, data: bytes, position: at },
          byteSize: record.path.length + len + 20,
          syscall: 'write',
          path: record.path,
          mapResult: (end) => {
            if (trackedSeqFd) turnSequentialFds.delete(fd);
            if (pos === null && typeof end === 'number') record.position = end;
            return len;
          },
        };
      } catch {
        if (trackedSeqFd) turnSequentialFds.delete(fd);
        spec = null;
      }
    }
  }
  const promise = ioTurnBatched(spec, fallback);
  if (trackedSeqFd) {
    return (async () => {
      try {
        return await promise;
      } finally {
        turnSequentialFds.delete(fd);
      }
    })();
  }
  return promise;
}

export function batchedFutimes(
  fd: number,
  times: readonly [number, number],
  fallback: () => void,
): Promise<void> {
  let spec: BatchSpec<void> | null = null;
  if (fd > 2) {
    const record = fdTable.get(fd);
    if (record !== undefined) {
      spec = {
        op: { op: 'utimes', path: record.path, atimeMs: times[0], mtimeMs: times[1] },
        byteSize: record.path.length + 24,
        syscall: 'futime',
        path: record.path,
        mapResult: () => undefined,
      };
    }
  }
  return ioTurnBatched(spec, fallback);
}
