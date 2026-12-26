/**
 * The `sourceMappingURL` and `sourceURL` V8 reports for a script (Node reads them there, JS cannot): the
 * last `//# name=` comment's, nothing for a value with text after it. At every load while maps are on,
 * the realm's own methods: a program may have replaced its.
 */
import { primordials } from '@riftydev/io';
import { type Comment, type Options, parse } from 'acorn';

const {
  RegExpPrototypeExec: exec,
  StringPrototypeLastIndexOf: lastIndexOf,
  StringPrototypeSlice,
  StringPrototypeStartsWith,
  StringPrototypeTrim,
} = primordials;

/** A line comment's text after `//`, as V8 `TryToParseMagicComment` reads it. */
const MAGIC = /^[#@]\s(sourceMappingURL|sourceURL)=\s*(?:(\S*)\s*$)?/;
/** Where there is none of these nothing is parsed. */
const WRITTEN = {
  sourceMappingURL: /\/\/[#@]\ssourceMappingURL=/,
  sourceURL: /\/\/[#@]\ssourceURL=/,
};
/** What could close a string, a template or a comment around a last line, or end the line. */
const CLOSES = /['"`\n\r\u2028\u2029]|\*\//;

function lineComments(source: string, sourceType: 'commonjs' | 'module'): Comment[] {
  const comments: Comment[] = [];
  const options: Options = {
    ecmaVersion: 'latest',
    sourceType,
    allowHashBang: true,
    onComment: comments,
  };
  try {
    parse(source, options);
  } catch {
    return [];
  }
  // V8 looks behind `//`, not behind `<!--` and `-->`.
  return comments.filter(
    ({ type, start }) => type === 'Line' && StringPrototypeSlice(source, start, start + 2) === '//',
  );
}

export function magicComment(
  source: string,
  name: 'sourceMappingURL' | 'sourceURL',
  sourceType: 'commonjs' | 'module',
): string | undefined {
  if (exec(WRITTEN[name], source) === null) return undefined;
  const line = lastIndexOf(source, '\n', lastIndexOf(source, `${name}=`)) + 1;
  const last = StringPrototypeTrim(StringPrototypeSlice(source, line));
  if (StringPrototypeStartsWith(last, '//') && exec(CLOSES, last) === null) {
    const alone = exec(MAGIC, StringPrototypeSlice(last, 2));
    if (alone?.[1] === name && alone[2] !== undefined) return alone[2] || undefined;
  }
  let found: string | undefined;
  for (const { value } of lineComments(source, sourceType)) {
    const magic = exec(MAGIC, value);
    if (magic?.[1] === name) found = magic[2] || undefined;
  }
  return found;
}
