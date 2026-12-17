/**
 * Single-segment pathname (glob) expansion (ADR-0091 part 2).
 *
 * Splits one word token (with per-character quoting provenance) into:
 * - optional trailing `/` run (directory-only filter, following symlinks, emitting one `/`),
 * - `dirPrefix` (empty for cwd, else through the last `/` of the stem — preserving `'/'` for
 *   root-anchored globs like `/*`, `'//'` for `//*`, `'d/'` for `d/*`),
 * - final pattern `seg`.
 *
 * Multi-segment globs (unquoted metacharacters in `dirPrefix`) pass through literally without
 * half-expanding; quoted metacharacters in `dirPrefix` (e.g. `'[a]'/*`) are literal directory
 * names. Dotfiles match only when `seg` starts with `.` (or unquoted `\.`). Zero matches or a
 * walk error returns `[word]` verbatim (bash nullglob-off). Matches are sorted by UTF-8 bytes
 * (equivalent to Unicode code-point order under `C.UTF-8`).
 */

import { NotImplementedError } from '@riftydev/io';
import type { FsSync } from '@riftydev/vfs';
import { hasGlobMeta, matchSegment } from './commands/_glob.ts';
import { enc, isWalkErrno, resolve } from './commands/_shared.ts';
import type { ShellWordToken } from './tokenize.ts';

function compareUtf8Bytes(a: string, b: string): number {
  const ba = enc.encode(a);
  const bb = enc.encode(b);
  const len = Math.min(ba.length, bb.length);
  for (let i = 0; i < len; i++) {
    const diff = ba[i]! - bb[i]!;
    if (diff !== 0) return diff;
  }
  return ba.length - bb.length;
}

function isDirectoryTarget(fs: FsSync, path: string): boolean {
  try {
    return fs.statSyncOrNull(path)?.isDirectory === true;
  } catch (err) {
    if (isWalkErrno(err)) return false;
    throw err;
  }
}

// Bash quotes each protected character in the pattern before matching. A backslash
// from an unquoted variable can itself escape that quote. Slashes always separate names.
function globPattern({ value, quotedChars }: ShellWordToken): string {
  let pattern = '';
  let i = 0;
  for (const ch of value) {
    if (quotedChars[i] && ch !== '/') pattern += '\\';
    pattern += ch;
    i += ch.length;
  }
  return pattern;
}

// Only unquoted expansions can introduce field separators inside a word.
export function assertUnsplitGlob(token: ShellWordToken): void {
  if (
    token.quotedChars.some((quoted, i) => !quoted && /[ \t\n]/.test(token.value[i]!)) &&
    globPattern(token).split('/').some(hasGlobMeta)
  ) {
    throw new NotImplementedError(
      'shell.word-splitting',
      `${JSON.stringify(token.value)}: quote the variable`,
    );
  }
}

export function expandGlob(token: ShellWordToken, cwd: string, fs: FsSync): string[] {
  const word = token.value;
  if (!/[*?[]/.test(word)) return [word];
  const pattern = globPattern(token);
  const stem = pattern.replace(/\/+$/, '');
  const trailingSlash = stem.length < pattern.length;
  const split = stem.lastIndexOf('/') + 1;
  const prefix = stem.slice(0, split);
  const seg = stem.slice(split);
  if (!hasGlobMeta(seg) || prefix.split('/').some(hasGlobMeta)) return [word];

  const dirPrefix = prefix.replace(/\\(.)/gsu, '$1');
  const dir = resolve(cwd, dirPrefix || '.');
  const includeDot = seg.startsWith('.') || seg.startsWith('\\.');

  let entries: readonly { name: string }[];
  try {
    entries = fs.readdirSync(dir);
  } catch (err) {
    if (isWalkErrno(err)) return [word];
    throw err;
  }

  const matches: string[] = [];
  for (const entry of entries) {
    if (!includeDot && entry.name.startsWith('.')) continue;
    if (!matchSegment(seg, entry.name)) continue;
    if (trailingSlash) {
      const entryPath = dir === '/' ? `/${entry.name}` : `${dir}/${entry.name}`;
      if (!isDirectoryTarget(fs, entryPath)) continue;
    }
    matches.push(`${dirPrefix}${entry.name}${trailingSlash ? '/' : ''}`);
  }
  if (matches.length === 0) return [word];
  matches.sort(compareUtf8Bytes);
  return matches;
}
