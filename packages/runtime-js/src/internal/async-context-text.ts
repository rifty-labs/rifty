/**
 * Every insertion of the async context rewrite, recognisable by its `ª`: a longer run in a source that
 * holds one, `\u00AA` in Node's own modules (`tools/publishing/async-context.mjs`).
 */
const RECOVER = 'ªc\\.r';
const GUARD = 'ªg\\d+=ªc\\.k';
const DONE = '(?:,ªc(?:,1)?)?\\)\\??\\.ª(?:\\/\\*ª\\*\\/;)?';
const TEXT = ',"(?:[^"\\\\]|\\\\.)*",ªc(?:,1)?\\)';
const LEAVE = '\\}finally\\{ªc\\.x\\}';
const STATE = 'const ªc=new ª\\.[sg];try\\{';
const INSERTED = new RegExp(
  [
    ' new\\(ª\\.w\\)\\(void 0,ªc,1\\)\\.ª',
    ' (?:new\\(ª\\.w\\)|ª\\.i)\\((?:\\/\\*ª\\*\\/\\()?',
    '(?:\\(\\/\\*ª\\*\\/0,)?new\\(ª\\??\\.[ae]\\)\\((?:\\/\\*ª\\*\\/\\()?',
    `\\)\\/\\*ª\\*\\/(?:${DONE}|${TEXT})`,
    `\\/\\*ª\\*\\/${DONE}`,
    TEXT,
    `${DONE}(?:\\/\\*ª\\*\\/\\))?`,
    `\\{\\/\\*ª\\*\\/${RECOVER};try\\{`,
    '\\}finally\\{ªc\\.p\\}\\}',
    `(?:\\}\\/\\*ª\\*\\/)?finally\\{${RECOVER}\\}\\}`,
    `${RECOVER};`,
    `;using ${GUARD};`,
    `\\{${STATE}return\\(`,
    `\\)\\/\\*ª\\*\\/${LEAVE}\\}`,
    LEAVE,
    `;?${STATE}\\/\\*ª\\*\\/`,
    '\\{\\/\\*ª\\*\\/(?:try(?:\\{\\/\\*ª\\*\\/)?)?',
    'ª\\.t\\((PromisePrototypeThen)\\)',
  ]
    .join('|')
    .replace(/(\\\.)?\u00AA/g, (_, dot = '') => `${dot}(?:ª|\\\\u00AA)${dot ? '' : '+'}`),
  'g',
);
/** The loader's names for `import` and `Function` (`SourceHelperNames.sourceWord`). */
const WORD =
  /(?<![\p{ID_Continue}$])ª+(?:(mport)(?=\s*(?:[(.]|\/[*/]))|unction(?![\p{ID_Continue}$]))/gu;
const { apply } = Reflect;
const { replace, includes } = String.prototype;
/** A function's own text back. */
export function withoutInsertions(text: string): string {
  if (!apply(includes, text, ['ª']) && !apply(includes, text, ['\\u00AA'])) return text;
  const own = apply(replace, text, [INSERTED, '$1']) as string;
  return apply(replace, own, [
    WORD,
    (_: string, tail?: string) => (tail ? 'import' : 'Function'),
  ]) as string;
}

const VALUE = /\(0 , (\(intermediate value\))\)|(\(intermediate value\))\.\u00AA/g;
const HINT =
  /(\(intermediate value\) is not iterable) \(cannot read property Symbol\(Symbol\.iterator\)\)/;
/** V8's text for an awaited value, or one that quotes a function, as it is without the rewrite. */
export function withoutNames(message: string): string {
  let text = message;
  if (apply(includes, text, ['(intermediate value)'])) {
    text = apply(replace, text, [VALUE, '$1$2']) as string;
    text = apply(replace, text, [HINT, '$1']) as string;
  }
  return withoutInsertions(text);
}
