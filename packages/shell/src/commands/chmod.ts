import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { FsStat } from '@riftydev/vfs';
import { VfsError } from '@riftydev/vfs/internal';
import type { ShellCommand } from '../types.ts';
import { getopt, tryHelp } from './_getopt.ts';
import {
  SHELL_UMASK,
  childName,
  commandFileSystem,
  guardOperands,
  permString,
  readPath,
  strerror,
} from './_shared.ts';
import { quoteName } from './_shell-escape.ts';

type Change = (mode: number, directory: boolean, mask: number) => number;

const classes = (who: string) =>
  !who || who.includes('a')
    ? 0o7777
    : (who.includes('u') ? 0o4700 : 0) |
      (who.includes('g') ? 0o2070 : 0) |
      (who.includes('o') ? 0o1007 : 0);

function permissions(letters: string, mode: number, directory: boolean): number {
  if (letters === 'u' || letters === 'g' || letters === 'o') {
    const shift = letters === 'u' ? 6 : letters === 'g' ? 3 : 0;
    return ((mode >> shift) & 7) * 0o111;
  }
  let value = 0;
  if (letters.includes('r')) value |= 0o444;
  if (letters.includes('w')) value |= 0o222;
  if (letters.includes('x') || (letters.includes('X') && (directory || mode & 0o111)))
    value |= 0o111;
  if (letters.includes('s')) value |= 0o6000;
  if (letters.includes('t')) value |= 0o1000;
  return value;
}

// Each operation sees the result of its predecessor, including permission copies and X.
function parseMode(word: string): Change | undefined {
  const changes: Change[] = [];
  for (const part of word.split(',')) {
    const numeric = /^([-+=]?)([0-7]+)$/.exec(part);
    if (numeric) {
      const op = numeric[1];
      const bits = Number.parseInt(numeric[2]!, 8);
      if (bits > 0o7777 || (!op && word !== part)) return;
      changes.push((mode, dir) => {
        if (op === '+') return mode | bits;
        if (op === '-') return mode & ~bits;
        // Directory set-id bits survive an ordinary 3- or 4-digit mode.
        return bits | (dir && !op && part.length < 5 ? mode & 0o6000 : 0);
      });
      continue;
    }
    const who = /^[ugoa]*/.exec(part)![0];
    if (who === part) return;
    const scope = classes(who);
    const operation = /([-+=])([ugo]|[rwxXst]*)/y;
    let at = who.length;
    while (at < part.length) {
      operation.lastIndex = at;
      const match = operation.exec(part);
      if (!match) return;
      at = operation.lastIndex;
      const op = match[1];
      const letters = match[2]!;
      changes.push((mode, dir, mask) => {
        const bits = permissions(letters, mode, dir) & scope & ~(who ? 0 : mask);
        if (op === '+') return mode | bits;
        if (op === '-') return mode & ~bits;
        const keep = dir ? 0o6000 : 0;
        return (mode & (~scope | keep)) | bits;
      });
    }
  }
  return (mode, dir, mask) => changes.reduce((m, apply) => apply(m, dir, mask), mode);
}

// A mode starting with '-' is itself an option, up to the end of that word.
const modeLetters = 'rwxXstugoa01234567,+=';
const options = {
  short: `RcfvhHLP${Array.from(modeLetters, (ch) => `${ch}::`).join('')}`,
  long: {
    changes: 'c',
    silent: 'f',
    quiet: 'f',
    verbose: 'v',
    recursive: 'R',
    reference: 'reference:',
    'no-dereference': 'h',
    dereference: 'dereference',
    'preserve-root': 'preserve-root',
    'no-preserve-root': 'no-preserve-root',
    help: 'help',
    version: 'version',
  },
};

const describe = (mode: number) => `${mode.toString(8).padStart(4, '0')} (${permString(mode)})`;
const modeOf = (stat: FsStat) => stat.mode ?? (stat.isDirectory ? 0o755 : 0o644);

type Entry =
  | { name: string; path: string; physical: string }
  | { name: string; skip: true }
  | { name: string; error: string };

export const chmod: ShellCommand = async (args, ctx) => {
  const fail = (message: string) => {
    ctx.stderr.write(`${message}\n`);
    return 1;
  };
  const usage = (message: string) => fail(`chmod: ${message}\n${tryHelp('chmod')}`);
  const utf8 = /utf-?8/i.test(ctx.env.LC_ALL || ctx.env.LC_CTYPE || ctx.env.LANG || '');
  const quote = (name: string) => quoteName(name, utf8, 'always');
  const files: string[] = [];
  const negative: string[] = [];
  let reference: string | undefined;
  let recursive = false;
  let silent = false;
  let verbosity = '';
  let traversal = 'H';
  let follow: boolean | undefined;
  for (const opt of getopt('chmod', args, options, files)) {
    if (opt.error !== undefined) return fail(opt.error);
    const { name } = opt;
    if (name === 'R') recursive = true;
    else if (name === 'f') silent = true;
    else if (name === 'c' || name === 'v') verbosity = name;
    else if (name === 'H' || name === 'P') traversal = name;
    else if (name === 'h' || name === 'dereference') follow = name === 'dereference';
    else if (name === 'reference') reference = opt.value;
    else if (name.length === 1 && modeLetters.includes(name)) negative.push(args[opt.word]!);
    else throw new NotImplementedError(`shell.chmod.${args[opt.word]}`);
  }
  if (reference !== undefined && negative.length)
    return usage('cannot combine mode and --reference options');
  if (recursive && traversal === 'P' && follow)
    return fail('chmod: -R --dereference requires either -H or -L');
  if (!files.length) return usage('missing operand');
  const fs = commandFileSystem(ctx);
  let change: Change;
  if (reference !== undefined) {
    try {
      const bits = modeOf(fs.statSync(readPath(ctx.cwd, reference)));
      change = () => bits;
    } catch (error) {
      if (!(error instanceof VfsError)) throw error;
      return fail(`chmod: failed to get attributes of ${quote(reference)}: ${strerror(error)}`);
    }
  } else {
    const mode = negative.length ? negative.join(',') : files.shift()!;
    if (!files.length) return usage(`missing operand after ${quote(mode)}`);
    const parsed = parseMode(mode);
    if (!parsed) return usage(`invalid mode: ${quote(mode)}`);
    change = parsed;
  }

  // -RH follows operand links and leaves links found during descent alone.
  const entries: Entry[] = [];
  const pending = files.reverse().map((name) => ({ name, operand: true }));
  while (pending.length) {
    const { name, operand } = pending.pop()!;
    let link = false;
    let skip = false;
    try {
      const path = readPath(ctx.cwd, name);
      const own = fs.lstatSync(path);
      link = !!own.isSymbolicLink;
      const traverse = operand && traversal === 'H';
      skip = link && !(follow ?? (!recursive || traverse));
      if (skip) {
        entries.push({ name, skip: true });
        if (!recursive || !traverse) continue;
      }
      const stat = link ? fs.statSync(path) : own;
      if (!skip) entries.push({ name, path, physical: fs.realpathSync(path) });
      if (recursive && stat.isDirectory && (!link || traverse)) {
        for (const child of [...fs.readdirSync(path)].reverse())
          pending.push({ name: childName(name, child.name), operand: false });
      }
    } catch (error) {
      if (!(error instanceof VfsError)) throw error;
      if (skip) continue;
      const message =
        link && error.code === 'ENOENT'
          ? `cannot operate on dangling symlink ${quote(name)}`
          : `cannot access ${quote(name)}: ${strerror(error)}`;
      entries.push({ name, error: message });
    }
  }
  return await guardOperands(
    ctx.mutationGuard,
    entries.flatMap((entry) =>
      'path' in entry ? [{ kind: 'chmod' as const, path: entry.path }] : [],
    ),
    () => {
      ctx.signal?.throwIfAborted();
      let exit = 0;
      const report = (message: string, changed = false) => {
        if (verbosity === 'v' || (verbosity === 'c' && changed)) ctx.stdout.write(`${message}\n`);
      };
      for (const entry of entries) {
        const label = quote(entry.name);
        if ('skip' in entry) {
          report(`neither symbolic link ${label} nor referent has been changed`);
          continue;
        }
        if ('error' in entry) {
          if (!silent) fail(`chmod: ${entry.error}`);
          report(`${label} could not be accessed`);
          exit = 1;
          continue;
        }
        try {
          // A guard may have waited. Never write through a retargeted link.
          if (fs.realpathSync(entry.path) !== entry.physical) {
            if (!silent) fail(`chmod: changing permissions of ${label}: target changed`);
            exit = 1;
            continue;
          }
          const stat = fs.statSync(entry.path);
          const before = modeOf(stat);
          const after = change(before, stat.isDirectory, SHELL_UMASK);
          fs.chmodSync(entry.path, after);
          if (after === before) report(`mode of ${label} retained as ${describe(after)}`);
          else
            report(`mode of ${label} changed from ${describe(before)} to ${describe(after)}`, true);
          if (negative.length) {
            const wanted = change(before, stat.isDirectory, 0);
            if (after & ~wanted)
              exit = fail(
                `chmod: ${entry.name}: new permissions are ${permString(after)}, not ${permString(wanted)}`,
              );
          }
        } catch (error) {
          if (!(error instanceof VfsError)) throw error;
          if (!silent) fail(`chmod: changing permissions of ${label}: ${strerror(error)}`);
          exit = 1;
        }
      }
      return exit;
    },
  );
};
