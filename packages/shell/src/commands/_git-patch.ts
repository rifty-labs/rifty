/** The files of a text patch, named from the root of the repository. */
import { type makeGit, patchBytes, patchText, pathspecMatch } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import {
  type asyncVfs,
  dirname,
  isAbsolute,
  joinPath,
  normalizePath,
} from '@riftydev/vfs/internal';
import { binaryBlocks, inflatePatch } from './_git-binary.ts';
import { type commandFileSystem, lstatOrNull } from './_shared.ts';

export interface PatchHunk {
  oldStart: number;
  newStart: number;
  before: string[];
  after: string[];
  atEnd: boolean;
}

export interface PatchOptions {
  nowarn: boolean;
  notice: (line: string) => void;
  recount: boolean;
  zero: boolean;
  verbose: boolean;
}

export interface PatchFile {
  oldPath: string | null;
  newPath: string | null;
  hunks: PatchHunk[];
  exec?: boolean;
  base?: string;
  target?: string;
  binary?: ReturnType<typeof binaryBlocks>['forward'];
  /** It says the old file is a regular one. */
  regular?: boolean;
}

interface Section extends PatchFile {
  /** Its `diff --git` line; `diff -u` writes none. */
  head?: string;
  sole?: 'new' | 'deleted';
  /** Has `---` and `+++`. */
  named?: boolean;
  /** The names as they stand in a patch of `diff -u`. */
  typed?: string[];
  /** `rename from`, `rename to`. */
  moved?: string[];
  /** What rifty does not apply. Of a file outside of the directory it does not matter. */
  refused?: string;
}

export class ApplyPatchFailure extends Error {
  constructor(
    readonly filepath: string,
    readonly line: number,
  ) {
    super(`patch failed: ${filepath}:${line}`);
    this.name = 'ApplyPatchFailure';
  }
}

export class ApplyPathFailure extends Error {
  constructor(
    readonly detail: string,
    readonly code = 1,
  ) {
    super(detail);
    this.name = 'ApplyPathFailure';
  }
}

const refusal = (why: string) => new NotImplementedError(`git.apply.${why}`);

/** `diff -N` gives a file that is not there the time 0. In the forms git takes for it, as measured. */
function isNoTime(raw: string): boolean {
  const [, day, hour, minute, sign, zone, rest] =
    /\t(1969-12-31|1970-01-01) (\d\d):([0-5]\d):00(?:\.0+)? ([+-])(\d\d):?([0-5]\d)$/.exec(raw) ??
    [];
  if (day === undefined) return false;
  const east = (Number(zone) * 60 + Number(rest)) * (sign === '+' ? 1 : -1);
  return (day === '1970-01-01' ? 0 : -1440) + Number(hour) * 60 + Number(minute) === east;
}

/** The bytes of a name in C quotes; undefined: git takes it for no such name. */
export function unquoteBytes(raw: string): Uint8Array | undefined {
  const bytes: number[] = [];
  const escapes: Record<string, number> = {
    a: 7,
    b: 8,
    t: 9,
    n: 10,
    v: 11,
    f: 12,
    r: 13,
    '"': 34,
    '\\': 92,
  };
  const encoder = new TextEncoder();
  for (const m of raw.slice(1, -1).matchAll(/\\([0-3][0-7]{2}|.?)|[^\\]+/gs)) {
    const code = m[1];
    if (code === undefined) bytes.push(...encoder.encode(m[0]));
    else if (code.length === 3) bytes.push(Number.parseInt(code, 8));
    else if (Object.hasOwn(escapes, code)) bytes.push(escapes[code]!);
    else return undefined;
  }
  return Uint8Array.from(bytes);
}

function unquote(raw: string): string {
  if (!raw.startsWith('"')) return raw;
  const bytes = raw.endsWith('"') ? unquoteBytes(raw) : undefined;
  if (!bytes) throw new NotImplementedError('git.apply.path');
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new NotImplementedError('git.apply.path');
  }
}

/** git strips the first directory, including a custom prefix. */
function nameOf(raw: string, plain: boolean, bare = plain): string | null {
  const token = unquote(raw.replace(/\r$/, '').split('\t', 1)[0] ?? '');
  // A date or a time after a space is none of the name.
  if (!raw.includes('\t') && / (\d{4}-\d\d-\d\d|\d\d:\d\d:\d\d)/.test(token)) throw refusal('path');
  if (token === '/dev/null' || (plain && isNoTime(raw))) return null;
  const at = token.indexOf('/');
  if (
    token.includes('\0') ||
    /[\udc80-\udcff]/u.test(token) ||
    isAbsolute(token) ||
    (at < 0 && !bare)
  )
    throw refusal('path');
  const parts = token.slice(at + 1).split('/');
  if (parts[0] === '' || parts.some((p) => p === '.' || p === '..' || p.toLowerCase() === '.git'))
    throw refusal('path');
  const names = parts.filter((p) => p !== '');
  if (names.length === 0) throw refusal('path');
  return names.join('/');
}

/** The path a `diff --git a/x b/x` names twice: it may have spaces. */
function namedTwice(line: string): string | null {
  const names = line.slice('diff --git '.length);
  if (names.startsWith('"')) {
    const mid = (names.length - 1) / 2;
    if (names[mid] !== ' ') return null;
    const a = nameOf(names.slice(0, mid), false);
    return a === nameOf(names.slice(mid + 1), false) ? a : null;
  }
  const below = (name: string) => name.slice(name.indexOf('/') + 1);
  for (let at = names.indexOf(' '); at > 0; at = names.indexOf(' ', at + 1)) {
    const [one, two] = [names.slice(0, at), names.slice(at + 1)];
    if (one.includes('/') && two.includes('/') && below(one) === below(two))
      return nameOf(one, false);
  }
  return null;
}

/** `lines` from `at`, a `@@` line; the hunk ends where its counts say. */
function readHunk(lines: string[], at: number, recount: boolean) {
  const head = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[at]!);
  if (!head) throw refusal('corrupt');
  const [, oldStart, oldCount = '1', newStart, newCount = '1'] = head;
  const h: PatchHunk = {
    oldStart: Number(oldStart),
    newStart: Number(newStart),
    before: [],
    after: [],
    atEnd: true,
  };
  let changed = false;
  let i = at + 1;
  while (i < lines.length) {
    if (!recount && h.before.length === Number(oldCount) && h.after.length === Number(newCount))
      break;
    const line = lines[i]!;
    const op = line[0];
    if (op !== ' ' && op !== '-' && op !== '+') break;
    let text = `${line.slice(1)}\n`;
    i++;
    if (lines[i]?.startsWith('\\ ')) {
      text = text.slice(0, -1);
      i++;
    }
    if (op !== '+') h.before.push(text);
    if (op !== '-') h.after.push(text);
    h.atEnd = op !== ' ';
    changed ||= h.atEnd;
  }
  if (
    !changed ||
    (!recount && (h.before.length !== Number(oldCount) || h.after.length !== Number(newCount)))
  )
    throw refusal('corrupt');
  return { hunk: h, next: i };
}

function sectionsOf(text: string, options: PatchOptions): Section[] {
  // CR is data inside a hunk. Strip it only when reading a header.
  const lines = text.split('\n');
  const sections: Section[] = [];
  let current: Section | undefined;
  const start = (head?: string): Section => {
    current = { oldPath: null, newPath: null, hunks: [], ...(head === undefined ? {} : { head }) };
    sections.push(current);
    return current;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    if (line.startsWith('diff --git ')) {
      start(line);
      continue;
    }
    // Another file of `diff -u` after one that has its names: no line of a hunk begins with `@@`.
    const names =
      line.startsWith('--- ') &&
      lines[i + 1]?.startsWith('+++ ') &&
      (!current?.named || lines[i + 2]?.startsWith('@@ '));
    if (names) {
      // A patch in the text of what could not be read, or another file: not to be told apart.
      if (current?.named && current.refused !== undefined) throw refusal(current.refused);
      const file: Section = !current || current.named ? start() : current;
      file.named = true;
      const plain = file.head === undefined;
      file.newPath = nameOf((lines[++i] as string).slice(4), plain);
      // git takes no name without a directory for a deletion.
      file.oldPath = nameOf(line.slice(4), plain, plain && file.newPath !== null);
      if (plain)
        file.typed = [line, lines[i] as string]
          .map((each) => each.slice(4))
          .filter((n) => !n.startsWith('/dev/null'));
      continue;
    }
    if (line === '' || current?.refused !== undefined) continue;
    if (!current) throw refusal('format');
    if (line.startsWith('@@ ') && current.named) {
      const { hunk, next } = readHunk(lines, i, options.recount);
      current.hunks.push(hunk);
      i = next - 1;
      continue;
    }
    if (/^(?:index \S+ |old mode |deleted file mode )100(?:644|755)\r?$/.test(line))
      current.regular = true;
    const index = /^index ([0-9a-f]+)\.\.([0-9a-f]+)/.exec(line);
    if (index) {
      current.base = index[1]!;
      current.target = index[2]!;
      continue;
    }
    if (line === 'GIT binary patch') {
      if (
        current.base?.length !== 40 ||
        current.target?.length !== 40 ||
        current.binary ||
        current.hunks.length
      )
        throw refusal('binary-header');
      const block = binaryBlocks(lines, i + 1);
      current.binary = block.forward;
      i = block.next - 1;
      continue;
    }
    const sole = /^(new|deleted) file mode (\d+)\r?$/.exec(line);
    const moved = /^(rename|copy) (?:from|to) (.*?)\r?$/.exec(line);
    if (sole) {
      current.sole = sole[1] as 'new' | 'deleted';
      if (sole[1] === 'new' && sole[2] === '100755') current.exec = true;
      // A link, a submodule.
      if (!/^100(644|755)$/.test(sole[2] as string)) current.refused = 'mode';
    } else if (moved) {
      if (moved[2]?.startsWith('"')) throw refusal('path');
      current.moved = [...(current.moved ?? []), moved[2] as string];
      if (/^(rename|copy) to /.test(line)) current.refused = moved[1] as string;
    } else if (/^new mode 100(644|755)\r?$/.test(line)) current.exec = line.includes('100755');
    else if (/^old mode 100(644|755)\r?$/.test(line)) continue;
    else if (/^(old|new) mode /.test(line)) current.refused = 'mode';
    else if (/^(Binary files |GIT binary patch)/.test(line)) current.refused = 'binary';
    else if (line.startsWith('\\')) current.refused = 'no-newline';
    else if (!/^(index |(dis)?similarity index )/.test(line)) current.refused = 'format';
  }
  return sections;
}

/** Gives a file of `diff --git` its names. One that git finds none for stops the whole patch. */
function settle(file: Section, head: string): void {
  if (file.moved) {
    const [from, to] = file.moved;
    if (file.named && (file.oldPath !== from || file.newPath !== to)) throw refusal('path');
    return;
  }
  // Without `---` the name is in the first line alone, where git takes no CR.
  const path = namedTwice(file.named ? head.replace(/\r$/, '') : head);
  if (path === null) throw refusal('path');
  if (file.named) {
    if ([file.oldPath, file.newPath].some((name) => name !== null && name !== path))
      throw refusal('path');
    if (file.sole && (file.sole === 'new' ? file.oldPath : file.newPath) !== null)
      throw refusal('format');
    return;
  }
  if (file.sole !== 'new') file.oldPath = path;
  if (file.sole !== 'deleted') file.newPath = path;
}

/**
 * Those below `directory` ('' for the root). `diff --git` names files from the root, so the others are
 * left out; `diff -u` from where the command runs. git guesses where a name begins with that directory, or has
 * none, and goes on with the guess for the files after it: refused.
 */
export function readPatch(text: string, directory: string, options: PatchOptions): PatchFile[] {
  const below = (path: string) => directory === '' || pathspecMatch(path, directory);
  const files: PatchFile[] = [];
  const sections = sectionsOf(text, options);
  if (sections.length === 0)
    throw new ApplyPathFailure('No valid patches in input (allow with "--allow-empty")', 128);
  const bare = sections.filter(({ typed }) =>
    typed?.some((name) => !name.split('\t', 1)[0]?.includes('/')),
  );
  if (bare.length > 0 && bare.length < sections.length) throw refusal('path');
  for (const file of sections) {
    const { head } = file;
    if (head !== undefined) settle(file, head);
    else if (directory !== '') {
      const typed = file.typed ?? [];
      if (typed.some((name) => `/${name}`.includes(`/${directory}/`))) throw refusal('path');
      file.oldPath &&= `${directory}/${file.oldPath}`;
      file.newPath &&= `${directory}/${file.newPath}`;
    }
    if (file.named && file.hunks.length === 0 && file.refused === undefined)
      throw refusal('format');
    const names = file.moved ?? [file.oldPath, file.newPath];
    if (names.every((name) => name === null)) throw refusal('path');
    // git stops at a hunk that does not count up, whose ever it is.
    if (file.refused === 'corrupt') throw refusal('corrupt');
    if (!names.some((name) => name !== null && below(name))) continue;
    if (file.refused !== undefined) throw refusal(file.refused);
    files.push(file);
  }
  return files;
}

/** `apply.whitespace`: rifty writes what the patch says, without a word of white space. */
export function assertWhitespace(value: string | undefined): void {
  if (value === undefined || value === 'warn' || value === 'nowarn') return;
  if (/^(?:fix|strip|error|error-all)$/.test(value)) throw refusal('whitespace');
  throw new ApplyPathFailure(`unrecognized whitespace option '${value}'`, 128);
}

/** Probe the advertised post-image line, then each distance below and above it, in that order. */
function find(lines: string[], changed: boolean[], h: PatchHunk, zero: boolean) {
  const end = lines.length - h.before.length;
  const matches = (at: number) =>
    at >= 0 &&
    at <= end &&
    h.before.every(
      (line, j) =>
        !changed[at + j] &&
        (line === lines[at + j] ||
          // At the end of the file git takes no other line end than the patch has.
          ((zero || !h.atEnd) &&
            !line.endsWith('\n') &&
            lines[at + j]!.startsWith(line) &&
            /^[ \t\r\n]*$/.test(lines[at + j]!.slice(line.length)))),
    );
  if (!zero && h.oldStart <= 1) return (!h.atEnd || end === 0) && matches(0) ? 0 : -1;
  if (!zero && h.atEnd) return matches(end) ? end : -1;
  const want = Math.min(lines.length, Math.max(0, h.newStart - 1));
  for (let offset = 0; offset <= lines.length; offset++) {
    if (matches(want + offset)) return want + offset;
    if (offset && matches(want - offset)) return want - offset;
  }
  return -1;
}

function applyText(
  text: string,
  hunks: PatchHunk[],
  path: string,
  options: PatchOptions,
  notice: (message: string) => void,
): string {
  let lines: string[] = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  let changed: boolean[] = Array(lines.length).fill(false);
  for (const [number, h] of hunks.entries()) {
    const at = find(lines, changed, h, options.zero);
    if (at < 0) {
      if (options.verbose)
        notice(`error: while searching for:\n${h.before.join('').replaceAll('\r', '?')}\n`);
      throw new ApplyPatchFailure(path, h.oldStart);
    }
    const offset = at + 1 - Math.max(1, h.newStart);
    if (options.verbose && offset)
      notice(
        `Hunk #${number + 1} succeeded at ${at + 1} (offset ${offset} line${offset === 1 ? '' : 's'}).\n`,
      );
    const tail = at + h.before.length;
    lines = lines.slice(0, at).concat(h.after, lines.slice(tail));
    changed = changed.slice(0, at).concat(Array(h.after.length).fill(true), changed.slice(tail));
  }
  return lines.join('');
}

export async function applyHunks(
  g: ReturnType<typeof makeGit>,
  bytes: Uint8Array,
  file: PatchFile,
  path: string,
  options: PatchOptions,
) {
  if (file.binary) {
    const current = await g.hashBlob(bytes);
    if (file.oldPath && current !== file.base)
      throw new ApplyPathFailure(
        `the patch applies to '${path}' (${current}), which does not match the current contents.\nerror: ${path}: patch does not apply`,
      );
    const next = await inflatePatch(file.binary);
    if (file.newPath === null ? next.length !== 0 : (await g.hashBlob(next)) !== file.target)
      throw refusal('binary-result');
    return next;
  }
  if (!file.hunks.length) return bytes;
  return patchBytes(applyText(patchText(bytes), file.hunks, path, options, options.notice));
}

export type ApplySource = { kind: 'file'; path: string } | { kind: 'stdin' };

export function parseApply(args: string[], options: PatchOptions): ApplySource {
  const patchFiles: string[] = [];
  let flagsDone = false;
  for (const t of args.slice(1)) {
    if (flagsDone) {
      patchFiles.push(t);
      continue;
    }
    if (t === '--') {
      flagsDone = true;
      continue;
    }
    if (t === '-v' || t === '--verbose') {
      options.verbose = true;
      continue;
    }
    if (t === '--unidiff-zero') {
      options.zero = true;
      continue;
    }
    if (t === '--recount') {
      options.recount = true;
      continue;
    }
    if (t === '--whitespace=nowarn') {
      options.nowarn = true;
      continue;
    }
    if (t === '--3way' || t === '-3') throw new NotImplementedError('git.apply.3way');
    if (t === '--cached') throw new NotImplementedError('git.apply.cached');
    if (t === '--index') throw new NotImplementedError('git.apply.index');
    if (t === '--check') throw new NotImplementedError('git.apply.check');
    if (t === '--reverse' || t === '-R') throw new NotImplementedError('git.apply.reverse');
    if (t === '--reject') throw new NotImplementedError('git.apply.reject');
    if (t === '--binary') throw new NotImplementedError('git.apply.binary');
    if (t === '--stat') throw new NotImplementedError('git.apply.stat');
    if (t === '--numstat') throw new NotImplementedError('git.apply.numstat');
    if (t === '--summary') throw new NotImplementedError('git.apply.summary');
    if (t === '--whitespace' || t.startsWith('--whitespace='))
      throw new NotImplementedError('git.apply.whitespace');
    if (/^-p\d*$/.test(t)) throw new NotImplementedError('git.apply.strip');
    if (t.startsWith('-') && t !== '-') {
      throw new NotImplementedError(`git.apply.${t.replace(/^-+/, '')}`);
    }
    patchFiles.push(t);
  }
  if (patchFiles.length === 0) return { kind: 'stdin' };
  if (patchFiles.length > 1) throw new NotImplementedError('git.apply.multiple-files');
  const patchFile = patchFiles[0] as string;
  return patchFile === '-' ? { kind: 'stdin' } : { kind: 'file', path: patchFile };
}

type ApplyAction =
  | { kind: 'delete'; filepath: string }
  | { kind: 'write'; filepath: string; content: Uint8Array; exec: boolean | undefined };

export async function planApply(
  g: ReturnType<typeof makeGit>,
  fs: ReturnType<typeof commandFileSystem>,
  vfs: NonNullable<ReturnType<typeof asyncVfs>>,
  root: string,
  files: PatchFile[],
  options: PatchOptions,
): Promise<ApplyAction[]> {
  const seen = new Set<string>();
  const actions: ApplyAction[] = [];
  for (const file of files) {
    if (
      file.hunks.length === 0 &&
      !file.binary &&
      file.exec === undefined &&
      file.oldPath !== null &&
      file.newPath !== null
    )
      throw new NotImplementedError('git.apply.mode');
    const target = file.newPath ?? file.oldPath;
    if (target === null) throw new NotImplementedError('git.apply.format');
    if (file.oldPath !== null && file.newPath !== null && file.oldPath !== file.newPath) {
      throw new NotImplementedError('git.apply.rename');
    }
    if (seen.has(target)) throw new NotImplementedError('git.apply.duplicate-path');
    seen.add(target);

    const abs = normalizePath(joinPath(root, target));
    if (options.verbose) options.notice(`Checking patch ${target}...\n`);
    // git writes through no link. A final one is to it a file that holds its target.
    const stat = lstatOrNull(fs, abs);
    const below = joinPath(fs.canonical(root, true, true), dirname(target));
    const beyond = fs.canonical(dirname(abs), true, true) !== normalizePath(below);
    if (file.oldPath !== null && !stat)
      throw new ApplyPathFailure(`${target}: No such file or directory`);
    if (beyond)
      throw new ApplyPathFailure(
        file.newPath === null
          ? `reading from '${target}' beyond a symbolic link\nerror: ${target}: patch does not apply`
          : `affected file '${target}' is beyond a symbolic link`,
      );
    if (file.oldPath === null && stat)
      throw new ApplyPathFailure(`${target}: already exists in working directory`);
    if (stat?.isSymbolicLink) {
      if (file.regular) throw new ApplyPathFailure(`${target}: wrong type`);
      await applyHunks(g, patchBytes(fs.readlinkSync(abs)), file, target, options);
      throw new NotImplementedError('git.apply.symlink', target);
    }
    const currentBytes = stat ? await vfs.readFile(abs) : new Uint8Array();
    const next = await applyHunks(g, currentBytes, file, target, options);
    if (file.newPath === null) {
      if (next.length) throw new ApplyPatchFailure(target, file.hunks[0]?.oldStart ?? 0);
      actions.push({ kind: 'delete', filepath: target });
    } else {
      actions.push({ kind: 'write', filepath: target, content: next, exec: file.exec });
    }
  }
  return actions;
}
