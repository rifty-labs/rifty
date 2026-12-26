/**
 * The `sourceMappingURL` and `sourceURL` V8 reports for a script (Node reads them there, JS cannot): the
 * last `//# name=` comment's, nothing for a value with text after it.
 */
import { type Comment, type Options, parse } from 'acorn';

/** A line comment's text after `//`, as V8 `TryToParseMagicComment` reads it. */
const MAGIC = /^[#@]\s(sourceMappingURL|sourceURL)=\s*(?:(\S*)\s*$)?/;
/** What could close a string, a template or a comment around a last line, or end the line. */
const CLOSES = /['"`\n\r\u2028\u2029]|\*\//;

/** V8 looks behind `//`, not behind `<!--` and `-->`. */
function lineComments(source: string): Comment[] {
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
      return comments.filter(
        ({ type, start }) => type === 'Line' && source.startsWith('//', start),
      );
    } catch {}
  }
  return [];
}

export function magicComment(
  source: string,
  name: 'sourceMappingURL' | 'sourceURL',
): string | undefined {
  const at = source.lastIndexOf(`${name}=`);
  if (at === -1) return undefined;
  const last = source.slice(source.lastIndexOf('\n', at) + 1).trim();
  if (last.startsWith('//') && !CLOSES.test(last)) {
    const alone = MAGIC.exec(last.slice(2));
    if (alone?.[1] === name && alone[2] !== undefined) return alone[2] || undefined;
  }
  let found: string | undefined;
  for (const { value } of lineComments(source)) {
    const magic = MAGIC.exec(value);
    if (magic?.[1] === name) found = magic[2] || undefined;
  }
  return found;
}
