/**
 * A file this machine's sh opens and reads (ADR-0618). No parser here: exec lookup, part of every
 * program's start, imports this; what rifty lacks in the text its sh tells when it reads it.
 */

import { NotImplementedError } from '@riftydev/io';
import type { FsSync } from '@riftydev/vfs';
import { reach } from './program-dirs.ts';

/** The text of a sh file: UTF-8 without NUL. */
export function shText(path: string, bytes: Uint8Array): string {
  let source: string;
  try {
    source = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true }).decode(bytes);
  } catch {
    throw new NotImplementedError('shell.script.encoding', path);
  }
  if (source.includes('\0')) throw new NotImplementedError('shell.script.encoding', path);
  return source;
}

type Failed = { readonly code: number; readonly message: string };

/**
 * `sh file`: dash opens the file itself (no search, `#!` a comment). Where it is, or dash's
 * status and message: absent is 2, a directory reads as empty.
 */
export function openShFile(
  fs: FsSync,
  name: string,
  file: string,
  cwd: string,
): Failed | { readonly path: string } {
  const reached = reach(fs, cwd, file);
  if (reached.kind === 'missing') {
    const why = reached.code === 'ELOOP' ? 'Too many levels of symbolic links' : 'No such file';
    return { code: 2, message: `${name}: 0: cannot open ${file}: ${why}\n` };
  }
  return reached.kind === 'file' ? { path: reached.path } : { code: 0, message: '' };
}

/** The file sh runs, or its end without one. */
export function readShFile(
  fs: FsSync,
  file: string,
  cwd: string,
): Failed | { readonly path: string; readonly text: string } {
  const opened = openShFile(fs, file, file, cwd);
  if (!('path' in opened)) return opened;
  return { path: opened.path, text: shText(opened.path, fs.readFileBytesSync(opened.path)) };
}
