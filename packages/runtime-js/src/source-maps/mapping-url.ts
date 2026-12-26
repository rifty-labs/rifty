/**
 * The `sourceMappingURL` and `sourceURL` V8 reports for a script (Node reads them there, JS cannot): the
 * last `//# name=` comment's, nothing for a value with a quote or text after it.
 */
import type { Comment, Options } from 'acorn';

interface Reader {
  readonly parse: typeof import('acorn').parse;
  readonly primordials: typeof import('@riftydev/io').primordials;
}
type Name = 'sourceMappingURL' | 'sourceURL';

/** A line comment's text after `//`, as V8 `TryToParseMagicComment` reads it. */
const MAGIC = /^[#@]\s(sourceMappingURL|sourceURL)=\s*(?:([^\s'"]*)\s*$)?/;

/** V8 looks behind `//`, not behind `<!--` and `-->`. */
function lineComments(parse: Reader['parse'], source: string): Comment[] {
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
  { parse, primordials }: Reader,
  source: string,
  name: Name,
): string | undefined {
  const exec = primordials.RegExpPrototypeExec as (
    at: RegExp,
    text: string,
  ) => RegExpExecArray | null;
  const at = source.lastIndexOf(`${name}=`);
  if (at === -1) return undefined;
  // Alone on the last line: nothing after it could close a string or a comment around it.
  const last = source.slice(source.lastIndexOf('\n', at) + 1).trim();
  const alone =
    last.startsWith('//') && !last.includes('`') && !last.includes('*/')
      ? exec(MAGIC, last.slice(2))
      : null;
  if (alone?.[1] === name && alone[2] !== undefined) return alone[2] || undefined;
  let found: string | undefined;
  for (const { value } of lineComments(parse, source)) {
    const magic = exec(MAGIC, value);
    if (magic?.[1] === name) found = magic[2] || undefined;
  }
  return found;
}
