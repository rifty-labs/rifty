/** What the rewrite of a `vm` context script (`context-source.ts`) must undo for a reader. */

/** Prefix of every name the rewrite introduces. */
export const PREFIX = '$rvm';
/** Stands for the line break Node puts before the body of a `compileFunction`: ours is on that line. */
export const BODY = `/*${PREFIX}{*/`;
/** Stands for the `#!` of a body: V8 skips that line, inside a function it is an error. */
export const HASHBANG = `//${PREFIX}!`;
/** The name `import` gets in code compiled outside a context: as long, so no column moves. */
export const IMPORT = `${PREFIX}j0`;
/** Ends an inserted wrapper; {@link originalText} finds it. */
export const END = `/*${PREFIX}*/`;

/** Ends what `Error.prepareStackTrace` is given, a sequence perhaps. */
export const HOOK_END = `)/*${PREFIX}p*/)`;

const COMMENT = '//.*(?!.)|/\\*[^*]*\\*+(?:[^/*][^*]*\\*+)*/';
/** Spaces and comments, `extra` too. One way to match a text: it never backtracks into code. */
export const trivia = (extra = ''): string => `(?:[\\s${extra}]|${COMMENT})*`;
const NAME = '([\\p{ID_Start}$_][\\p{ID_Continue}$\\u200c\\u200d]*)';
const VM = PREFIX.replace('$', '\\$');
const COMMENT_END = END.replace(/[$*/]/g, '\\$&');
const UNDO: readonly (readonly [RegExp, string])[] = [
  [new RegExp(BODY.replace(/[$*/{]/g, '\\$&'), 'u'), '\n'],
  [new RegExp(HASHBANG.replace('$', '\\$'), 'u'), '#!'],
  [new RegExp(`;${COMMENT_END}`, 'gu'), ''],
  [new RegExp(`${VM}\\.p\\(\\(|${HOOK_END.replace(/[$*/)]/g, '\\$&')}`, 'gu'), ''],
  [new RegExp(`\\(${NAME}=${VM}[gnc]_\\1\\(\\)\\)`, 'gu'), '$1'],
  [
    // Between the `=` and the function an assignment names: spaces, comments, parentheses.
    new RegExp(
      `${VM}[sS]_${NAME}\\(/\\*([^]*?)\\*/(?:(${trivia('(')})\\{(?:\\1|\\["__proto__"\\]):)?`,
      'gu',
    ),
    '$2$3',
  ],
  [new RegExp(`\\(${COMMENT_END}${VM}\\.T\\(this\\)\\)`, 'gu'), 'this'],
  [new RegExp(`\\(${COMMENT_END}${VM}\\.o\\(`, 'gu'), ''],
  [new RegExp(`\\}\\["${NAME}"\\]${COMMENT_END}`, 'gu'), ''],
  [new RegExp(`(?:,"${NAME}"(?:,1)?)?${COMMENT_END}(?::0)?\\)`, 'gu'), ''],
  [new RegExp(`\\(${VM}n_${NAME}\\(\\)\\)`, 'gu'), '$1'],
  [new RegExp(`(?<![\\p{ID_Continue}$\\u200c\\u200d])${NAME}:${VM}h_\\1\\(\\)`, 'gu'), '$1'],
  [new RegExp(`${VM}[gtc]_${NAME}\\(\\)`, 'gu'), '$1'],
  [new RegExp(`${VM}f_`, 'gu'), ''],
  [new RegExp(`${VM}\\.m\\([^)]*\\);`, 'gu'), ''],
  [new RegExp(`${VM}\\.T\\(this\\)`, 'gu'), 'this'],
  [new RegExp(`\\(${VM}\\.v\\(\\),`, 'gu'), ''],
  [new RegExp(`\\(${VM}\\.D\\(eval\\)\\?`, 'gu'), ''],
  [new RegExp(`${VM}\\.e\\([^)]*\\)\\(\\(`, 'gu'), ''],
  [new RegExp(`${VM}\\.[oyk]\\(`, 'gu'), ''],
  [new RegExp(`${VM}\\.a\\b`, 'gu'), 'ª'],
  [new RegExp(`${VM}j0?`, 'gu'), 'import'],
];

/** The text of a function of a context script as its author wrote it. */
export function originalText(text: string): string {
  if (!text.includes(PREFIX)) return text;
  return UNDO.reduce((result, [edit, original]) => result.replace(edit, original), text);
}

const MESSAGE: readonly (readonly [RegExp, string])[] = [
  [new RegExp(`${VM}[gnt]_${NAME} is not a function or its return value`, 'gu'), '$1'],
  [new RegExp(`${VM}[gnctsS]_${NAME}\\(\\.\\.\\.\\)`, 'gu'), '$1'],
  [new RegExp(`${VM}\\.T\\(\\.\\.\\.\\)`, 'gu'), 'this'],
  // A class by its constructor: `#<$rvmf_A>`.
  [new RegExp(`${VM}f_`, 'gu'), ''],
  [new RegExp(`${VM}\\.[A-Za-z]\\(\\.\\.\\.\\)`, 'gu'), '(intermediate value)'],
];

/** The engine quotes the running code in a message (`x.y is not a function`): quote the author's. */
export function originalMessage(message: string): string {
  if (!message.includes(PREFIX)) return message;
  return MESSAGE.reduce((text, [quoted, original]) => text.replace(quoted, original), message);
}
