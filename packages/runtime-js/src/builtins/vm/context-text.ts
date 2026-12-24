/** What the rewrite of a `vm` context script (`context-source.ts`) must undo for a reader. */

/** Prefix of every name the rewrite introduces. */
export const PREFIX = '$rvm';
/** Ends an inserted wrapper; {@link originalText} finds it. */
export const END = `/*${PREFIX}*/`;

const NAME = '([\\p{ID_Start}$_][\\p{ID_Continue}$\\u200c\\u200d]*)';
const VM = PREFIX.replace('$', '\\$');
const COMMENT_END = END.replace(/[$*/]/g, '\\$&');
const UNDO: readonly (readonly [RegExp, string])[] = [
  [new RegExp(`${VM}[sS]_${NAME}\\(/\\*([^]*?)\\*/(?:\\{\\["\\1"\\]:)?`, 'gu'), '$2'],
  [new RegExp(`\\(${COMMENT_END}${VM}\\.T\\(this\\)\\)`, 'gu'), 'this'],
  [new RegExp(`\\(${COMMENT_END}${VM}\\.o\\(`, 'gu'), ''],
  [new RegExp(`(?:\\}\\["${NAME}"\\]|,"${NAME}")?${COMMENT_END}(?:\\),\\d)?\\)`, 'gu'), ''],
  [new RegExp(`\\(${VM}n_${NAME}\\(\\)\\)`, 'gu'), '$1'],
  [new RegExp(`${NAME}:${VM}h_\\1\\(\\)`, 'gu'), '$1'],
  [new RegExp(`${VM}[gtc]_${NAME}\\(\\)`, 'gu'), '$1'],
  [new RegExp(`${VM}f_`, 'gu'), ''],
  [new RegExp(`${VM}\\.m\\([^)]*\\);`, 'gu'), ''],
  [new RegExp(`${VM}\\.T\\(this\\)`, 'gu'), 'this'],
  [new RegExp(`\\(${VM}\\.v\\(\\),`, 'gu'), ''],
  [new RegExp(`${VM}\\.e\\(\\(`, 'gu'), ''],
  [new RegExp(`${VM}\\.[oyk]\\(`, 'gu'), ''],
  [new RegExp(`${VM}\\.E`, 'gu'), 'eval'],
  [new RegExp(`${VM}j`, 'gu'), 'import'],
  [new RegExp(`${VM}u`, 'gu'), 'undefined'],
];

/** The text of a function of a context script as its author wrote it. */
export function originalText(text: string): string {
  if (!text.includes(PREFIX)) return text;
  return UNDO.reduce((result, [edit, original]) => result.replace(edit, original), text);
}

const MESSAGE: readonly (readonly [RegExp, string])[] = [
  [new RegExp(`${VM}[gnt]_${NAME} is not a function or its return value`, 'gu'), '$1'],
  [new RegExp(`${VM}[gnct]_${NAME}\\(\\.\\.\\.\\)`, 'gu'), '$1'],
  [new RegExp(`${VM}\\.T\\(\\.\\.\\.\\)`, 'gu'), 'this'],
  [new RegExp(`${VM}\\.[A-Za-z]\\(\\.\\.\\.\\)`, 'gu'), '(intermediate value)'],
];

const { apply, getOwnPropertyDescriptor } = Reflect;
const { includes } = String.prototype;

/** The engine quotes the running code in a message (`x.y is not a function`): quote the author's. */
export function restoreMessage(error: unknown): void {
  if (typeof error !== 'object' || error === null) return;
  const message = getOwnPropertyDescriptor(error, 'message');
  if (typeof message?.value !== 'string' || !apply(includes, message.value, [PREFIX])) return;
  const value = MESSAGE.reduce(
    (text, [quoted, original]) => text.replace(quoted, original),
    message.value,
  );
  Reflect.defineProperty(error, 'message', { ...message, value });
}
