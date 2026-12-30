import type { ImportExpression, Program } from 'acorn';
import { parse as acornParse } from 'acorn';
import { ownText } from '../internal/async-context-text.ts';
import { type EsmReplacement, stringLiteral } from './esm-edits.ts';

interface NodeShape {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly [key: string]: unknown;
}

interface Edit {
  readonly start: number;
  readonly end: number;
}

const importToken = /\bimport\b/;

/**
 * Rewrite a statically-known eval argument that contains real `import()` syntax. `text`: the source
 * the argument stands in.
 */
export function rewriteDirectEvalImportArgument(
  argument: unknown,
  helperName: string,
  text: string,
): EsmReplacement[] | null {
  const source = staticString(argument);
  if (source === undefined || !importToken.test(source)) return null;
  // Its own binding of the name would take the call: left to the engine, which refuses it.
  if (source.includes(helperName)) return null;

  let program: Program;
  try {
    program = acornParse(source, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowHashBang: true,
      locations: false,
    }) as Program;
  } catch {
    return null;
  }

  const edits: Edit[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const current = node as NodeShape;
    if (typeof current.type !== 'string') return;
    if (current.type === 'ImportExpression') {
      const expression = current as unknown as ImportExpression;
      edits.push({ start: expression.start, end: expression.start + 'import'.length });
      walk(expression.source);
      if (expression.options) walk(expression.options);
      return;
    }
    for (const key of Object.keys(current)) {
      if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'range') {
        continue;
      }
      const value = current[key];
      if (!value) continue;
      if (Array.isArray(value)) {
        for (const item of value) walk(item);
      } else if (typeof value === 'object') {
        walk(value);
      }
    }
  };
  walk(program);
  if (edits.length === 0) return null;

  edits.sort((a, b) => a.start - b.start);
  const { start, end } = argument as NodeShape;
  // The words alone, where the source spells each out: `Function#toString` shows the rest as it is.
  const words = wordsIn(argument, text);
  const all = wordOffsets(source, 0);
  if (words.length === all.length) {
    const own = edits.map((edit) => {
      const at = words[all.indexOf(edit.start)] as number;
      return { start: at, end: at + WORD.length, text: helperName };
    });
    // One the text would not give back (`'import' + '("x")'`) goes the other way.
    if (ownText(replaced(text, own, start, end)) === text.slice(start, end)) return own;
  }
  const calls = edits.map((edit) => ({ ...edit, text: helperName }));
  return [{ start, end, text: stringLiteral(replaced(source, calls, 0, source.length)) }];
}

function replaced(text: string, edits: EsmReplacement[], start: number, end: number): string {
  let result = '';
  let from = start;
  for (const edit of edits) {
    result += text.slice(from, edit.start) + edit.text;
    from = edit.end;
  }
  return result + text.slice(from, end);
}

const WORD = 'import';

function wordOffsets(text: string, base: number): number[] {
  const found: number[] = [];
  for (let at = text.indexOf(WORD); at !== -1; at = text.indexOf(WORD, at + 1))
    found.push(base + at);
  return found;
}

/** Where `text` spells the word in the literals of `node` (a {@link staticString}). */
function wordsIn(node: unknown, text: string): number[] {
  const current = unwrapChain(node) as NodeShape;
  if (current.type === 'BinaryExpression')
    return [...wordsIn(current.left, text), ...wordsIn(current.right, text)];
  return wordOffsets(text.slice(current.start, current.end), current.start);
}

/** Direct eval only: an indirect one cannot see the lexical import helper. */
export function rewriteDirectEvalImportCallArgument(
  callNode: unknown,
  helperName: string,
  text: string,
  evalIsShadowed: boolean,
): EsmReplacement[] | null {
  if (!callNode || typeof callNode !== 'object') return null;
  const call = callNode as NodeShape;
  const callee = call.callee as NodeShape | undefined;
  if (
    call.type !== 'CallExpression' ||
    call.optional === true ||
    callee?.type !== 'Identifier' ||
    callee.name !== 'eval' ||
    evalIsShadowed
  ) {
    return null;
  }
  return rewriteDirectEvalImportArgument((call.arguments as unknown[])[0], helperName, text);
}

export function staticString(node: unknown): string | undefined {
  if (!node || typeof node !== 'object') return undefined;
  const current = unwrapChain(node) as NodeShape;
  if (current.type === 'Literal') {
    const value = (current as unknown as { value?: unknown }).value;
    return typeof value === 'string' ? value : undefined;
  }
  if (
    current.type === 'BinaryExpression' &&
    (current as unknown as { operator?: string }).operator === '+'
  ) {
    const left = staticString(current.left);
    const right = staticString(current.right);
    return left !== undefined && right !== undefined ? left + right : undefined;
  }
  if (current.type === 'TemplateLiteral') {
    const expressions = (current as unknown as { expressions?: unknown[] }).expressions ?? [];
    if (expressions.length > 0) return undefined;
    const quasis = (current as unknown as { quasis?: NodeShape[] }).quasis ?? [];
    return quasis
      .map((quasi) => {
        const value = quasi.value as { cooked?: unknown } | undefined;
        return typeof value?.cooked === 'string' ? value.cooked : '';
      })
      .join('');
  }
  return undefined;
}

function unwrapChain(node: unknown): unknown {
  if (!node || typeof node !== 'object') return node;
  const current = node as NodeShape;
  if (current.type === 'ChainExpression') return unwrapChain(current.expression);
  return node;
}
