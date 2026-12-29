/** Where acorn places a fault of a source V8 refused, and how Node prints it: `-e`, stdin, an eval Worker, `--check`. */
import { type Node as AcornNode, type Options, Parser, getLineInfo, tokenizer } from 'acorn';

export interface Place {
  /** The `<name>:<line>`, source line and caret Node prints before the error, an empty line last. */
  readonly head: string;
  readonly message: string;
  readonly pos: number;
}

/** The token at `pos`: '' at the end, null for what acorn cannot read as one. */
function tokenAt(source: string, pos: number): string | null {
  try {
    const { start, end } = tokenizer(source.slice(pos), { ecmaVersion: 'latest' }).getToken();
    return source.slice(pos + start, pos + end);
  } catch {
    return null;
  }
}

interface PlacingParser {
  readonly lastTokStart: number;
  readonly lastTokEnd: number;
  parse(): unknown;
  parseVarId(declaration: AcornNode, kind: string): void;
}

/** acorn's place of the fault V8 words as `words`; where V8 looks back from it, V8's underline. */
export function placeOf(
  name: string,
  source: string,
  sourceType: 'module' | 'commonjs' | 'script',
  words = '',
): Place | null {
  const Base = Parser as unknown as new (options: Options, input: string) => PlacingParser;
  let declared = { start: 0, end: 0 };
  class Placing extends Base {
    override parseVarId(declaration: AcornNode, kind: string): void {
      super.parseVarId(declaration, kind);
      declared = { start: declaration.start, end: this.lastTokEnd };
    }
  }
  const parser = new Placing(
    {
      ecmaVersion: 'latest',
      sourceType,
      allowHashBang: true,
    },
    source,
  );
  try {
    parser.parse();
    return null;
  } catch (fault) {
    const { message, loc, pos, raisedAt } = fault as {
      readonly message: string;
      readonly loc?: { readonly line: number; readonly column: number };
      readonly pos: number;
      readonly raisedAt: number;
    };
    if (loc === undefined) throw fault;
    const before = { start: parser.lastTokStart, end: parser.lastTokEnd };
    let marked = {
      start: pos,
      end: pos + (tokenAt(source, pos)?.length ?? Math.max(1, raisedAt - pos)),
    };
    if (message.includes('has already been declared')) marked.end = pos + 1;
    else if (words.startsWith('Missing initializer') && declared.end === before.end)
      marked = declared;
    else if (
      message.startsWith("'new.target' can") ||
      words.startsWith('missing ) after') ||
      (words.startsWith('await is only') && source.slice(before.start, before.end) === 'await')
    )
      marked = before;
    const { line: number, column } = getLineInfo(source, marked.start);
    const line = source.split(/\r?\n/u)[number - 1] ?? '';
    const indent = line.slice(0, column).replace(/[^\t]/g, ' ');
    // Node draws none under what ends on a later line.
    const underline = source.slice(marked.start, marked.end).includes('\n')
      ? ''
      : `${indent}${'^'.repeat(marked.end - marked.start)}\n`;
    return {
      head: `${name}:${number}\n${line}\n${underline}\n`,
      message: message.replace(/ \(\d+:\d+\)$/u, ''),
      pos,
    };
  }
}
