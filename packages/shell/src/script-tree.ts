/** The syntax tree of a sh file or a line (script-syntax.ts reads it, runner.ts runs it). */
/** `sh`: a sh file, a `sh -c` line (dash); `bash`: a typed line. */
export type Dialect = 'sh' | 'bash';

export type Part = { quoted: boolean } & (
  | { kind: 'literal'; text: string }
  /** `bare`: `$NAME`, which a name character after it would lengthen. */
  /** `element`: `${name[i]}`, `${name[@]}`; `keys`: `${!name[@]}`. */
  | {
      kind: 'parameter';
      name: string;
      bare?: boolean;
      op?: ParameterOp;
      element?: Word | '@' | '*';
      keys?: boolean;
    }
  | { kind: 'substitution'; body: Program }
  | { kind: 'arithmetic'; expression: Word }
  /** `${…}` that is no expansion: an error where it is reached. */
  | { kind: 'bad'; raw: string }
);
/** What stands after the name in `${…}`. */
export type ParameterOp =
  | { kind: 'length' }
  /** `${x:-word}` and its kin; `empty`: with the `:`, for an empty value too. */
  | { kind: 'default'; test: '-' | '=' | '?' | '+'; empty: boolean; word: Word }
  | { kind: 'trim'; side: '#' | '%'; longest: boolean; pattern: Word }
  | { kind: 'substring'; offset: Word; length?: Word }
  | { kind: 'replace'; all: boolean; pattern: Word; by?: Word }
  | { kind: 'case'; upper: boolean; all: boolean; pattern: Word };
export interface Word {
  at: number;
  raw: string;
  parts: Part[];
  /** `name=(…)`: its words. */
  elements?: Word[];
}
export interface Redirect {
  fd: number;
  op: '>' | '>>' | '>|' | '>&' | '<' | '<&' | '<<' | '<<<';
  /** The file or fd; for `<<` the body. */
  target: Word;
}
export interface Arm {
  patterns: Word[];
  body: Program;
  /** `;&` runs the next body too, `;;&` tries the next patterns. */
  end: ';;' | ';&' | ';;&';
}
export interface Branch {
  condition: Program;
  body: Program;
}
export type Condition =
  | { kind: 'and' | 'or'; left: Condition; right: Condition }
  | { kind: 'not'; test: Condition }
  | { kind: 'group'; test: Condition }
  | { kind: 'test'; op: string; operand: Word; right?: Word };
export type Command = { redirects: Redirect[] } & (
  | { kind: 'simple'; assignments: Word[]; words: Word[] }
  | { kind: 'condition'; test: Condition; at: number }
  | { kind: 'if'; branches: Branch[]; otherwise: Program }
  /** Without `words`: over `"$@"`. */
  | { kind: 'for'; at: number; name: string; words?: Word[]; body: Program }
  | ({ kind: 'while' | 'until' } & Branch)
  /** bash's `for ((init; test; step))`. */
  | { kind: 'count'; init: Word; test: Word; step: Word; body: Program }
  /** bash's `((…))`. */
  | { kind: 'arithmetic'; expression: Word }
  | { kind: 'case'; subject: Word; arms: Arm[] }
  | { kind: 'subshell' | 'group'; body: Program }
  /** Runs `body` each time its name is called; bash refuses a name with quotes or `$` then. */
  | { kind: 'function'; name: Word; body: Command }
  /** `text`: the list as written, for the job notices. */
  | { kind: 'background'; body: Program; text: string }
);
/**
 * A text that runs: where a diagnostic's line is counted; `file`: the one `.` read; `first`: the
 * line of that file bash's `eval` stands on.
 */
export interface Source {
  readonly text: string;
  readonly file?: string;
  readonly first?: number;
}
export type Join = ';' | '&&' | '||';
export type Program = { join: Join; stages: Command[]; negate?: boolean }[];

/** bash's names of where a command stands; `[0]` of one is the name's own value. */
export const PLACE = /^(BASH_SOURCE|FUNCNAME|LINENO)(?:\[0\])?$/u;

/** The word's own text, quotes off; each expansion is a NUL. */
export const writtenText = ({ parts }: Word): string =>
  parts.map((part) => (part.kind === 'literal' ? part.text : '\0')).join('');
/** A word's text when no part needs expansion; `undefined` otherwise. */
export function literalText(word: Word): string | undefined {
  let text = '';
  for (const part of word.parts) {
    if (part.kind !== 'literal') return;
    text += part.text;
  }
  return text;
}

/** The `]` closing the `[` before `from`, past quotes and nested brackets; -1: none. */
export function matchingBracket(source: string, from: number): number {
  let depth = 1;
  for (let i = from; i < source.length; i++) {
    const c = source[i];
    if (c === '\\') i++;
    else if (c === "'" || c === '"') {
      const end = c === "'" ? source.indexOf("'", i + 1) : closingQuote(source, i + 1);
      if (end < 0) return -1;
      i = end;
    } else if (c === '[') depth++;
    else if (c === ']' && --depth === 0) return i;
  }
  return -1;
}
function closingQuote(source: string, from: number): number {
  for (let i = from; i < source.length; i++) {
    if (source[i] === '\\') i++;
    else if (source[i] === '"') return i;
  }
  return -1;
}
