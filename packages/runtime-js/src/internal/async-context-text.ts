/** Every insertion of the async context rewrite, recognisable by its `ª` (a longer run: `ª+`). */
const RECOVER = 'ªc\\.r';
const GUARD = 'ªg\\d+=ªc\\.k';
const DONE = '(?:,ªc)?\\)\\.ª';
const TEXT = ',"(?:[^"\\\\]|\\\\.)*",ªc(?:,1)?\\)';
const LEAVE = '\\}finally\\{ªc\\.x\\}';
const STATE = 'const ªc=new ª\\.s;try\\{';
const INSERTED = new RegExp(
  [
    ' new\\(ª\\.w\\)\\(void 0,ªc\\)\\.ª',
    ' (?:new\\(ª\\.w\\)|ª\\.i)\\((?:\\/\\*ª\\*\\/\\()?',
    '(?:\\(\\/\\*ª\\*\\/0,)?new\\(ª\\.[ae]\\)\\(',
    `\\)\\/\\*ª\\*\\/(?:${DONE}|${TEXT})`,
    `\\/\\*ª\\*\\/${DONE}`,
    TEXT,
    `${DONE}(?:\\/\\*ª\\*\\/\\))?`,
    `\\{\\/\\*ª\\*\\/${RECOVER};try\\{`,
    '\\}finally\\{ªc\\.[pq]\\}\\}',
    `finally\\{${RECOVER}\\}\\}`,
    `;${RECOVER}\\}`,
    `${RECOVER};`,
    `;using ${GUARD};`,
    `,${GUARD}`,
    `\\{${STATE}return\\(`,
    `\\)\\/\\*ª\\*\\/${LEAVE}\\}`,
    LEAVE,
    `;?${STATE}\\/\\*ª\\*\\/`,
    '\\{\\/\\*ª\\*\\/(?:try)?',
  ]
    .join('|')
    .replace(/(?<!\\\.)\u00AA/g, 'ª+'),
  'g',
);
const { apply } = Reflect;
const { replace, includes } = String.prototype;
/** A function's own text back. */
export function withoutInsertions(text: string): string {
  if (!apply(includes, text, ['ª'])) return text;
  return apply(replace, text, [INSERTED, '']) as string;
}

const CALLEE = /\(0 , (\(intermediate value\)\.\u00AA)\)/g;
const VALUE = /\(intermediate value\)\.\u00AA|\u00AA+\.a\.\u00AA|\u00AA+\.a(?= is not iterable)/g;
const HINT =
  /(\(intermediate value\) is not iterable) \(cannot read property Symbol\(Symbol\.iterator\)\)/;
/** V8's text for an awaited value, as it is without the rewrite. */
export function withoutNames(message: string): string {
  if (!apply(includes, message, ['ª'])) return message;
  let text = apply(replace, message, [CALLEE, '$1']) as string;
  text = apply(replace, text, [VALUE, '(intermediate value)']) as string;
  return apply(replace, text, [HINT, '$1']) as string;
}
