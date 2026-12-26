/** Where the next token of JavaScript `source` starts at or after `at`: spaces and comments skipped. */
export function skipTrivia(source: string, at: number): number {
  let index = at;
  for (;;) {
    SPACES.lastIndex = index;
    SPACES.test(source);
    index = SPACES.lastIndex;
    if (source[index] !== '/') return index;
    if (source[index + 1] === '*') {
      const end = source.indexOf('*/', index + 2);
      if (end < 0) return index;
      index = end + 2;
    } else if (source[index + 1] === '/') {
      LINE.lastIndex = index;
      LINE.test(source);
      index = LINE.lastIndex;
    } else return index;
  }
}

const SPACES = /\s*/y;
const LINE = /[^\n\r\u2028\u2029]*/y;
