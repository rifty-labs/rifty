/**
 * Pathname expansion (ADR-0091): a field's segments left to right, `**` as `*` (globstar is off).
 *
 * Quoted metacharacters are literal. Slashes before the first pattern stay as written, later runs are one. A name starting with `.` matches
 * only a segment that does. A trailing `/` keeps directories, links to them included. No match, or
 * a directory that cannot be read, leaves the word (nullglob is off). Sorted by UTF-8 bytes
 * (`C.UTF-8`).
 */

import type { FsSync } from '@riftydev/vfs';
import { hasGlobMeta, matchSegment } from './commands/_glob.ts';
import { enc, isWalkErrno, present, readPath, resolve } from './commands/_shared.ts';

/** An expanded word: `pattern` is `value` with every quoted character but `/` backslash-escaped. */
export interface Field {
  readonly value: string;
  readonly pattern: string;
}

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

// Bash quotes each protected character in the pattern before matching. A backslash from an
// unquoted variable can itself escape that quote. Slashes always separate names.
export function expandGlob(
  { value: word, pattern }: Field,
  cwd: string,
  fs: FsSync,
  bash: boolean,
): string[] {
  if (!/[*?[]/.test(word)) return [word];
  // Each name with the slashes before it; a trailing run on its own.
  const segments = pattern.match(/\/*[^/]+|\/+$/gu) ?? [];
  let found: string[] = [''];
  let globbed = false;
  for (const [index, segment] of segments.entries()) {
    const seg = segment.replace(/^\/+/u, '');
    const slashes = globbed ? '/' : segment.slice(0, segment.length - seg.length);
    if (!seg) {
      // A trailing slash keeps directories, links to them included.
      if (globbed) found = found.filter((path) => isDirectoryTarget(fs, resolve(cwd, path)));
      found = found.map((path) => `${path}/`);
    } else if (!hasGlobMeta(seg)) {
      const name = slashes + seg.replace(/\\(.)/gsu, '$1');
      found = found.map((path) => path + name);
      const last = index === segments.length - 1;
      if (globbed && last) found = found.filter((path) => present(fs, readPath(cwd, path)));
    } else {
      globbed = true;
      found = found.flatMap((path) => matches(fs, cwd, path + slashes, seg, bash));
    }
  }
  return globbed && found.length ? found.sort(compareUtf8Bytes) : [word];
}

function matches(fs: FsSync, cwd: string, prefix: string, seg: string, bash: boolean): string[] {
  let entries: readonly { name: string }[];
  try {
    entries = fs.readdirSync(resolve(cwd, prefix || '.'));
  } catch (err) {
    if (isWalkErrno(err)) return [];
    throw err;
  }
  const includeDot = seg.startsWith('.') || seg.startsWith('\\.');
  return entries
    .filter(({ name }) => (includeDot || !name.startsWith('.')) && matchSegment(seg, name, bash))
    .map(({ name }) => prefix + name);
}
