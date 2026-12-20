import { NotImplementedError } from '@riftydev/io';
import { ProjectToolError } from './files.ts';
import {
  EMPTY,
  type FilePatch,
  type Placed,
  type ReadFile,
  type ReadHunk,
  applyHunks,
  oneReading,
} from './patch-place.ts';

export type { FilePatch, PatchHunk } from './patch-place.ts';

/**
 * Unified-diff engine behind `apply_patch` — main's (ADR-0424) with four gates (ADR-0582 §3):
 * `copy` throws, a rename onto an existing file rejects, a file in two diffs rejects, and one file
 * spelled two ways on `---`/`+++` is one edit (paths compared canonically); and no hunk lost or
 * misapplied — such a patch rejects whole (`readPatch`); hunk bodies recounted, the header's counts
 * never decide where one ends (#683). Otherwise:
 * accepts standard unified diffs (what models emit), rejects on ANY hunk
 * mismatch (no fuzz — every context/deletion line must match exactly),
 * reporting the failing hunk. Position drift alone is tolerated: a hunk whose
 * line numbers are stale still applies when its exact old text matches at
 * exactly one position. Pure module. Failures: `ProjectToolError` (`patch-*`).
 */

export interface PlannedChange {
  readonly path: string;
  readonly action: 'write' | 'delete';
  /** Present for `write`. */
  readonly content?: string;
}

function malformed(message: string, detail: { path?: string; hunk?: string } = {}) {
  return new ProjectToolError('patch-malformed', message, detail);
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function stripDiffPath(raw: string): string | null {
  const path = diffPath(raw.replace(/\r$/, ''));
  if (path === '/dev/null') return null;
  return path.replace(/^[ab]\//, '');
}

function diffPath(raw: string): string {
  if (!raw.startsWith('"')) {
    const path = raw.split('\t')[0] ?? '';
    if (!path) throw malformed('empty file path');
    return path;
  }
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  const escapes: Record<string, number> = {
    a: 7,
    b: 8,
    t: 9,
    n: 10,
    v: 11,
    f: 12,
    r: 13,
    '\\': 92,
    '"': 34,
    "'": 39,
    '?': 63,
  };
  for (let index = 1; index < raw.length; ) {
    const char = raw[index];
    if (char === '"') {
      if (index + 1 < raw.length && raw[index + 1] !== '\t')
        throw malformed('invalid quoted path suffix');
      try {
        return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
          Uint8Array.from(bytes),
        );
      } catch (error) {
        // The decoder's own error stays the cause (and the agent tool's text).
        throw new ProjectToolError(
          'patch-malformed',
          error instanceof Error ? error.message : String(error),
          { cause: error },
        );
      }
    }
    if (char === '\\') {
      index++;
      const octal = /^[0-7]{1,3}/.exec(raw.slice(index))?.[0];
      if (octal) {
        const value = Number.parseInt(octal, 8);
        if (value > 255) throw malformed('invalid quoted path byte');
        bytes.push(value);
        index += octal.length;
      } else {
        const value = escapes[raw[index] ?? ''];
        if (value === undefined) throw malformed('invalid quoted path escape');
        bytes.push(value);
        index++;
      }
    } else {
      const value = raw.codePointAt(index);
      if (value === undefined) throw malformed('incomplete quoted path');
      const text = String.fromCodePoint(value);
      bytes.push(...encoder.encode(text));
      index += text.length;
    }
  }
  throw malformed('unterminated quoted path');
}

/** A diff path as one project-relative key: `.`/empty segments dropped, `..` folded. */
export function canonicalPatchPath(path: string): string {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..' && parts.length > 0 && parts.at(-1) !== '..') parts.pop();
    else parts.push(part);
  }
  return (path.startsWith('/') ? '/' : '') + parts.join('/');
}

/**
 * A diff command: `diff --git` opens a git header (up to the next pair); another (`diff -u a b`,
 * hg's `diff -r x -r y f`, or prose like it) only ends the previous file's hunks.
 */
const DIFF_COMMAND = /^diff -\S/;
/** A git diff header: it ends a git header zone (`git show` of a merge prints `diff --cc`). */
const GIT_DIFF = /^diff --(?:git|cc|combined) /;
/** `git format-patch`'s signature (its space possibly trimmed) then git's version: a trailer. */
const SIGNATURE = /^-- ?\r?$/;
/** Reads as an edit in a git header: `-`, `+`, `\`, or a leading space with content. */
const HEADER_EDIT = /^(?:[-+\\]| [ \t]*\S)/;
/** A hunk body line: context, a deletion, an addition, a `\ ` marker (git's), or an empty line. */
const BODY = /^(?:[ +-]|\\ |$)/;
/** Ends a hunk's run as a separator: empty or blank, not starting with a space (context, as in git). */
const SEPARATOR = /^(?! )[ \t]*\r?$/;
/** A Markdown fence line: three or more backticks or tildes. */
const FENCE = /^(`{3,}|~{3,})/;
/** An edit line: `-`/`+` first; a bare `---` (a Markdown rule, `git format-patch`'s stat cut) is none. */
const EDIT = /^(?!---\r?$)[-+]/;
/** `git format-patch`'s mbox separator: the next mail of a series. */
const MBOX = /^From [0-9a-f]{40} Mon Sep 17 00:00:00 2001\r?$/;
const GIT_VERSION = /^\d+\.\d+\.\d+(?:\.[\w-]+)*(?: \([^)]*\))?\r?$/;

/** What each input line of a patch is (`patchLineRoles`); every line gets exactly one. */
export type PatchLineRole =
  | 'prose'
  | 'header'
  | 'file-header'
  | 'hunk-header'
  | 'body'
  | 'marker'
  | 'signature';

/** The git header lines of one file diff that change what it does. */
interface GitHeader {
  renameFrom?: { path: string; line: string };
  renameTo?: { path: string; line: string };
  created?: string;
  deleted?: string;
  mode?: boolean;
}

/** Records a git header line; false for a line that is no header (prose, skipped). */
function gitHeaderLine(
  line: string,
  header: GitHeader,
  canonical: (path: string) => string,
): boolean {
  const rename = /^rename (from|old|to|new) (.*?)\r?$/.exec(line);
  if (/^(?:index|similarity index|dissimilarity index) /.test(line)) return true;
  if (/^copy (?:from|to) /.test(line)) throw new NotImplementedError('agent.apply_patch.copy');
  if (/^(?:old|new) mode /.test(line)) header.mode = true;
  else if (line.startsWith('new file mode ')) header.created = line;
  else if (line.startsWith('deleted file mode ')) header.deleted = line;
  else if (rename) {
    const named = { path: canonical(diffPath(rename[2] ?? '')), line };
    if (rename[1] === 'from' || rename[1] === 'old') header.renameFrom = named;
    else header.renameTo = named;
  } else return false;
  return true;
}

/** A `---` line followed by a `+++` line: a file header, wherever it stands. */
function fileHeaderAt(lines: readonly string[], at: number): boolean {
  return (lines[at] ?? '').startsWith('--- ') && (lines[at + 1] ?? '').startsWith('+++ ');
}

/** `-- ` (or `--`) then git's version, then an empty line or the end: `git format-patch`'s signature. */
function signatureAt(lines: readonly string[], at: number): boolean {
  return (
    SIGNATURE.test(lines[at] ?? '') &&
    GIT_VERSION.test(lines[at + 1] ?? '') &&
    (at + 2 >= lines.length || EMPTY.test(lines[at + 2] ?? ''))
  );
}

/** A fence line that closes the fence `open` (CommonMark: its character, as long or longer, bare). */
function closesFence(line: string, open: string): boolean {
  const mark = /^(`{3,}|~{3,})[ \t]*\r?$/.exec(line)?.[1];
  return mark !== undefined && mark[0] === open[0] && mark.length >= open.length;
}

/** A git header no `---`/`+++` pair followed: the change it names would be lost. */
function headerOnly(header: GitHeader): void {
  if (header.renameFrom || header.renameTo)
    throw new NotImplementedError('agent.apply_patch.rename');
  if (header.created || header.deleted)
    throw new NotImplementedError('agent.apply_patch.empty-file');
  if (header.mode) throw new NotImplementedError('agent.apply_patch.mode');
}

function contradiction(
  header: GitHeader,
  line: string,
  oldPath: string | null,
  newPath: string | null,
  canonical: (path: string) => string,
): void {
  const differs = (named: { path: string } | undefined, path: string | null) =>
    named !== undefined && (path === null || named.path !== canonical(path));
  const against =
    (differs(header.renameFrom, oldPath) && header.renameFrom?.line) ||
    (differs(header.renameTo, newPath) && header.renameTo?.line) ||
    (oldPath !== null && header.created) ||
    (newPath !== null && header.deleted);
  if (against)
    throw malformed(`malformed patch — "${line}" contradicts "${against}"`, {
      path: newPath ?? oldPath ?? undefined,
    });
}

interface FileBuilder {
  readonly oldPath: string | null;
  readonly newPath: string | null;
  readonly hunks: ReadHunk[];
  newNoTrailingNewline: boolean;
}

/**
 * The one reader (ADR-0582 §3): gives every line a role and rejects the whole patch rather than
 * lose or misapply a hunk. (1) Every `@@` line is a hunk of a file whose header was read; the hunks
 * of one file follow one another directly. (2) A body is recounted, never taken from the header's
 * counts (`readHunk`); the next `@@` (directly or after empty lines), a file header, a signature or
 * the end ends it; any other line is prose only if no edit follows before the next `@@`, file
 * header, `diff -…` line or fence — else it could be a body line that lost its prefix and the patch
 * rejects. (3) A git header is one zone from `diff --git` to the
 * next `---`/`+++` pair, git diff header, `@@` line or end: header lines in it are the header's,
 * prose is skipped, an edit-like line rejects; a pair keeps the header (checked against it),
 * anything else makes it header-only and what it names throws. (4) Everything else is prose.
 * Throws in patch order: main's errors and the gates (copy before repeat, at each file header)
 * where main raised them.
 */
function readPatch(
  patch: string,
  canonical: (path: string) => string,
): { files: ReadFile[]; roles: PatchLineRole[] } {
  const lines = patch.split('\n');
  if (lines.some((line) => /^(?:GIT binary patch|Binary files .+ differ)\r?$/.test(line)))
    throw new NotImplementedError('agent.apply_patch.binary');
  const roles: PatchLineRole[] = lines.map(() => 'prose');
  const files: FileBuilder[] = [];
  const seen = new Set<string>();
  // Paths named by `copy from`/`copy to` prose (outside a git header), as main read them; dropped
  // at each `diff --git` line and file header, so they apply only to the file diff right after.
  let copyFrom = new Set<string>();
  let copyTo = new Set<string>();
  let zone: 'prose' | 'header' | 'hunks' = 'prose';
  // The Markdown fence open outside hunk bodies (its opening mark).
  let open: string | undefined;
  const fence = (line: string) => {
    const mark = FENCE.exec(line)?.[1];
    if (open === undefined) open = mark;
    else if (closesFence(line, open)) open = undefined;
  };
  // In 'header': the first line that reads as an edit, judged where the zone ends.
  let editInHeader: string | undefined;
  // 'hunks': right after a hunk's run; `clean` — no separator since the body: the next `@@`
  // continues the file only then.
  let clean = false;
  let header: GitHeader = {};
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    const file = files.at(-1);
    if (line.startsWith('--- ')) {
      const oldPath = stripDiffPath(line.slice(4));
      const plusLine = lines[i + 1] ?? '';
      if (!plusLine.startsWith('+++ ')) {
        throw malformed(`malformed patch — "${line}" is not followed by a +++ line`);
      }
      if (zone === 'header' && editInHeader !== undefined)
        throw malformed(`malformed patch — "${editInHeader}" is not a git header line`);
      const newPath = stripDiffPath(plusLine.slice(4));
      if (oldPath === null && newPath === null) {
        throw malformed('malformed patch — both sides are /dev/null');
      }
      contradiction(header, line, oldPath, newPath, canonical);
      // A copy that names this rename-shaped diff: main wrote the new path and deleted the source.
      // A copy line naming other paths, or before a diff of one path, is prose.
      const renameShaped =
        oldPath !== null && newPath !== null && canonical(oldPath) !== canonical(newPath);
      // Either spelling: under `git diff --no-prefix` a directory `a/` or `b/` is a real path.
      const names = (raw: string, path: string | null, copied: Set<string>) =>
        path !== null &&
        (copied.has(canonical(path)) || copied.has(canonical(diffPath(raw.replace(/\r$/, '')))));
      const named =
        names(line.slice(4), oldPath, copyFrom) || names(plusLine.slice(4), newPath, copyTo);
      if (renameShaped && named) throw new NotImplementedError('agent.apply_patch.copy');
      copyFrom = new Set();
      copyTo = new Set();
      // main planned two writes of one file: a partial write when the second fails.
      for (const key of new Set(
        [oldPath, newPath].flatMap((path) => (path === null ? [] : [canonical(path)])),
      )) {
        if (seen.has(key))
          throw new ProjectToolError('patch-path-repeated', `${key} appears twice in the patch`, {
            path: key,
          });
        seen.add(key);
      }
      if (!HUNK_RE.test(lines[i + 2] ?? '')) {
        throw malformed(`malformed patch — no hunks for ${newPath ?? oldPath ?? '(unknown)'}`, {
          path: newPath ?? oldPath ?? undefined,
        });
      }
      roles[i] = 'file-header';
      roles[i + 1] = 'file-header';
      files.push({ oldPath, newPath, hunks: [], newNoTrailingNewline: false });
      zone = 'hunks';
      clean = true;
      header = {};
      i += 2;
      continue;
    }
    // In a git header zone, a non-git `diff -…` line is prose like any other (see below).
    if (DIFF_COMMAND.test(line) && !(zone === 'header' && !GIT_DIFF.test(line))) {
      if (zone === 'header') headerOnly(header);
      const git = line.startsWith('diff --git ');
      if (git) {
        copyFrom = new Set();
        copyTo = new Set();
      }
      roles[i] = git ? 'header' : 'prose';
      zone = git ? 'header' : 'prose';
      editInHeader = undefined;
      header = {};
      i += 1;
      continue;
    }
    if (line.startsWith('@@')) {
      const path = file?.newPath ?? file?.oldPath ?? undefined;
      if (!HUNK_RE.test(line))
        throw malformed(`malformed patch — invalid hunk header "${line}"`, { path, hunk: line });
      if (zone === 'hunks' && clean && file) {
        const read = readHunk(lines, i, file, roles, open);
        i = read.next;
        clean = read.clean;
        continue;
      }
      if (zone === 'header') headerOnly(header);
      throw malformed(
        `malformed patch — hunk "${line}" has no file header (--- / +++) right before it; the hunks of one file follow one another directly`,
        { hunk: line },
      );
    }
    const signature = signatureAt(lines, i);
    if (zone === 'header') {
      // One zone from `diff --git` to the next pair, git diff header, `@@` line or end: a header
      // line of a kind the engine knows is the header's wherever it stands (a copy throws); blank
      // lines, prose and a signature are skipped; a line that reads as an edit rejects if the zone
      // ends at a pair (it stands between the header and its pair) — otherwise it belongs to the
      // next section (a `git log -p` message).
      if (signature) {
        roles[i] = 'signature';
        roles[i + 1] = 'signature';
        i += 2;
        continue;
      }
      fence(line);
      if (HEADER_EDIT.test(line)) editInHeader ??= line;
      else if (gitHeaderLine(line, header, canonical)) roles[i] = 'header';
      i += 1;
      continue;
    }
    // A signature or prose (`readHunk`) ended the hunk's run: the file's hunks end.
    if (zone === 'hunks') zone = 'prose';
    if (signature) {
      roles[i] = 'signature';
      roles[i + 1] = 'signature';
      zone = 'prose';
      i += 2;
      continue;
    }
    const copy = /^copy (from|to) (.*?)\r?$/.exec(line);
    if (copy) {
      // git quotes unusual names; a line that does not unquote is prose.
      let path = copy[2] ?? '';
      try {
        path = diffPath(path);
      } catch {}
      (copy[1] === 'from' ? copyFrom : copyTo).add(canonical(path));
    }
    fence(line);
    i += 1;
  }
  if (zone === 'header') headerOnly(header);
  if (files.length === 0) {
    throw malformed('no file diffs found — expected a standard unified diff');
  }
  return {
    files: files.map(({ oldPath, newPath, hunks, newNoTrailingNewline }) => ({
      oldPath,
      newPath,
      hunks,
      newNoTrailingNewline,
    })),
    roles,
  };
}

/**
 * One hunk at `lines[start]`, its counts ignored (#683): its run is every line after it that reads
 * as body or is a separator, up to a file header or a signature; the run's trailing separators
 * part it from what follows, the rest is the body. The line after the run (`stop`) is the next
 * `@@`, a file header, a signature or the end; any other line is prose only if no edit follows it
 * before the next `@@`, file header, `diff -…` line or fence (past the patch's closing fence: only
 * if a fence follows) — else it could be a body line that lost its prefix, edits behind it. A `+++`
 * line in the body is half a file header. The header's number means the line after which the hunk
 * goes when it counts no old line, else its first old line: a header and body that disagree on
 * having old lines leave it unknown. Counts never end a body, but counts that end it exactly at an
 * empty line with edits after it say the rest may be prose: rejected.
 */
function readHunk(
  lines: readonly string[],
  start: number,
  file: FileBuilder,
  roles: PatchLineRole[],
  open: string | undefined,
): { next: number; clean: boolean } {
  const header = lines[start] ?? '';
  const match = HUNK_RE.exec(header);
  if (!match) throw new Error('unreachable: readHunk without a hunk header');
  const path = file.newPath ?? file.oldPath ?? undefined;
  const oldStart = Number(match[1]);
  const oldCount = match[2] === undefined ? 1 : Number(match[2]);
  const newCount = match[4] === undefined ? 1 : Number(match[4]);
  roles[start] = 'hunk-header';
  let next = start + 1;
  while (
    next < lines.length &&
    (BODY.test(lines[next] ?? '') || SEPARATOR.test(lines[next] ?? '')) &&
    !fileHeaderAt(lines, next) &&
    !signatureAt(lines, next)
  )
    next += 1;
  let end = next;
  while (end > start + 1 && SEPARATOR.test(lines[end - 1] ?? '')) end -= 1;
  // The patch text's final newline ends the last line; it is no empty line.
  let blanks: string[] = [];
  while (
    end + blanks.length < Math.min(next, lines.length - 1) &&
    EMPTY.test(lines[end + blanks.length] ?? '')
  )
    blanks.push(lines[end + blanks.length] ?? '');
  const unexpected = (line: string) =>
    malformed(`malformed patch — unexpected line "${line}" inside hunk ${header}`, {
      path,
      hunk: header,
    });
  let lastEdit = start;
  for (let i = start + 1; i < end; i += 1) if (EDIT.test(lines[i] ?? '')) lastEdit = i;
  const oldLines: string[] = [];
  const newLines: string[] = [];
  let lastSide: 'old' | 'new' | 'both' = 'both';
  for (let i = start + 1; i < end; i += 1) {
    const body = lines[i] ?? '';
    roles[i] = 'body';
    if (body.startsWith(' ')) {
      oldLines.push(body.slice(1));
      newLines.push(body.slice(1));
      lastSide = 'both';
    } else if (body.startsWith('-')) {
      oldLines.push(body.slice(1));
      lastSide = 'old';
    } else if (body.startsWith('+') && !body.startsWith('+++ ')) {
      newLines.push(body.slice(1));
      lastSide = 'new';
    } else if (body.startsWith('\\ ')) {
      // "\ No newline at end of file" — only the NEW side changes output.
      if (lastSide !== 'old') file.newNoTrailingNewline = true;
      roles[i] = 'marker';
    } else if (body === '') {
      // An empty context line whose space was stripped — unless the counts end the hunk here and
      // an edit follows (a `- bullet` of prose after the patch).
      let after = i;
      while (lines[after] === '') after += 1;
      if (
        i < lastEdit &&
        EDIT.test(lines[after] ?? '') &&
        oldLines.length === oldCount &&
        newLines.length === newCount
      ) {
        throw malformed(
          `malformed patch — hunk ${header} counts its lines up to the blank line before "${lines[after]}": the lines after it may be no part of it`,
          { path, hunk: header },
        );
      }
      oldLines.push(body);
      newLines.push(body);
      lastSide = 'both';
    } else throw unexpected(body);
  }
  const stop = lines[next] ?? '';
  // Empty lines before the next `@@` that the counts take are empty context, as main read them;
  // else they part two hunks a dropped file header could have parted: the `@@` is an orphan.
  const gap = next - end;
  if (
    HUNK_RE.test(stop) &&
    gap > 0 &&
    blanks.length === gap &&
    blanks.every((blank) => blank === '') &&
    oldLines.length + gap === oldCount &&
    newLines.length + gap === newCount
  ) {
    for (; end < next; end += 1) roles[end] = 'body';
    oldLines.push(...blanks);
    newLines.push(...blanks);
    blanks = [];
  }
  if (
    next < lines.length &&
    !stop.startsWith('@@') &&
    !fileHeaderAt(lines, next) &&
    !signatureAt(lines, next) &&
    !MBOX.test(stop)
  ) {
    // The lines up to the patch's next structure: edits among them would be lost. Past the fence
    // that closes the patch's they are prose — unless the patch goes on after them (a hunk, a file
    // header, a `diff` line, a fence that could close it again): then that fence was the file's.
    const closing = open !== undefined && closesFence(stop, open);
    let after = next + 1;
    let edit = false;
    for (; after < lines.length; after += 1) {
      const line = lines[after] ?? '';
      if (line.startsWith('@@') || fileHeaderAt(lines, after) || DIFF_COMMAND.test(line)) break;
      if (MBOX.test(line) || signatureAt(lines, after) || (closing && FENCE.test(line))) break;
      edit ||= EDIT.test(line);
    }
    const last = lines[after] ?? '';
    const goesOn =
      after < lines.length &&
      !MBOX.test(last) &&
      !signatureAt(lines, after) &&
      (!FENCE.test(last) || (open !== undefined && closesFence(last, open)));
    // An empty body: the line after the header is its body, mangled.
    if (end === start + 1 || (edit && (!closing || goesOn))) throw unexpected(stop);
  }
  if (end === start + 1 && (oldCount > 0 || newCount > 0))
    throw malformed(
      `malformed patch — hunk ${header} has no body, but its header counts lines: they would be lost`,
      { path, hunk: header },
    );
  if (oldLines.length === 0 && oldCount > 0 && file.oldPath !== null)
    throw malformed(
      `malformed patch — hunk ${header} has no context or deleted lines, but its header counts ${oldCount}: without them its place is unknown`,
      { path, hunk: header },
    );
  if (oldLines.length > 0 && oldCount === 0 && file.oldPath !== null)
    throw malformed(
      `malformed patch — hunk ${header} has context or deleted lines, but its header counts none: its line number reads two ways`,
      { path, hunk: header },
    );
  // A pair after empty separators only: a tab-only one could be no body line.
  const pair =
    fileHeaderAt(lines, next) && blanks.length === next - end
      ? ([lines[next] ?? '', lines[next + 1] ?? ''] as const)
      : undefined;
  file.hunks.push({ header, oldStart, oldLines, newLines, blanks, ...(pair && { pair }) });
  return { next, clean: end === next };
}

/**
 * Parse a unified diff into per-file patches. Throws on malformed input, on an `@@` line that is no
 * hunk of a file whose header was read, on a line ending a hunk's body that is no terminator, on a git
 * header the engine does not implement, and at the gates — in patch order (`readPatch`).
 */
export function parseUnifiedPatch(
  patch: string,
  canonical: (path: string) => string = canonicalPatchPath,
): FilePatch[] {
  return readPatch(patch, canonical).files.map((file) => ({
    ...file,
    hunks: file.hunks.map(({ header, oldStart, oldLines, newLines }) => ({
      header,
      oldStart,
      oldLines,
      newLines,
    })),
  }));
}

/** Every line's role in a patch the reader accepts; throws as `parseUnifiedPatch` does. */
export function patchLineRoles(patch: string): PatchLineRole[] {
  return readPatch(patch, canonicalPatchPath).roles;
}

/**
 * Plan the writes/deletes a patch produces against the current tree. `read`
 * returns a file's text or null when absent. Every hunk in the patch is
 * matched before anything is returned (where it lands: ADR-0582 §3 known
 * limitations). `canonical` keys a path: two spellings of one file must map
 * to one key.
 */
export function planUnifiedPatch(
  patch: string,
  read: (path: string) => string | null,
  canonical: (path: string) => string = canonicalPatchPath,
): PlannedChange[] {
  const { files } = readPatch(patch, canonical);
  const changes: PlannedChange[] = [];
  for (const filePatch of files) {
    if (filePatch.oldPath === null) {
      const path = filePatch.newPath;
      if (path === null) throw malformed('malformed patch — both sides /dev/null');
      if (read(path) !== null) {
        throw new ProjectToolError(
          'patch-file-exists',
          `cannot create ${path} — it already exists`,
          {
            path,
          },
        );
      }
      const badHunk = filePatch.hunks.find((hunk) => hunk.oldLines.length > 0);
      if (badHunk) {
        throw new ProjectToolError(
          'patch-new-file-context',
          `hunk ${badHunk.header} deletes/keeps lines in new file ${path}`,
          { path, hunk: badHunk.header },
        );
      }
      const body = filePatch.hunks.flatMap((hunk) => [...hunk.newLines]).join('\n');
      const content = filePatch.newNoTrailingNewline ? body : `${body}\n`;
      changes.push({ path, action: 'write', content });
      continue;
    }
    const current = read(filePatch.oldPath);
    if (current === null) {
      throw new ProjectToolError(
        'patch-file-missing',
        `${filePatch.oldPath} does not exist in the workspace`,
        { path: filePatch.oldPath },
      );
    }
    const placed: Placed[] = [];
    const content = applyHunks(current, filePatch, filePatch.oldPath, placed);
    oneReading(current, filePatch, filePatch.oldPath, content, placed);
    if (filePatch.newPath === null) {
      if (content !== '') {
        throw new ProjectToolError(
          'patch-delete-leftover',
          `deletion leaves unmentioned content in ${filePatch.oldPath}`,
          { path: filePatch.oldPath },
        );
      }
      changes.push({ path: filePatch.oldPath, action: 'delete' });
      continue;
    }
    // One file spelled two ways is an edit: main renamed it onto itself and deleted it.
    const rename = canonical(filePatch.newPath) !== canonical(filePatch.oldPath);
    // main overwrote the target.
    if (rename && read(filePatch.newPath) !== null)
      throw new ProjectToolError(
        'patch-file-exists',
        `cannot create ${filePatch.newPath} — it already exists`,
        { path: filePatch.newPath },
      );
    changes.push({ path: filePatch.newPath, action: 'write', content });
    if (rename) changes.push({ path: filePatch.oldPath, action: 'delete' });
  }
  return changes;
}
