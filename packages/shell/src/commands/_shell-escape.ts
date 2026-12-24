/** gnulib's `shell-escape` quoting in the C locale: a word as a shell reads it back, bare if it can be. */

const NAMED: Readonly<Record<number, string>> = {
  7: '\\a',
  8: '\\b',
  9: '\\t',
  10: '\\n',
  11: '\\v',
  12: '\\f',
  13: '\\r',
};

export function shellEscape(word: string): string {
  if (word === '') return "''";
  const plain = /^[ -~]*$/u.test(word);
  if (plain && !/[ !"$&'()*;<=>?[\\^`|]|^[#~]|^[{}]$/u.test(word)) return word;
  // A `'` among characters that mean the same inside `"…"`.
  if (/^(?:[#~]|[\w%+,\-./:\]@' ])[\w%+,\-./:\]@' ]*$/u.test(word) && word.includes("'"))
    return `"${word}"`;
  let out = "'";
  let escaped = false;
  for (const byte of new TextEncoder().encode(word)) {
    if (byte < 0x20 || byte > 0x7e) {
      if (!escaped) out += "'$'";
      escaped = true;
      out += NAMED[byte] ?? `\\${byte.toString(8).padStart(3, '0')}`;
      continue;
    }
    if (escaped && byte !== 0x27) out += "''";
    escaped = false;
    out += byte === 0x27 ? "'\\''" : String.fromCharCode(byte);
  }
  return `${out}'`;
}
