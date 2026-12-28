/** Byte patterns shared by gitignore and pathspecs. */
/** Every offset of `text` the pattern so far can end at, ascending → the same after one more piece. */
type Piece = (text: string, ends: readonly number[]) => readonly number[];

/** One character per byte. */
export function byteText(data: Uint8Array | string): string {
  let text = '';
  for (const byte of typeof data === 'string' ? new TextEncoder().encode(data) : data)
    text += String.fromCharCode(byte);
  return text;
}

const lowerAscii = (text: string): string =>
  text.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
export const pathText = (path: string, fold: boolean): string =>
  fold ? lowerAscii(byteText(path)) : byteText(path);

const range = (first: number, last: number): number[] =>
  Array.from({ length: Math.max(0, last - first + 1) }, (_, n) => first + n);

const literal =
  (part: string): Piece =>
  (text, ends) =>
    ends.filter((at) => text.startsWith(part, at)).map((at) => at + part.length);

/** A bit for each byte value: small and quick to make, 20,000 in one pattern too. */
const emptySet = () => new Uint8Array(32);
const has = (set: Uint8Array, byte: number): boolean =>
  ((set[byte >> 3] ?? 0) & (1 << (byte & 7))) !== 0;
function addRange(set: Uint8Array, first: number, last: number): void {
  for (let byte = first; byte <= last; byte++)
    set[byte >> 3] = (set[byte >> 3] ?? 0) | (1 << (byte & 7));
}

const oneOf =
  (members: Uint8Array, negated: boolean, pathname = true): Piece =>
  (text, ends) =>
    ends
      .filter(
        (at) =>
          at < text.length &&
          (!pathname || text[at] !== '/') &&
          has(members, text.charCodeAt(at)) !== negated,
      )
      .map((at) => at + 1);

const anyByte = oneOf(emptySet(), true);
const includingSlash = oneOf(emptySet(), true, false);

const withinName: Piece = (text, ends) => {
  const reached: number[] = [];
  let nameEnd = -1;
  for (const at of ends) {
    if (at <= nameEnd) continue;
    const slash = text.indexOf('/', at);
    nameEnd = slash < 0 ? text.length : slash;
    for (let end = at; end <= nameEnd; end++) reached.push(end);
  }
  return reached;
};

/** Only ever follows a `/` or the start, so the first end says it all, here and in `anything`. */
const wholeDirectories: Piece = (text, [first = 0]) => {
  const reached = [first];
  for (let at = text.indexOf('/', first); at >= 0; at = text.indexOf('/', at + 1))
    reached.push(at + 1);
  return reached;
};

const anything: Piece = (text, [first = 0]) => range(first, text.length);

/** Pairs of first and last member. */
const CLASSES = new Map([
  ['alnum', '09AZaz'],
  ['alpha', 'AZaz'],
  ['blank', '  \t\t'],
  ['cntrl', '\x00\x1f\x7f\x7f'],
  ['digit', '09'],
  ['graph', '!~'],
  ['lower', 'az'],
  ['print', ' ~'],
  ['punct', '!/:@[`{~'],
  ['space', '  \t\n\r\r'],
  ['upper', 'AZ'],
  ['xdigit', '09AFaf'],
]);

const MEMBER = /\[:([^\]]*):\]|\\?(.)(?:-(?!\])\\?(.))?/sy;

/** The set whose members start at `at`, and the offset behind its `]`. */
function readSet(
  pattern: string,
  at: number,
  fold: boolean,
): { members: Uint8Array; next: number } | undefined {
  const members = emptySet();
  let next = at;
  do {
    MEMBER.lastIndex = next;
    const member = MEMBER.exec(pattern);
    if (!member) return undefined;
    next = MEMBER.lastIndex;
    const [, className, first = '', last] = member;
    // Also the start of a range that runs backwards.
    if (first) addRange(members, first.charCodeAt(0), first.charCodeAt(0));
    const ranges = className !== undefined ? CLASSES.get(className) : last ? first + last : '';
    if (ranges === undefined) return undefined;
    for (let n = 0; n < ranges.length; n += 2) {
      const from = ranges.charCodeAt(n);
      const to = ranges.charCodeAt(n + 1);
      addRange(members, from, to);
      // Texts are lower case then; a lone capital stays without a match.
      if (fold) addRange(members, Math.max(from, 65) + 32, Math.min(to, 90) + 32);
    }
  } while (pattern[next] !== ']');
  return { members, next: next + 1 };
}

const TOKEN = /(\*+)|(\?)|\[([!^]?)|\\(.)|([^*?[\\]+)/sy;

/** Undefined: it can match nothing. */
export function readPattern(pattern: string, fold: boolean, pathname = true): Piece[] | undefined {
  const pieces: Piece[] = [];
  let next = 0;
  while (next < pattern.length) {
    const nameStarts = next === 0 || pattern[next - 1] === '/';
    TOKEN.lastIndex = next;
    const token = TOKEN.exec(pattern);
    if (!token) return undefined;
    next = TOKEN.lastIndex;
    const [, stars, question, setSign, escaped, text] = token;
    if (text) pieces.push(literal(fold ? lowerAscii(text) : text));
    else if (escaped) pieces.push(literal(escaped));
    else if (question) pieces.push(pathname ? anyByte : includingSlash);
    else if (stars) {
      const deep = pathname && stars.length > 1 && nameStarts;
      let span = pathname ? withinName : anything;
      if (deep && pattern[next] === '/') {
        span = wholeDirectories;
        next++;
      } else if (deep && (next === pattern.length || pattern.startsWith('\\/', next)))
        span = anything;
      // Twice in a row is no more than once.
      if (pieces.at(-1) !== span) pieces.push(span);
    } else {
      const set = readSet(pattern, next, fold);
      if (!set) return undefined;
      pieces.push(oneOf(set.members, setSign !== '', pathname));
      next = set.next;
    }
  }
  return pieces;
}

/** Whether the pieces take all of `text` behind `from`. */
export function take(pieces: readonly Piece[], text: string, from: number): boolean {
  let ends: readonly number[] = [from];
  for (const piece of pieces) {
    ends = piece(text, ends);
    if (ends.length === 0) return false;
  }
  return ends.at(-1) === text.length;
}
