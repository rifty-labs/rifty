import { NotImplementedError } from '@riftydev/io';
import { type FsStat, VfsError, joinPath } from '@riftydev/vfs';
import type { LinkResolvingFsSync } from '@riftydev/vfs/internal';
import type { ShellCommand } from '../types.ts';
import {
  SHELL_UMASK,
  childName,
  commandFileSystem,
  guardOperands,
  lstatOrNull,
  operandVfsError,
  runEachItem,
  sameEntry,
  strerror,
  transferOperands,
} from './_shared.ts';

interface Opts {
  recursive: boolean; // -r / -R (GNU: implies -P, links copied as links)
  noClobber: boolean; // -n
  verbose: boolean; // -v
  preserve: boolean; // -p: mode (set-id bits too) and atime/mtime; no owners in VFS
}

/** A GNU refusal worded by cp itself, not a `strerror`. */
class CpRefusal extends Error {}

function parse(args: string[]): { opts: Opts; operands: string[] } {
  const opts: Opts = { recursive: false, noClobber: false, verbose: false, preserve: false };
  const operands: string[] = [];
  let optsEnded = false;
  for (const arg of args) {
    if (optsEnded || arg === '-' || !arg.startsWith('-')) {
      operands.push(arg);
      continue;
    }
    if (arg === '--') {
      optsEnded = true;
      continue;
    }
    // Bundled short flags (-rv). Each char validated; unknown ones throw.
    for (const ch of arg.slice(1)) {
      switch (ch) {
        case 'r':
        case 'R':
          opts.recursive = true;
          break;
        case 'n':
          opts.noClobber = true;
          break;
        case 'v':
          opts.verbose = true;
          break;
        case 'p':
          opts.preserve = true;
          break;
        // -a/-d/-P/-L/-H/-u/-f/-i/-l/-s (and any unknown flag) are unimplemented: a
        // silent no-op would be a lie.
        default:
          throw new NotImplementedError(`shell.cp.-${ch}`, `flag -${ch} not implemented`);
      }
    }
  }
  return { opts, operands };
}

function reportCopyError(e: unknown, stderr: { write(s: string): void }): void {
  if (e instanceof CpRefusal) stderr.write(`cp: ${e.message}\n`);
  else if (e instanceof VfsError) stderr.write(`cp: ${strerror(e)}\n`);
  else throw e;
}

// GNU same_nameat compares the parent entries without following a final link.
// An explicit `p/./l` has parent `p/.` (the directory), unlike `p/l` (the link).
function parentEntry(fs: LinkResolvingFsSync, path: string, spelling: string): string {
  const parent = path.slice(0, path.lastIndexOf('/')) || '/';
  return fs.canonical(parent, /(?:^|\/)\.\/+[^/]+$/.test(spelling));
}

interface CopyNode {
  src: string;
  dst: string;
  source: string;
  targetDisplay: string;
  st: FsStat;
  existing: FsStat | null;
}

/** Keep traversal synchronous inside the guard. A child refusal leaves siblings eligible. */
function copyNode(
  fs: LinkResolvingFsSync,
  node: CopyNode,
  opts: Opts,
  stderr: { write(s: string): void },
): number {
  const { src, dst, st, existing, source, targetDisplay } = node;
  const times = (set: (atime: number, mtime: number) => void): void => {
    if (opts.preserve && st.mtime !== undefined) set(st.atime ?? st.mtime, st.mtime);
  };
  if (st.isSymbolicLink) {
    if (existing?.isDirectory) {
      throw new CpRefusal(`cannot overwrite directory '${targetDisplay}' with non-directory`);
    }
    if (existing) fs.rmSync(dst, {});
    fs.symlinkSync(fs.readlinkSync(src), dst);
    times((a, m) => fs.lutimesSync(dst, a, m));
    return 0;
  }
  if (st.isDirectory) {
    if (existing && !existing.isDirectory) {
      throw new CpRefusal(
        `cannot overwrite non-directory '${targetDisplay}' with directory '${source}'`,
      );
    }
    const real = fs.realpathSync(src);
    const into = fs.canonical(dst, true);
    if (real === '/' || into === real || into.startsWith(`${real}/`)) {
      throw new CpRefusal(`cannot copy a directory, '${src}', into itself, '${dst}'`);
    }
    if (!existing) {
      const mode = st.mode === undefined || opts.preserve ? st.mode : st.mode & ~SHELL_UMASK;
      fs.mkdirSync(dst, { mode });
    }
    const names = fs
      .readdirSync(src)
      .map((d) => d.name)
      .sort();
    let exit = 0;
    for (const name of names) {
      try {
        // Join only onto walked directories. Lexical collapse of link/.. can leave the tree.
        const childPath = joinPath(real, name);
        const targetPath = joinPath(into, name);
        const child: CopyNode = {
          src: childPath,
          dst: targetPath,
          source: childName(source, name),
          targetDisplay: childName(targetDisplay, name),
          st: fs.lstatSync(childPath),
          existing: lstatOrNull(fs, targetPath),
        };
        if (sameEntry(fs, child.src, child.dst, child.st, child.existing, 'cp')) {
          throw new CpRefusal(`'${child.source}' and '${child.targetDisplay}' are the same file`);
        }
        if (copyNode(fs, child, opts, stderr) !== 0) exit = 1;
      } catch (error) {
        reportCopyError(error, stderr);
        exit = 1;
      }
    }
    if (opts.preserve && st.mode !== undefined) fs.chmodSync(dst, st.mode);
    times((a, m) => fs.utimes(dst, a, m));
    return exit;
  }
  if (existing?.isDirectory) {
    throw new CpRefusal(`cannot overwrite directory '${targetDisplay}' with non-directory`);
  }
  const target = existing?.isSymbolicLink ? fs.statSyncOrNull(dst) : existing;
  if (existing && !target) throw new CpRefusal(`not writing through dangling symlink '${dst}'`);
  fs.copyFileSync(src, dst);
  const mode = opts.preserve
    ? st.mode
    : target
      ? target.mode
      : st.mode === undefined
        ? undefined
        : st.mode & 0o777 & ~SHELL_UMASK;
  if (mode !== undefined) fs.chmodSync(dst, mode);
  times((a, m) => fs.utimes(dst, a, m));
  return 0;
}

/**
 * `cp [-r|-R] [-n] [-p] [-v] SRC DST` / `cp SRC... DIR` — copy files & trees.
 *
 * Exit 0 on success; 1 on any VfsError or usage error (GNU-faithful: `&&`/`||`
 * branch on this). Multi-source form requires DIR to be an existing directory;
 * each source lands at DIR/basename(src). Unsupported flags throw
 * NotImplementedError (no silent no-op). `-n` skips an existing dst (exit 0).
 */
export const cp: ShellCommand = async (args, ctx) => {
  const { opts, operands } = parse(args);
  if (operands.length === 0) {
    ctx.stderr.write('cp: missing file operand\n');
    return 1;
  }
  if (operands.length === 1) {
    ctx.stderr.write('cp: missing destination file operand\n');
    return 1;
  }

  const fs = commandFileSystem(ctx);
  const copies = transferOperands(fs, ctx.cwd, operands, 'cp');
  if (!copies) {
    ctx.stderr.write(`cp: target '${operands.at(-1)}' is not a directory\n`);
    return 1;
  }

  const planOne = (item: (typeof copies)[number]): CopyNode | null => {
    const { source, sourcePath: src, targetPath: dst, targetDisplay } = item;
    if (src instanceof VfsError) throw new CpRefusal(`cannot stat '': ${strerror(src)}`);
    let st: FsStat;
    try {
      st = opts.recursive ? fs.lstatSync(src) : fs.statSync(src);
    } catch (error) {
      if (!(error instanceof VfsError)) throw error;
      throw new CpRefusal(`cannot stat '${src}': ${strerror(error)}`);
    }
    if (st.isDirectory && !opts.recursive) {
      throw new CpRefusal(`-r not specified; omitting directory '${src}'`);
    }
    if (dst instanceof VfsError) {
      if (st.isDirectory) {
        throw new NotImplementedError(
          'shell.cp.empty-dest-directory',
          'merging a directory into the cwd ("") needs per-child intent planning and -n/-p semantics; backlog shell/cp-empty-dest-directory',
        );
      }
      if (st.isSymbolicLink) {
        if (opts.noClobber) return null;
        throw new CpRefusal("cannot overwrite directory '' with non-directory");
      }
      throw new CpRefusal(`cannot create regular file '': ${strerror(dst)}`);
    }
    const existing = lstatOrNull(fs, dst);
    if (opts.noClobber && existing) {
      const dangling = !st.isSymbolicLink && existing.isSymbolicLink && !fs.statSyncOrNull(dst);
      if (!dangling) return null;
    }
    if (sameEntry(fs, src, dst, st, existing, 'cp')) {
      if (
        st.isSymbolicLink &&
        existing?.isSymbolicLink &&
        parentEntry(fs, src, source) !== parentEntry(fs, dst, targetDisplay)
      )
        return null;
      throw new CpRefusal(`'${source}' and '${targetDisplay}' are the same file`);
    }
    return { src, dst, source, targetDisplay, st, existing };
  };

  const guardError = operandVfsError('cp', ctx.stderr);
  return runEachItem(
    copies,
    (item) => {
      const pre = planOne(item);
      if (!pre) return 0;
      const intent = { kind: 'copy' as const, sourcePath: pre.src, targetPath: pre.dst };
      return guardOperands(ctx.mutationGuard, [intent], () => {
        const entry = ctx.mutationGuard ? planOne(item) : pre;
        if (!entry) return 0;
        try {
          const exit = copyNode(fs, entry, opts, ctx.stderr);
          if (exit === 0 && opts.verbose) ctx.stdout.write(`'${entry.src}' -> '${entry.dst}'\n`);
          return exit;
        } catch (error) {
          reportCopyError(error, ctx.stderr);
          return 1;
        }
      });
    },
    (error) => {
      if (error instanceof CpRefusal) reportCopyError(error, ctx.stderr);
      else guardError(error);
    },
  );
};
