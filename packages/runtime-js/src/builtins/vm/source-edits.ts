/** The text edits that make a context script's code (`context-source.ts`) of its source. */

import type { AnyNode } from 'acorn';
import { END } from './context-text.ts';

export interface EditedSource {
  readonly code: string;
  /** Per edit: line, first and end column in `code`, first and end column in the source (from 0). */
  readonly columns: Int32Array;
  /** Names a read assigns to first, `(q=$rvmg_q())`: the engine quotes that as `q` in a message. */
  readonly quoted: ReadonlySet<string>;
  /** Free names the code reaches by itself. */
  readonly natural: ReadonlySet<string>;
}

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  /** The free name `text` reads. */
  readonly name?: string | undefined;
}

export class SourceEdits {
  readonly #source: string;
  readonly #edits: Edit[] = [];
  /** Free names the code also reaches by itself, so that no variable may take them. */
  readonly natural = new Set(['arguments']);
  /** The code of a direct `eval` reaches any. */
  evals = false;

  constructor(source: string) {
    this.#source = source;
  }

  insert(at: number, text: string): void {
    this.#edits.push({ start: at, end: at, text });
  }

  replace({ start, end }: { start: number; end: number }, text: string, name?: string): void {
    this.#edits.push({ start, end, text, name });
  }

  /** A read starts with a parenthesis: after a line without `;` it would be a call. */
  separate(statements: readonly AnyNode[]): void {
    let end: number | undefined;
    for (const statement of statements) {
      // With nothing between them, the one before ends in a block's or declaration's brace.
      if (
        statement.type === 'ExpressionStatement' &&
        end !== undefined &&
        end !== statement.start &&
        this.#source[end - 1] !== ';'
      )
        this.insert(statement.start, `;${END}`);
      end = statement.end;
    }
  }

  apply(): EditedSource {
    // Stable: at one position, openers were pushed outermost first and closers innermost first.
    const edits = this.#edits.sort((a, b) => a.start - b.start);
    const columns = new Int32Array(edits.length * 5);
    const source = this.#source;
    const newline = /\r\n|[\n\r\u2028\u2029]/g;
    const quoted = new Set<string>();
    let code = '';
    let cursor = 0;
    let edited = 0;
    let line = 1;
    let lineStart = 0;
    let generatedLineStart = 0;
    let next = newline.exec(source);
    edits.forEach((edit, index) => {
      code += source.slice(cursor, edit.start);
      while (next && next.index + next[0].length <= edit.start) {
        line += 1;
        lineStart = next.index + next[0].length;
        // Text since the last edit is the source's own; the edit itself ends in its line breaks.
        generatedLineStart = lineStart > cursor ? code.length - (edit.start - lineStart) : edited;
        next = newline.exec(source);
      }
      const from = code.length - generatedLineStart;
      const { name, text } = edit;
      if (name === undefined || this.evals || this.natural.has(name)) code += text;
      else {
        quoted.add(name);
        code += `(${name}=${text.replace(/^\((.*)\)$/, '$1')})`;
      }
      const to = code.length - generatedLineStart;
      columns.set([line, from, to, edit.start - lineStart, edit.end - lineStart], index * 5);
      cursor = edit.end;
      edited = code.length;
    });
    return { code: code + source.slice(cursor), columns, quoted, natural: this.natural };
  }
}
