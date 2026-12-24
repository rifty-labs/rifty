/**
 * A file's `#!` line as Linux reads it: blanks around the interpreter dropped (`\r` is no blank),
 * the rest ONE argument (splitting it is `env -S`'s job).
 */

export interface InterpreterLine {
  readonly interpreter: string;
  /** The rest of the line, one argument; `null` when none (`''` is an empty one). */
  readonly argument: string | null;
}

const HEAD_SIZE = 256;

const isBlank = (byte: number | undefined): boolean => byte === 0x20 || byte === 0x09;

/** `null`: not started through an interpreter (the system answers "exec format error"). */
export function parseInterpreterLine(bytes: Uint8Array): InterpreterLine | null {
  if (bytes[0] !== 0x23 || bytes[1] !== 0x21) return null;
  const head = new Uint8Array(HEAD_SIZE);
  head.set(bytes.subarray(0, HEAD_SIZE));

  const newline = head.indexOf(0x0a);
  let end = newline < 0 ? HEAD_SIZE - 1 : newline;
  while (end > 2 && isBlank(head[end - 1])) end--;

  let start = 2;
  while (start < end && isBlank(head[start])) start++;
  if (start === end) return null;

  let stop = start;
  while (stop < end && !isBlank(head[stop]) && head[stop] !== 0) stop++;
  // May be the 256th byte: anything but a separator there means a cut name.
  const after = head[stop];
  if (!isBlank(after) && after !== 0 && after !== 0x0a) return null;

  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  const interpreter = decoder.decode(head.subarray(start, stop));
  if (stop === end || after === 0) return { interpreter, argument: null };

  let from = stop;
  while (isBlank(head[from])) from++;
  const rest = head.subarray(from, end);
  const zero = rest.indexOf(0);
  return { interpreter, argument: decoder.decode(zero < 0 ? rest : rest.subarray(0, zero)) };
}

/** GNU env `-S`'s words: split on whitespace (`\r` too); a word starting `#` ends the line. */
export function splitEnvArguments(text: string): string[] {
  const words = text.split(/[ \t\n\v\f\r]+/u).filter(Boolean);
  const comment = words.findIndex((word) => word.startsWith('#'));
  return comment === -1 ? words : words.slice(0, comment);
}

/**
 * Answers for one form only: an absolute `…/node` interpreter (`#!/usr/local/bin/node`).
 * `#!/usr/bin/env node` and `#!/usr/bin/env -S node …` are false here: `@riftydev/shell`'s
 * `envForm` (`executable-file.ts`) reads the env forms, and env's `PATH` lookup decides them.
 */
export function isNodeInterpreter(line: InterpreterLine): boolean {
  return line.interpreter.startsWith('/') && line.interpreter.endsWith('/node');
}
