/**
 * The `sourceMappingURL` V8 reports for a script (Node reads it there, JS cannot): the last
 * `//# sourceMappingURL=` comment's, nothing for a value with a quote or text after it.
 */
import type { Comment, Options } from 'acorn';

type Parse = typeof import('acorn').parse;

const NAME = 'sourceMappingURL=';
/** A line comment's text after `//`, as V8 `TryToParseMagicComment` reads it. */
const NAMED = /^[#@]\s+sourceMappingURL=/;
const MAGIC = /^[#@]\s+sourceMappingURL=\s*([^\s'"]*)\s*$/;

function lineComments(parse: Parse, source: string): Comment[] {
  for (const sourceType of ['module', 'script'] as const) {
    const comments: Comment[] = [];
    const options: Options = {
      ecmaVersion: 'latest',
      sourceType,
      allowReturnOutsideFunction: true,
      allowHashBang: true,
      onComment: comments,
    };
    try {
      parse(source, options);
      return comments.filter(({ type }) => type === 'Line');
    } catch {}
  }
  return [];
}

export function sourceMappingURLOf(parse: Parse, source: string): string | undefined {
  const at = source.lastIndexOf(NAME);
  if (at === -1) return undefined;
  // Alone on the last line: nothing after it could close a string or a comment around it.
  const last = source.slice(source.lastIndexOf('\n', at) + 1).trim();
  const alone = /`|\*\//.test(last) ? null : last.startsWith('//') && MAGIC.exec(last.slice(2));
  if (alone) return alone[1] || undefined;
  let found: string | undefined;
  for (const { value } of lineComments(parse, source))
    if (NAMED.test(value)) found = MAGIC.exec(value)?.[1] || undefined;
  return found;
}
