/** gnulib's `shell-escape` quoting: a word as a shell reads it back, bare if it can be. */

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
  return quoteName(word, false, 'shell');
}

export function quoteName(
  word: string,
  utf8: boolean,
  style: 'shell' | 'diagnostic' | 'always' | 'locale',
): string {
  const escape = utf8 ? /[\p{Cc}\p{Cn}\p{Zl}\p{Zp}]/u : /[^ -~]/u;
  if (style === 'locale') {
    const end = utf8 ? '’' : "'";
    let out = utf8 ? '‘' : "'";
    const encoder = new TextEncoder();
    for (const char of word) {
      if (escape.test(char)) {
        for (const byte of encoder.encode(char))
          out += NAMED[byte] ?? `\\${byte.toString(8).padStart(3, '0')}`;
      } else out += char === end || char === '\\' ? `\\${char}` : char;
    }
    return out + end;
  }
  if (word === '') return "''";
  if (
    style !== 'always' &&
    !(style === 'diagnostic' && word.includes(':')) &&
    !escape.test(word) &&
    !/[ !"$&'()*;<=>?[\\^`|]|^[#~]|^[{}]$/u.test(word)
  )
    return word;
  // A `'` among characters that mean the same inside `"…"`.
  if (
    word.includes("'") &&
    !escape.test(word) &&
    /^[#~]?[\w%+,\-./:\]@' \u{80}-\u{10ffff}]*$/u.test(word)
  )
    return `"${word}"`;
  let out = "'";
  let escaped = false;
  const encoder = new TextEncoder();
  for (const char of word) {
    if (escape.test(char)) {
      if (!escaped) out += "'$'";
      escaped = true;
      for (const byte of encoder.encode(char))
        out += NAMED[byte] ?? `\\${byte.toString(8).padStart(3, '0')}`;
      continue;
    }
    if (escaped && char !== "'") out += "''";
    escaped = false;
    out += char === "'" ? "'\\''" : char;
  }
  return `${out}'`;
}
