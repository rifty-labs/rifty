/**
 * The files of a text patch, named from the root of the repository. Patch and files are read one
 * character a byte (Latin-1), as git reads bytes: what they hold is written back as it was.
 */
import { pathspecMatch } from '@riftydev/git';
import { NotImplementedError, bytesToString } from '@riftydev/io';
import { isAbsolute } from '@riftydev/vfs/internal';

interface PatchLine {
  op: ' ' | '-' | '+';
  text: string;
}

export interface PatchHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: PatchLine[];
}

export interface PatchFile {
  oldPath: string | null;
  newPath: string | null;
  hunks: PatchHunk[];
  exec?: boolean;
}

interface Section extends PatchFile {
  /** Its `diff --git` line; `diff -u` writes none. */
  head?: string;
  sole?: 'new' | 'deleted';
  /** Has `---` and `+++`. */
  named?: boolean;
  /** The names as they stand in a patch of `diff -u`. */
  typed?: string[];
  /** After a `diff --git` line alone: below a directory git takes its names in ways not followed here. */
  stray?: boolean;
  /** `rename from`, `rename to`. */
  moved?: [string, string];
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

/** git takes one directory off, whatever its name: `a/`, `old/`, those of `diff.mnemonicPrefix`. */
function nameOf(raw: string, plain: boolean, bare = plain): string | null {
  const token = raw.replace(/\r$/, '').split('\t', 1)[0] ?? '';
  // git ends a name there.
  if (token.includes('\0')) throw refusal('path');
  // A date or a time after a space is none of the name.
  if (!raw.includes('\t') && / (\d{4}-\d\d-\d\d|\d\d:\d\d:\d\d)/.test(token)) throw refusal('path');
  if (token === '/dev/null' || (plain && isNoTime(raw))) return null;
  const at = token.indexOf('/');
  if (token.startsWith('"') || isAbsolute(token) || (at < 0 && !bare)) throw refusal('path');
  const parts = token.slice(at + 1).split('/');
  if (parts[0] === '' || parts.some((p) => p === '.' || p === '..' || p.toLowerCase() === '.git'))
    throw refusal('path');
  const names = parts.filter((p) => p !== '');
  if (names.length === 0) throw refusal('path');
  return names.join('/');
}

const execChange = /^old mode 100(644\r?\nnew mode 100755|755\r?\nnew mode 100644)\r?$/;
/** `\ No newline at end of file`, in any language, as git tells it. */
const endMark = /^\\ .{9}/;

/** The path a `diff --git a/x b/x` names twice: it may have spaces. */
function namedTwice(line: string): string | null {
  const names = line.slice('diff --git '.length);
  if (names.includes('\0')) throw refusal('path');
  const below = (name: string) => name.slice(name.indexOf('/') + 1);
  for (let at = names.indexOf(' '); at > 0; at = names.indexOf(' ', at + 1)) {
    const [one, two] = [names.slice(0, at), names.slice(at + 1)];
    if (one.includes('/') && two.includes('/') && below(one) === below(two))
      return nameOf(one, false);
  }
  return null;
}

/**
 * `lines` from `at`, a `@@` line; the hunk ends where its counts say, `last` is its last line. git stops
 * at one that does not count up, whose ever it is.
 */
function readHunk(lines: readonly string[], at: number) {
  const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[at] ?? '');
  if (!match) throw refusal('corrupt');
  const hunk: PatchHunk = {
    oldStart: Number(match[1]),
    oldLines: Number(match[2] ?? 1),
    newStart: Number(match[3]),
    newLines: Number(match[4] ?? 1),
    lines: [],
  };
  let [old, now] = [0, 0];
  let noNewline = false;
  let last = at;
  while (old < hunk.oldLines || now < hunk.newLines) {
    const line = lines[++last] ?? '';
    // An empty line of context, without its space: `diff.suppressBlankEmpty`, editors.
    const op = line === '' && last < lines.length ? ' ' : line[0];
    if (hunk.lines.length > 0 && endMark.test(line) && !endMark.test(lines[last - 1] as string)) {
      noNewline = true;
      continue;
    }
    if (op !== ' ' && op !== '-' && op !== '+') throw refusal('corrupt');
    if (op !== '+') old++;
    if (op !== '-') now++;
    if (old > hunk.oldLines || now > hunk.newLines) throw refusal('corrupt');
    hunk.lines.push({ op, text: line.slice(1) });
  }
  // Nor does git take one that changes nothing.
  if (hunk.lines.every(({ op }) => op === ' ')) throw refusal('corrupt');
  return { hunk, last, noNewline };
}

function sectionsOf(text: string): Section[] {
  // CR is data inside a hunk. Strip it only when reading a header.
  const lines = text.split('\n');
  // A last line without its LF: git takes it for no line of a hunk or of a header.
  const cut = lines.pop() as string;
  const blank = (line: string) => line === '' || line === '\r';
  // Header lines rifty does not read.
  const unread = /^(index |(dis)?similarity index )/;
  const sections: Section[] = [];
  let current: Section | undefined;
  // git ends a patch at a blank line, and at one it does not know. What follows, up to the next patch, it
  // does not read; but a hunk there stops them all.
  let ended = false;
  // A `diff --git` line with no header line after it is no patch. One without its names stops them
  // all, unless less than 6 bytes follow it, which git does not read.
  let lone = -1;
  // git keeps its names for the next patch: they stop another `diff --git` and a new file of `diff -u`.
  let stray: string | undefined;
  const drop = () => {
    if (lone < 0) return;
    stray = sections.pop()?.head as string;
    const few = [...lines.slice(lone + 1), cut].join('\n').length < 6;
    if (!few && namedTwice(stray) === null) throw refusal('path');
    [current, lone, ended] = [sections.at(-1), -1, true];
  };
  const start = (head?: string): Section => {
    current = { oldPath: null, newPath: null, hunks: [], ...(head === undefined ? {} : { head }) };
    sections.push(current);
    ended = false;
    return current;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    if (blank(line)) {
      drop();
      ended = true;
      continue;
    }
    if (line.startsWith('diff --git ')) {
      drop();
      if (stray !== undefined) throw refusal('format');
      start(line);
      lone = i;
      continue;
    }
    lone = -1;
    // Another file of `diff -u` after one that has its names: no line of a hunk begins with `@@`.
    const names =
      line.startsWith('--- ') &&
      lines[i + 1]?.startsWith('+++ ') &&
      ((!current?.named && !ended) || lines[i + 2]?.startsWith('@@ -'));
    if (names) {
      // A patch in the text of what could not be read, or another file: not to be told apart.
      if (current?.refused !== undefined && (current.named || ended))
        throw refusal(current.refused);
      const file: Section = !current || current.named || ended ? start(stray) : current;
      file.named = true;
      const plain = file.head === undefined;
      file.newPath = nameOf((lines[++i] as string).slice(4), plain);
      // git takes no name without a directory for a deletion.
      file.oldPath = nameOf(line.slice(4), plain, plain && file.newPath !== null);
      if (stray !== undefined && file.oldPath === null) throw refusal('format');
      file.stray = stray !== undefined;
      stray = undefined;
      if (plain)
        file.typed = [line, lines[i] as string]
          .map((each) => each.slice(4))
          .filter((n) => !n.startsWith('/dev/null'));
      continue;
    }
    if (!ended && current?.named && line.startsWith('@@ ')) {
      const { hunk, last, noNewline } = readHunk(lines, i);
      current.hunks.push(hunk);
      if (noNewline) current.refused ??= 'no-newline';
      i = last;
      continue;
    }
    if (line.startsWith('@@ -')) throw refusal('corrupt');
    if (ended) continue;
    if (!current) throw refusal('format');
    if (current.hunks.length > 0 || current.head === undefined) {
      // No header line here.
      if (endMark.test(line)) current.refused ??= 'no-newline';
      else {
        if (!unread.test(line)) current.refused ??= 'format';
        ended = true;
      }
      continue;
    }
    const next = lines[i + 1] ?? '';
    const sole = /^(new|deleted) file mode ([0-7]{6})\r?$/.exec(line);
    const from = /^(rename|copy) from ([^\r]+)\r?$/.exec(line);
    const to = /^(rename|copy) to ([^\r]+)\r?$/.exec(next);
    if (sole && (current.sole ?? sole[1]) === sole[1]) {
      current.sole = sole[1] as 'new' | 'deleted';
      current.exec = sole[1] === 'new' && sole[2] === '100755';
      // A link, a submodule.
      if (!/^100(644|755)$/.test(sole[2] as string)) current.refused ??= 'mode';
    } else if (from && from[1] === to?.[1] && !current.moved) {
      current.moved = [from[2] as string, to?.[2] as string];
      if (current.moved.some((name) => name.startsWith('"'))) throw refusal('path');
      current.refused ??= from[1] as string;
      i++;
    } else if (execChange.test(`${line}\n${next}`)) {
      current.refused ??= 'mode';
      i++;
    } else if (/^(Binary files .* differ|GIT binary patch)$/.test(line)) {
      current.refused ??= 'binary';
      ended = true;
    } else if (/^(--- |\+\+\+ |(old|new|deleted) |rename |copy )/.test(line)) {
      // Half of a pair, or not as git writes it: git stops, whose ever it is.
      throw refusal('format');
    } else if (!unread.test(line)) {
      current.refused ??= 'format';
      ended = true;
    }
  }
  drop();
  // A line cut short: git stops at a hunk header, skips any other line that rifty does not skip.
  if (cut.startsWith('@@ -')) throw refusal('corrupt');
  if (!ended && !blank(cut) && !unread.test(cut) && !cut.startsWith('diff --git ')) {
    if (!current) throw refusal('format');
    current.refused ??= cut.startsWith('\\') && current.hunks.length > 0 ? 'no-newline' : 'format';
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
export function readPatch(patch: Uint8Array, cwd: string): PatchFile[] {
  const directory = bytesToString(new TextEncoder().encode(cwd), 'latin1');
  const below = (path: string) => directory === '' || pathspecMatch(path, directory);
  const files: PatchFile[] = [];
  const sections = sectionsOf(bytesToString(patch, 'latin1'));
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
    // git stops at a patch that changes nothing, also of a file it leaves out.
    const changes =
      file.hunks.length > 0 ||
      (file.sole && !(file.named && file.refused === undefined)) ||
      file.moved ||
      file.refused === 'mode' ||
      file.refused === 'binary';
    const none = file.sole === 'new' ? 'oldLines' : 'newLines';
    if (!changes || (file.sole && (file.moved || file.hunks.some((hunk) => hunk[none] > 0))))
      throw refusal(file.refused ?? 'format');
    const names = file.moved ?? [file.oldPath, file.newPath];
    if (names.every((name) => name === null)) throw refusal('path');
    if (!names.some((name) => name !== null && below(name))) continue;
    if (file.refused !== undefined) throw refusal(file.refused);
    if (file.stray && directory !== '') throw refusal('format');
    files.push({ ...file, oldPath: utf8(file.oldPath), newPath: utf8(file.newPath) });
  }
  return files;
}

/** A name of the patch as the files have it. One that is not UTF-8 has no file here. */
function utf8(name: string | null): string | null {
  if (name === null) return null;
  try {
    const bytes = Uint8Array.from(name, (c) => c.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw refusal('path');
  }
}

/** A file's text, one character a byte. */
export const fileText = (bytes: Uint8Array): string => bytesToString(bytes, 'latin1');

/** `apply.whitespace`: rifty writes what the patch says, without a word of white space. */
export function assertWhitespace(value: string | undefined): void {
  if (value === undefined || value === 'warn' || value === 'nowarn') return;
  if (/^(?:fix|strip|error|error-all)$/.test(value)) throw refusal('whitespace');
  throw new ApplyPathFailure(`unrecognized whitespace option '${value}'`, 128);
}

function linesOf(text: string): string[] {
  if (text === '') return [];
  if (!text.endsWith('\n')) throw refusal('no-newline');
  return text.slice(0, -1).split('\n');
}

/**
 * git looks for the lines of a hunk, as measured without settings: one whose old lines begin at 0 or 1
 * stands only at the beginning, one with no context below only at the end of the file. rifty takes the
 * place the hunk names and refuses where git would take another.
 */
export function applyHunks(text: string, hunks: readonly PatchHunk[], filepath: string): string {
  let image = linesOf(text);
  let [grown, done] = [0, 0];
  for (const { oldStart, oldLines, newStart, newLines, lines } of hunks) {
    const side = (left: string) => lines.filter(({ op }) => op !== left).map((line) => line.text);
    const [old, now] = [side('+'), side('-')];
    const toEnd = lines.at(-1)?.op !== ' ';
    const fits = (at: number): boolean =>
      (oldStart > 1 || at === 0) &&
      (toEnd ? at + old.length === image.length : at + old.length <= image.length) &&
      old.every((line, i) => image[at + i] === line);
    // `-5,0` stands after line 5.
    const at = (oldLines === 0 ? oldStart : oldStart - 1) + grown;
    const named = newLines === 0 ? newStart : newStart - 1;
    if (at < done || !fits(at) || named !== at) {
      const places = [...image.keys(), image.length].filter(fits);
      if (places.length === 0) throw new ApplyPatchFailure(filepath, oldStart);
      if (places.length > 1 || places[0] !== at || at < done) throw refusal('offset');
    }
    image = [...image.slice(0, at), ...now, ...image.slice(at + old.length)];
    grown += now.length - old.length;
    done = at + now.length;
  }
  return image.length === 0 ? '' : `${image.join('\n')}\n`;
}
