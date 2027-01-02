import { NotImplementedError } from '@riftydev/io';
import { isInstallRecordCopy } from '@riftydev/io/internal/install-record';
import type { FsStat, VfsMutationIntent } from '@riftydev/vfs';
import { VfsError, joinPath } from '@riftydev/vfs/internal';
import type { LinkResolvingFsSync } from '@riftydev/vfs/internal';
import type { ShellCommand } from '../types.ts';
import {
  SHELL_UMASK,
  childName,
  commandFileSystem,
  guardOperands,
  lstatOrNull,
  operandVfsError,
  resolve,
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

function shouldCopy(fs: LinkResolvingFsSync, node: CopyNode, opts: Opts): boolean {
  const { src, dst, source, targetDisplay, st, existing } = node;
  if (!existing) return true;
  if (st.isDirectory && !existing.isDirectory) {
    throw new CpRefusal(
      `cannot overwrite non-directory '${targetDisplay}' with directory '${source}'`,
    );
  }
  if (opts.noClobber && !st.isDirectory) {
    // A dangling destination still diagnoses a write through it.
    return !st.isSymbolicLink && !!existing.isSymbolicLink && !fs.statSyncOrNull(dst);
  }
  if (!sameEntry(fs, src, dst, st, existing, 'cp')) return true;
  if (opts.noClobber) return false;
  if (
    st.isSymbolicLink &&
    existing.isSymbolicLink &&
    parentEntry(fs, src, source) !== parentEntry(fs, dst, targetDisplay)
  )
    return false;
  throw new CpRefusal(`'${source}' and '${targetDisplay}' are the same file`);
}

function childNames(fs: LinkResolvingFsSync, src: string): string[] {
  return fs
    .readdirSync(src)
    .map((d) => d.name)
    .sort();
}

/** Keep traversal synchronous inside the guard. A child refusal leaves siblings eligible. */
function copyNode(
  fs: LinkResolvingFsSync,
  node: CopyNode,
  opts: Opts,
  stderr: { write(s: string): void },
  names?: string[],
  nested = false,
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
    const real = fs.realpathSync(src);
    const into = fs.canonical(dst, true);
    if (real === '/' || into === real || into.startsWith(`${real}/`)) {
      throw new CpRefusal(`cannot copy a directory, '${src}', into itself, '${dst}'`);
    }
    if (!existing) {
      const mode = st.mode === undefined || opts.preserve ? st.mode : st.mode & ~SHELL_UMASK;
      fs.mkdirSync(into, { mode });
    }
    let exit = 0;
    for (const name of names ?? childNames(fs, real)) {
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
        if (!shouldCopy(fs, child, opts)) continue;
        if (copyNode(fs, child, opts, stderr, undefined, true) !== 0) exit = 1;
      } catch (error) {
        reportCopyError(error, stderr);
        exit = 1;
      }
    }
    if (opts.preserve && st.mode !== undefined) fs.chmodSync(into, st.mode);
    times((a, m) => fs.utimes(into, a, m));
    return exit;
  }
  if (existing?.isDirectory) {
    throw new CpRefusal(`cannot overwrite directory '${targetDisplay}' with non-directory`);
  }
  const target = existing?.isSymbolicLink ? fs.statSyncOrNull(dst) : existing;
  if (existing && !target) throw new CpRefusal(`not writing through dangling symlink '${dst}'`);
  try {
    fs.copyFileSync(src, dst);
  } catch (error) {
    // A tree's copy leaves out an install record where its place is guarded (ADR-0261): the guard's
    // EPERM names that place. `src` is a walked directory's child: its place on disk.
    if (
      nested &&
      error instanceof VfsError &&
      error.code === 'EPERM' &&
      isInstallRecordCopy(src, error.path)
    )
      return 0;
    throw error;
  }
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
 * NotImplementedError (no silent no-op). `-n` skips existing files, merging directories.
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

  const planOne = (item: ReturnType<typeof copies.item>): CopyNode | null => {
    const { source, sourcePath: src, targetPath: dst, targetDisplay } = item;
    if (src instanceof VfsError) throw new CpRefusal(`cannot stat '': ${strerror(src)}`);
    let st: FsStat;
    let slashedLink = false;
    try {
      st = fs.lstatSync(src);
      if (st.isSymbolicLink && source.endsWith('/')) {
        slashedLink = true;
        st = fs.statSync(`${src}/.`);
      } else if (!opts.recursive && st.isSymbolicLink) st = fs.statSync(src);
    } catch (error) {
      if (!(error instanceof VfsError)) throw error;
      throw new CpRefusal(`cannot stat '${slashedLink ? source : src}': ${strerror(error)}`);
    }
    if (st.isDirectory && !opts.recursive) {
      throw new CpRefusal(`-r not specified; omitting directory '${slashedLink ? source : src}'`);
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
    if (
      slashedLink &&
      !opts.noClobber &&
      existing?.isSymbolicLink &&
      sameEntry(fs, src, dst, st, existing, 'cp')
    ) {
      throw new CpRefusal(`'${source}' and '${targetDisplay}' are the same file`);
    }
    const node = { src, dst, source, targetDisplay, st, existing };
    return shouldCopy(fs, node, opts) ? node : null;
  };

  const guardError = operandVfsError('cp', ctx.stderr);
  return runEachItem(
    copies.sources,
    (source) => {
      const item = copies.item(source);
      const pre = planOne(item);
      if (!pre) return 0;
      // A contents merge keeps the target directory (possibly a Workbench mount).
      // Use the same top-level names for this batch and traversal, even across a guard wait.
      const contents = (item.name === '.' || item.name === '..') && pre.existing?.isDirectory;
      const names = contents && ctx.mutationGuard ? childNames(fs, pre.src) : undefined;
      // The record the walk leaves out, by the walk's own paths, is no part of the batch: the guard
      // would refuse it whole. Asked again at the walk: a link may have moved while the batch waited.
      const copied = (all: string[]): string[] => {
        const [from, into] = [fs.realpathSync(pre.src), fs.canonical(pre.dst, true)];
        return all.filter(
          (name) => !isInstallRecordCopy(joinPath(from, name), joinPath(into, name)),
        );
      };
      const intents: VfsMutationIntent[] = names
        ? copied(names).map((name) => ({
            kind: 'copy',
            sourcePath: resolve(pre.src, name),
            targetPath: resolve(pre.dst, name),
          }))
        : [{ kind: 'copy', sourcePath: pre.src, targetPath: pre.dst }];
      if (names && opts.preserve) {
        if (pre.st.mode !== undefined) intents.push({ kind: 'chmod', path: pre.dst });
        if (pre.st.mtime !== undefined) intents.push({ kind: 'utimes', path: pre.dst });
      }
      return guardOperands(ctx.mutationGuard, intents, () => {
        try {
          const entry = intents.length && ctx.mutationGuard ? planOne(item) : pre;
          if (!entry) return 0;
          if (names && !entry.existing) throw new VfsError('ENOENT', entry.dst);
          const exit = copyNode(fs, entry, opts, ctx.stderr, names && copied(names));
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
