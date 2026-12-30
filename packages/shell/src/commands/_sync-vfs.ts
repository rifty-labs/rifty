import { vfsToGitFs } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import type { FsSync, Vfs } from '@riftydev/vfs';
import { absoluteWalkPath, assertLinkTarget, linkView, syncMirror } from '@riftydev/vfs/internal';
import type { CommandContext } from '../types.ts';
import { userFiles } from './_git-user-config.ts';

const enc = new TextEncoder();
const dec = new TextDecoder();
const views = new WeakMap<FsSync, Vfs>();

function assertReadWindow(options: { chunkSize?: number; start?: number; end?: number }): void {
  const { chunkSize, start, end } = options;
  if (chunkSize !== undefined && (!Number.isInteger(chunkSize) || chunkSize <= 0)) {
    throw new RangeError(`openReadable chunkSize must be a positive integer; got ${chunkSize}`);
  }
  for (const [name, value] of [
    ['start', start],
    ['end', end],
  ] as const) {
    if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
      throw new RangeError(`openReadable ${name} must be a non-negative integer; got ${value}`);
    }
  }
  if (start !== undefined && end !== undefined && end < start) {
    throw new RangeError(`openReadable window is inverted: start ${start} > end ${end}`);
  }
}

/**
 * Async facade over one injected synchronous namespace for the Git builtin. Follows links as
 * `asyncVfs()` does (ADR-0596); `readdir` dirents carry `isSymbolicLink`.
 */
export function syncVfs(namespace: FsSync): Vfs {
  const existing = views.get(namespace);
  if (existing) return existing;
  const fs = linkView(namespace);

  const vfs: Vfs = {
    async readFile(path) {
      return new Uint8Array(fs.readFileBytesSync(path));
    },
    async readFileText(path) {
      return dec.decode(fs.readFileBytesSync(path));
    },
    async writeFile(path, data) {
      fs.writeFileSync(path, typeof data === 'string' ? enc.encode(data) : new Uint8Array(data));
    },
    async readdir(path) {
      return fs.readdirSync(path);
    },
    async mkdir(path, options = {}) {
      fs.mkdirSync(path, options);
    },
    async rm(path, options = {}) {
      fs.rmSync(path, options);
    },
    async symlink(target, path) {
      assertLinkTarget(target, path);
      fs.symlinkSync(target, absoluteWalkPath(path));
    },
    async readlink(path) {
      return fs.readlinkSync(absoluteWalkPath(path));
    },
    async stat(path) {
      const stat = fs.statSync(path);
      if (stat.size === undefined || stat.mtime === undefined) {
        throw new Error(`injected filesystem stat lacks size or mtime: ${path}`);
      }
      return {
        isFile: stat.isFile,
        isDirectory: stat.isDirectory,
        size: stat.size,
        mtime: stat.mtime,
      };
    },
    async exists(path) {
      return fs.existsSync(path);
    },
    async utimes(path, atimeMs, mtimeMs) {
      fs.utimes(path, atimeMs, mtimeMs);
    },
    async chmod(path, mode) {
      fs.chmodSync(path, mode);
    },
    async openReadable(path, options = {}) {
      assertReadWindow(options);
      const bytes = new Uint8Array(fs.readFileBytesSync(path));
      const start = options.start ?? 0;
      const end = Math.min(options.end ?? bytes.length, bytes.length);
      const chunkSize = options.chunkSize ?? 64 * 1024;
      let offset = start;
      return new ReadableStream<Uint8Array>({
        pull(controller) {
          if (offset >= end) {
            controller.close();
            return;
          }
          const next = Math.min(offset + chunkSize, end);
          controller.enqueue(new Uint8Array(bytes.subarray(offset, next)));
          offset = next;
        },
      });
    },
  };
  views.set(namespace, vfs);
  return vfs;
}

/** The name of an index lent to a hook. */
export const alternate = /^next-index-[0-9a-f-]{36}\.lock$/;

/** `git`'s fs: the command's sync namespace, so links (120000) and the x bit (100755) reach it. */
export function gitFs(ctx: CommandContext): ReturnType<typeof vfsToGitFs> {
  const fs = linkView(ctx.fileSystem ?? syncMirror());
  const git = vfsToGitFs(fs, userFiles(ctx));
  const file = ctx.env.GIT_INDEX_FILE;
  if (!file || !alternate.test(file.split('/').at(-1)!)) return git;
  const index = `${file.slice(0, file.lastIndexOf('/') + 1)}index`;
  const path = (p: string) => {
    if (p !== index) return p;
    if (!fs.lstatSync(file).isFile) throw new NotImplementedError('git.GIT_INDEX_FILE');
    return file;
  };
  const io = git.promises;
  const { sync } = io;
  return {
    globalConfig: git.globalConfig,
    promises: {
      ...io,
      readFile: (p, opts) => io.readFile(path(p), opts),
      writeFile: (p, data, opts) => io.writeFile(path(p), data, opts),
      stat: (p) => io.stat(path(p)),
      lstat: (p) => io.lstat(path(p)),
      unlink: (p) => io.unlink(path(p)),
      rename: (a, b) => io.rename(path(a), path(b)),
      ...(sync && { sync: (p) => sync(path(p)) }),
    },
  };
}
