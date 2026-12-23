import { isAbsolute } from '@riftydev/vfs/internal';
import { walkPath } from '@riftydev/vfs/internal';
import { scanLine } from './script-syntax.ts';

export type ShellCompletionMode = 'repl' | 'dev' | 'real-vite';
export type ShellInputValidation = 'complete' | 'incomplete';

export interface ShellCompletionItem {
  readonly value: string;
  readonly display?: string;
}

export interface ShellCompletionResult {
  readonly start: number;
  readonly end: number;
  readonly items: readonly ShellCompletionItem[];
}

export interface ShellHighlightSpan {
  readonly start: number;
  readonly end: number;
  readonly foreground: `#${string}`;
}

export interface CompletionDirEntry {
  readonly name: string;
  readonly isDirectory: boolean;
}

export interface ShellCompletionDeps {
  mode(): ShellCompletionMode;
  commandNames(): readonly string[];
  cwd(): string;
  readdirSync(path: string): readonly CompletionDirEntry[];
}

const COMMAND = '#7fb2ff';
const STRING = '#c4f042';
const OPERATOR = '#98a1b6';

function isWhitespace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n';
}

function isOperatorAt(line: string, index: number): 1 | 2 | 0 {
  const ch = line[index];
  if (ch === '&' && line[index + 1] === '&') return 2;
  if (ch === '|' && line[index + 1] === '|') return 2;
  if (ch === '>' && line[index + 1] === '>') return 2;
  return ch !== undefined && '<>|&;()'.includes(ch) ? 1 : 0;
}

function stringEnd(line: string, start: number, quote: '"' | "'"): number {
  let i = start + 1;
  while (i < line.length) {
    const ch = line[i];
    if (quote === '"' && ch === '\\') {
      i += 2;
      continue;
    }
    i++;
    if (ch === quote) return i;
  }
  return line.length;
}

function tokenRange(
  line: string,
  cursor: number,
): { readonly start: number; readonly end: number } {
  let i = 0;
  while (i < line.length) {
    if (isWhitespace(line[i])) {
      i++;
      continue;
    }
    const operatorLength = isOperatorAt(line, i);
    if (operatorLength > 0) {
      i += operatorLength;
      continue;
    }
    const start = i;
    while (i < line.length && !isWhitespace(line[i]) && isOperatorAt(line, i) === 0) {
      const ch = line[i];
      if (ch === '\\') {
        i = Math.min(i + 2, line.length);
      } else if (ch === '"' || ch === "'") {
        i = stringEnd(line, i, ch);
      } else {
        i++;
      }
    }
    if (cursor >= start && cursor <= i) return { start, end: i };
  }
  return { start: cursor, end: cursor };
}

function isMissingDirectory(error: unknown): boolean {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'ELOOP';
  }
  return error instanceof Error && /^(?:ENOENT|ENOTDIR|ELOOP)(?:\b|:)/u.test(error.message);
}

export function createShellCompleter(deps: ShellCompletionDeps) {
  return (line: string, cursor: number): ShellCompletionResult | null => {
    if (deps.mode() === 'repl') return null;
    const { start, end } = tokenRange(line, cursor);
    const fragment = line.slice(start, cursor);
    // The parser says what a word here is; what the shell rejects has nothing to complete.
    const scan = scanLine(`${line.slice(0, start)}x`);
    if (scan.error !== undefined) return null;
    const argvZero = scan.commands.has(start);
    const pathLike = line.slice(start, end).includes('/');

    // A slash in argv-0 is an explicit path, not a bare command lookup. Route
    // it through the same VFS reader as argument completion (ADR-0362).
    if (argvZero && !pathLike) {
      const items: ShellCompletionItem[] = deps
        .commandNames()
        .filter((name) => name.startsWith(fragment))
        .map((name) => ({ value: `${name} `, display: name }));
      return { start, end, items };
    }

    if (fragment.startsWith('-')) return null;
    const slash = fragment.lastIndexOf('/');
    const dirPart = slash >= 0 ? fragment.slice(0, slash + 1) : '';
    const base = slash >= 0 ? fragment.slice(slash + 1) : fragment;
    // readline opens the directory as typed: `..` after a link physically (ADR-0596).
    const dir = walkPath(isAbsolute(dirPart) ? dirPart : `${deps.cwd()}/${dirPart}`);
    try {
      const items: ShellCompletionItem[] = deps
        .readdirSync(dir)
        .filter((entry) => entry.name.startsWith(base))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((entry) => ({
          value: `${dirPart}${entry.name}${entry.isDirectory ? '/' : ' '}`,
          display: `${entry.name}${entry.isDirectory ? '/' : ''}`,
        }));
      return { start, end, items };
    } catch (error) {
      if (isMissingDirectory(error)) return null;
      throw error;
    }
  };
}

export function shellLineHighlightSpans(line: string): readonly ShellHighlightSpan[] {
  const spans: ShellHighlightSpan[] = [];
  let expectCommand = true;
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (isWhitespace(ch)) {
      expectCommand ||= ch === '\n';
      i++;
      continue;
    }
    const opLen = isOperatorAt(line, i);
    if (opLen > 0) {
      spans.push({ start: i, end: i + opLen, foreground: OPERATOR });
      expectCommand = ch === ';' || ch === '&' || ch === '|' || ch === '(';
      i += opLen;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = stringEnd(line, i, ch);
      spans.push({ start: i, end, foreground: STRING });
      i = end;
      expectCommand = false;
      continue;
    }
    const start = i;
    while (i < line.length && !isWhitespace(line[i]) && isOperatorAt(line, i) === 0) {
      if (line[i] === '"' || line[i] === "'") break;
      if (line[i] === '\\') {
        i += 2;
        continue;
      }
      i++;
    }
    if (expectCommand && i > start) {
      spans.push({ start, end: i, foreground: COMMAND });
    }
    expectCommand = false;
  }
  return spans;
}

/**
 * `incomplete`: Enter starts another line, as bash's `PS2` does — an open quote, substitution,
 * compound or heredoc, a trailing `\\`, `&&`, `||` or `|`. What the shell refuses is complete:
 * it answers when submitted.
 */
export function validateShellInput(line: string, _cursor = line.length): ShellInputValidation {
  return scanLine(line).unfinished ? 'incomplete' : 'complete';
}
