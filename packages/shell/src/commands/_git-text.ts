/** Texts `git log` makes from a commit: `%ar`, `%f`, and tabs in an indented message. Each rule and number comes from what git 2.53 prints, read on both sides of every edge. */

const count = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? '' : 's'}`;

/** `%ar`. Both in seconds. Each unit is rounded, half up, from the rounded unit before it. */
export function relativeDate(timestamp: number, now: number): string {
  const seconds = now - timestamp;
  if (seconds < 0) return 'in the future';
  if (seconds < 90) return `${count(seconds, 'second')} ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `${count(minutes, 'minute')} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `${count(hours, 'hour')} ago`;
  const days = Math.round(hours / 24);
  if (days < 14) return `${count(days, 'day')} ago`;
  if (days < 70) return `${count(Math.round(days / 7), 'week')} ago`;
  if (days < 365) return `${count(Math.round(days / 30), 'month')} ago`;
  const months = Math.round((days * 12) / 365);
  // From five years on: years alone, and 182 days over already count as one more.
  if (months >= 60) return `${count(Math.floor((days + 183) / 365), 'year')} ago`;
  const years = count(Math.floor(months / 12), 'year');
  return months % 12 === 0 ? `${years} ago` : `${years}, ${count(months % 12, 'month')} ago`;
}

/** `%f`. `subject` is the first line of the message: git leaves out further lines of a subject here. */
export function subjectFileName(subject: string): string {
  return subject
    .replace(/[^A-Za-z0-9._]+/g, '-')
    .replace(/\.+/g, '.')
    .replace(/^-/, '')
    .replace(/[.-]+$/, '');
}

/** Characters without a width: git leaves the tabs after one as they are. */
const NO_WIDTH = /[\p{Cc}\u{FFFE}\u{FFFF}]/u;
/** Zero columns: marks, format characters but the soft hyphen, Hangul vowels and finals. */
const ZERO = /(?!\u{AD})[\p{Mn}\p{Me}\p{Cf}\u{1160}-\u{11FF}]/u;
/** Two columns: emoji but the flag letters, CJK and other wide scripts. */
const WIDE =
  /(?!\p{Regional_Indicator})[\p{Emoji_Presentation}\u{1100}-\u{115F}\u{2329}\u{232A}\u{2630}-\u{2637}\u{268A}-\u{268F}\u{2E80}-\u{2E99}\u{2E9B}-\u{2EF3}\u{2F00}-\u{2FD5}\u{2FF0}-\u{3029}\u{302E}-\u{303E}\u{3041}-\u{3096}\u{309B}-\u{30FF}\u{3105}-\u{312F}\u{3131}-\u{318E}\u{3190}-\u{31E5}\u{31EF}-\u{321E}\u{3220}-\u{3247}\u{3250}-\u{A48C}\u{A490}-\u{A4C6}\u{A960}-\u{A97C}\u{AC00}-\u{D7A3}\u{F900}-\u{FAFF}\u{FE10}-\u{FE19}\u{FE30}-\u{FE52}\u{FE54}-\u{FE66}\u{FE68}-\u{FE6B}\u{FF01}-\u{FF60}\u{FFE0}-\u{FFE6}\u{16FE0}-\u{16FE3}\u{16FF0}-\u{16FF6}\u{17000}-\u{18CD5}\u{18CFF}-\u{18D1E}\u{18D80}-\u{18DF2}\u{1AFF0}-\u{1AFF3}\u{1AFF5}-\u{1AFFB}\u{1AFFD}\u{1AFFE}\u{1B000}-\u{1B122}\u{1B132}\u{1B150}-\u{1B152}\u{1B155}\u{1B164}-\u{1B167}\u{1B170}-\u{1B2FB}\u{1D300}-\u{1D356}\u{1D360}-\u{1D376}\u{1F200}\u{1F202}\u{1F210}-\u{1F219}\u{1F21B}-\u{1F22E}\u{1F230}\u{1F231}\u{1F237}\u{1F23B}\u{1F240}-\u{1F248}\u{1F260}-\u{1F265}\u{20000}-\u{2FFFD}\u{30000}-\u{3FFFD}]/u;

/** Columns of a terminal. */
export function columns(text: string): number {
  let width = 0;
  for (const char of text) width += ZERO.test(char) ? 0 : WIDE.test(char) ? 2 : 1;
  return width;
}

/** Tabs of one message line to the next multiple of 8 columns. The indent of `git log` is not counted. */
export function expandTabs(line: string): string {
  let out = '';
  let rest = line;
  for (;;) {
    const tab = rest.indexOf('\t');
    const text = rest.slice(0, tab);
    if (tab === -1 || NO_WIDTH.test(text)) return out + rest;
    out += text + ' '.repeat(8 - (columns(text) % 8));
    rest = rest.slice(tab + 1);
  }
}
